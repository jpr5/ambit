/**
 * The `ambit` command.
 *
 * Output for people goes to stdout; problems go to stderr with a non-zero exit. `ambit mcp` speaks
 * only the protocol on stdout.
 */
import { mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname } from "node:path";
import { parseArgs } from "node:util";
import {
  connectGoogle,
  connectMicrosoft,
  disconnectAccount,
  importTakeout,
  SignInError,
  keychainSecrets,
  type OAuthClient,
  type Secrets,
  type SyncReport,
  syncAccount,
  readPage,
} from "@ambit/connectors";
import { UnrecognizedContactFileError } from "@ambit/importers";
import { inlineReview, type LocalView, startLocalView } from "@ambit/web";
import { type Scope, shownName } from "@ambit/core";
import {
  briefText,
  DEFAULT_LOOKUP,
  describeReason,
  lookupText,
  mutualLine,
  parseGuests,
  personText,
  serveStdio,
  when,
} from "@ambit/mcp";
import {
  AmbitStore,
  backupDatabase,
  type Closeness,
  type Connection,
  type ExportFormat,
  exportPeople,
  listBackups,
  removeFromBackups,
  openSqlite,
  type PersonSummary,
  restoreDatabase,
} from "@ambit/store";
import pkg from "../package.json";
import { defaultDatabasePath } from "./paths";
import { takeTurn } from "./turn";

const HELP = `ambit ${pkg.version}: know the people you know, on your own computer.

Usage: ambit <command> [options]

Commands:
  import <file>...             Import contact files: vCard (.vcf), LinkedIn's Connections.csv,
                               Google Contacts CSV or Outlook CSV. The format is recognised.
                               An unzipped Google Takeout folder (or its .mbox and .ics files)
                               brings in a year of mail headers and meetings; --account names
                               your address if Ambit cannot tell.
  people [query]               List everyone, or search by name, email, phone, profile or company.
  person <id or name>          Everything about one person, and where each detail came from.
  at <company>                 People who work or worked at a company.
  in <place>, <place>...       People in a place, closest first. Name nearby places too.
  find <phrase>, <phrase>...   People by what you know about them: notes, research, titles, tags,
                               and what you wrote or met about.
  mutual <person>              Who else you know that knows someone, and how Ambit can tell.
  intro <company or person>    Who you know there, and who could introduce you.
  guests <file>                Who you know on a guest list: one person a line, "Name, company".
  lookups [--met N] [--ahead N] [--emailed N] [--at COMPANY] [--tag TAG] [--everyone]
                               Who your AI client would look up on the web next, and how many are
                               left: people met in the last N months, meeting in the next N, and
                               so on. --stale DAYS sets when to look again (90).
  link <id> <id> <how>         Two people know each other. unlink <link-id> takes it back.
  merges                       Merges in place, newest first, with why each happened.
  rematch                      Match people again with today's rules, after upgrading Ambit.
  duplicates                   Entries that may be one person (a nickname, a middle initial).
  not-same <id> <id>           Two entries are two people: stop suggesting them as one.
  merge <keep-id> <other-id>   Merge two people by hand.
  split <merge-id>             Undo a merge.
  remove <id>... [--yes] [--backups]
                               Remove people and everything about them, for good. No later sync or
                               import adds them again. Shows who first; --yes does it. --backups
                               removes them from the daily backups too.
  let-back <email>             Let someone you removed be added again.
  requests                     People here only because they asked to be deleted or unsubscribed.
  export [--format F] [--out FILE] [--tag TAG]
                               Everyone, or everyone with a tag, as json (default), csv or vcard.
  backup                       Save today's backup beside the database; the newest 7 are kept.
  restore <backup-file>        Put a backup back. The current database is saved first.
  top                          Your strongest relationships, from mail and meetings, with why.
  reconnect                    People you were in regular touch with who have gone quiet.
  meetings [days]              Your meetings over the next days (default 7), with who is coming.
  brief [meeting-id]           Everyone in your next meeting (or that one): what you know, and
                               what you last talked about.
  facts                        What was captured from conversations, waiting for you to review.
  confirm-fact <fact-id>       Keep a captured fact.
  remove-fact <fact-id>        Remove a fact. It stays removed, whatever adds it again.
  restore-fact <fact-id>       Undo a removal.
  tag <person> <tag>           Tag someone. untag <person> <tag> takes it off.
  tags [tag]                   Every tag, or the people with one.
  closeness <person> <close|distant|never|clear>
                               How close you are; "never" means never suggest them.
  pin <person> <0-100|clear>   Fix someone's score, whatever the mail says.

  connect google [--client-file FILE]
                               Sign in to Google with your own OAuth client (a "Desktop app"
                               client's JSON file, or AMBIT_GOOGLE_CLIENT_ID and
                               AMBIT_GOOGLE_CLIENT_SECRET). Reads mail headers and your calendar.
  connect microsoft --client-id ID [--tenant T]
                               Sign in to Microsoft 365 or Outlook.com with your own Entra app
                               (or AMBIT_MICROSOFT_CLIENT_ID). Reads mail without bodies and your
                               calendar. --tenant limits it to one organization.
  sync                         Sync every connected account now.
  connections                  Connected accounts and how their last sync went.
  disconnect <account> [--forget]
                               Stop syncing an account and sign out. --forget also removes
                               every interaction it brought in.

  open [--port N] [--no-browser]
                               Browse your network and review what was captured, in your browser.
                               Served on this computer only, until you stop it with Ctrl-C.

  mcp [--no-sync]              Serve your network to an AI client over MCP (stdio). Connected
                               accounts sync in the background while it runs.
  where                        Show where the database is.

Options:
  --db <path>     The database file. Default: AMBIT_DB, or your system's app data folder.
  --json          Machine-readable output for people, person, at, in, find, mutual, intro, guests,
                  lookups, merges, top, reconnect, facts, meetings and brief.
  -h, --help      This help.
  -v, --version   The version.
`;

class UsageError extends Error {}

function print(text: string) {
  process.stdout.write(`${text}\n`);
}

/** A name to print; one guessed from the address says so. */
function nameText(
  name: string | null,
  email: string | null | undefined,
  fallback = "(no name)",
): string {
  const shown = shownName(name, email);
  if (!shown) return fallback;
  return shown.guessed ? `${shown.name} (guessed)` : shown.name;
}

function summaryLine(p: PersonSummary): string {
  return (
    [nameText(p.name, p.email), p.headline, p.email]
      .filter(Boolean)
      .join(" · ") + `  ${p.id}`
  );
}

/** Phrases from the command line: commas separate them, spaces do not. */
const phrases = (args: string[]) =>
  args
    .join(" ")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);

/** The most a contacts file may weigh: no address book comes near it. */
const MAX_CONTACT_FILE = 100_000_000;

/** A contacts file the user named to their AI client. */
async function readContactFile(path: string) {
  const full = path.replace(/^~(?=[/\\])/, homedir());
  const file = Bun.file(full);
  if (!(await file.exists())) throw new Error(`there is no file at ${path}`);
  if (file.size > MAX_CONTACT_FILE)
    throw new Error(`${path} is too large to be a contacts file`);
  return { label: basename(full), text: await file.text() };
}

async function openStore(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const store = await AmbitStore.open(openSqlite(path));
  return { store, scope: await store.localScope() };
}

async function findPerson(store: AmbitStore, scope: Scope, query: string) {
  if (query === "") throw new UsageError("Name a person, or give their id.");
  const byId = await store.getPerson(scope, query);
  if (byId) return { person: byId, several: [] as PersonSummary[] };
  const found = await store.searchPeople(scope, query, 20);
  if (found.length === 0) throw new UsageError(`Nobody matches "${query}".`);
  if (found.length > 1) return { person: null, several: found };
  const person = found[0] ? await store.getPerson(scope, found[0].id) : null;
  if (!person) throw new UsageError(`Nobody matches "${query}".`);
  return { person, several: [] as PersonSummary[] };
}

/** One person, or a list of the people a name fits and exit code 1. */
async function onePerson(store: AmbitStore, scope: Scope, query: string) {
  const { person, several } = await findPerson(store, scope, query);
  if (person) return person;
  print(`Several people match "${query}"; give an id:`);
  for (const p of several) print(`  ${summaryLine(p)}`);
  return null;
}

/** The person's own OAuth client: Google's downloaded JSON, or two environment variables. */
async function oauthClient(file: string | undefined): Promise<OAuthClient> {
  if (file) {
    const handle = Bun.file(file);
    if (!(await handle.exists())) throw new UsageError(`No file at ${file}`);
    const json = JSON.parse(await handle.text()) as Record<
      string,
      { client_id?: string; client_secret?: string }
    >;
    const client = json.installed ?? json.web;
    if (!client?.client_id || !client.client_secret) {
      throw new UsageError(
        `${file} is not an OAuth client file: download the JSON for a "Desktop app" client.`,
      );
    }
    return { clientId: client.client_id, clientSecret: client.client_secret };
  }
  const clientId = process.env.AMBIT_GOOGLE_CLIENT_ID;
  const clientSecret = process.env.AMBIT_GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new UsageError(
      'Ambit signs in with your own Google OAuth client. Create a "Desktop app" client in Google Cloud ' +
        "(see docs/sync.md), then run: ambit connect google --client-file <downloaded.json>",
    );
  }
  return { clientId, clientSecret };
}

function openBrowser(url: string, provider = "Google") {
  process.stderr.write(
    `Opening ${provider} sign-in in your browser. If it does not open, visit:\n${url}\n`,
  );
  void openUrl(url);
}

/**
 * Open an address in the person's browser, and say whether one took it. AMBIT_BROWSER=none only
 * prints it (tests, servers).
 */
async function openUrl(url: string): Promise<boolean> {
  if (process.env.AMBIT_BROWSER === "none") return false;
  const command =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["rundll32", "url.dll,FileProtocolHandler", url]
        : ["xdg-open", url];
  try {
    const opener = Bun.spawn(command, {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    // Some openers stay for as long as the browser does: running after a moment counts as opened.
    const code = await Promise.race([opener.exited, Bun.sleep(3_000)]);
    return code === undefined || code === 0;
  } catch {
    return false;
  }
}

function syncLine(account: string, report: SyncReport): string {
  const m = report.mail;
  const c = report.meetings;
  const parts = [
    `${m.messages} messages (${m.skipped} lists or automated)`,
    `${c.events} calendar events`,
    `${m.added + c.added} new interactions`,
    `${m.newPeople + c.newPeople} people added`,
  ];
  return `${account}: ${parts.join(", ")}.${report.complete ? "" : " More to read: run ambit sync again."}`;
}

async function syncAll(
  store: AmbitStore,
  scope: Scope,
  secrets: Secrets,
  quiet = false,
): Promise<number> {
  const accounts = (await store.connections(scope)).filter(
    // Mailboxes read through the AI client's connectors are kept up by the client, not here.
    (c) =>
      c.status !== "disconnected" &&
      (c.provider === "google" || c.provider === "microsoft"),
  );
  let failed = 0;
  for (const connection of accounts) {
    try {
      const report = await syncAccount(
        store,
        scope,
        secrets,
        connection,
        quiet
          ? {}
          : { onProgress: (line) => void process.stderr.write(`  ${line}\n`) },
      );
      if (!quiet) print(syncLine(connection.account, report));
    } catch (e) {
      failed++;
      process.stderr.write(
        `ambit: ${connection.account}: ${e instanceof Error ? e.message : String(e)}\n`,
      );
    }
  }
  return failed;
}

function connectionLine(c: Connection): string {
  const when = c.lastSyncedAt
    ? `last synced ${new Date(c.lastSyncedAt).toISOString().slice(0, 16).replace("T", " ")}`
    : "not synced yet";
  const how =
    c.provider === "claude"
      ? "read through your AI client's connectors"
      : c.provider === "takeout"
        ? "imported from a Google Takeout export"
        : c.provider;
  return `${c.account} (${how}): ${c.status}, ${when}${c.lastError ? `. ${c.lastError}` : ""}`;
}

const CLOSENESS: Record<string, Closeness | null> = {
  close: "close",
  distant: "distant",
  never: "do_not_suggest",
  clear: null,
};

export async function run(
  argv: string[],
  options: { secrets?: Secrets } = {},
): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      db: { type: "string" },
      json: { type: "boolean", default: false },
      format: { type: "string" },
      out: { type: "string" },
      tag: { type: "string" },
      met: { type: "string" },
      ahead: { type: "string" },
      emailed: { type: "string" },
      at: { type: "string" },
      stale: { type: "string" },
      everyone: { type: "boolean", default: false },
      "client-file": { type: "string" },
      "client-id": { type: "string" },
      account: { type: "string" },
      tenant: { type: "string" },
      forget: { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
      backups: { type: "boolean", default: false },
      "no-sync": { type: "boolean", default: false },
      port: { type: "string" },
      "no-browser": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });
  const [command, ...args] = positionals;
  if (values.version) {
    print(pkg.version);
    return 0;
  }
  if (values.help || !command || command === "help") {
    print(HELP);
    return command || values.help ? 0 : 2;
  }
  const dbPath = values.db ?? defaultDatabasePath();

  if (command === "where") {
    print(dbPath);
    return 0;
  }
  if (command === "backup") {
    const { path, removed } = backupDatabase(dbPath);
    print(
      `Saved ${path}${removed.length > 0 ? `; removed ${removed.length} older` : ""}.`,
    );
    return 0;
  }
  if (command === "restore") {
    const [backup] = args;
    if (!backup) {
      const known = listBackups(dbPath);
      throw new UsageError(
        `Name the backup to restore.${known.length > 0 ? ` Backups:\n${known.join("\n")}` : " There are no backups yet."}`,
      );
    }
    const { saved } = restoreDatabase(dbPath, backup);
    print(
      `Restored ${backup}.${saved ? ` The database before it is at ${saved}.` : ""}`,
    );
    return 0;
  }

  const { store, scope } = await openStore(dbPath);
  try {
    switch (command) {
      case "import": {
        if (args.length === 0)
          throw new UsageError("Name at least one file to import.");
        for (const file of args) {
          if (/\.zip$/i.test(file))
            throw new UsageError(
              `${file} is a zip: unzip it first (double-click it), then: ambit import <the Takeout folder>`,
            );
          const isFolder = (() => {
            try {
              return statSync(file).isDirectory();
            } catch {
              return false;
            }
          })();
          if (isFolder || /\.(mbox|ics)$/i.test(file)) {
            const report = await importTakeout(store, scope, file, {
              ...(values.account ? { account: values.account } : {}),
              onProgress: (n) =>
                process.stderr.write(`  read ${n.toLocaleString()} messages\n`),
            });
            print(
              `${file} (Google Takeout, ${report.account}): ${report.messages.toLocaleString()} messages and ${report.events.toLocaleString()} calendar events read; ${report.added.toLocaleString()} new interactions, ${report.newPeople.toLocaleString()} people added.`,
            );
            if (report.unknownSkipped > 0)
              print(
                `  ${report.unknownSkipped.toLocaleString()} from people not in your network were left out: mail you received does not add people.`,
              );
            const left = Object.entries(report.skipped)
              .sort((a, b) => b[1] - a[1])
              .map(([why, n]) => `${n.toLocaleString()} ${why}`);
            if (left.length > 0) print(`  Left out: ${left.join(", ")}.`);
            continue;
          }
          const handle = Bun.file(file);
          if (!(await handle.exists()))
            throw new UsageError(`No file at ${file}`);
          const report = await store.importFile(scope, {
            label: basename(file),
            text: await handle.text(),
          });
          if (report.status === "already_imported") {
            print(
              `${file}: already imported on ${new Date(report.importedAt).toISOString().slice(0, 10)} as ${report.label}; nothing changed.`,
            );
            continue;
          }
          const parts = [
            `${report.created} new`,
            `${report.updated} matched people you already had`,
          ];
          if (report.merged > 0)
            parts.push(`${report.merged} merged (see: ambit merges)`);
          if (report.skipped > 0)
            parts.push(
              `${report.skipped} skipped, with nothing to identify them by`,
            );
          print(
            `${file} (${report.format}, ${report.records} records): ${parts.join(", ")}.`,
          );
          for (const look of report.lookalikes) {
            print(
              `  ${look.sourceRef} looked like ${look.lookalikeIds.length} people equally; kept apart. Merge by hand if they are one: ambit merge <keep> <other>`,
            );
          }
          for (const warning of report.warnings) print(`  Note: ${warning}`);
        }
        return 0;
      }
      case "people":
      case "at": {
        const query = args.join(" ");
        if (command === "at" && query === "")
          throw new UsageError("Name a company.");
        const people =
          command === "at"
            ? await store.peopleAt(scope, query, 500)
            : await store.searchPeople(scope, query, 500);
        if (values.json) print(JSON.stringify(people, null, 2));
        else if (people.length === 0)
          print(
            query
              ? `Nobody matches "${query}".`
              : "Nobody yet. Start with: ambit import <file>",
          );
        else for (const p of people) print(summaryLine(p));
        return 0;
      }
      case "in": {
        const places = phrases(args);
        if (places.length === 0) throw new UsageError("Name a place.");
        const found = await store.peopleIn(scope, places);
        if (values.json) print(JSON.stringify(found, null, 2));
        else {
          if (found.people.length === 0)
            print(`Nobody is on record as being in ${places.join(", ")}.`);
          for (const p of found.people)
            print(
              `${String(p.score).padStart(3)}  ${summaryLine(p)}\n     ${p.location}`,
            );
          if (found.notLocated.length > 0)
            print(
              `Ambit knows where ${found.located} ${found.located === 1 ? "person is" : "people are"}. Ask your AI client to look up the rest.`,
            );
        }
        return 0;
      }
      case "find": {
        const wanted = phrases(args);
        if (wanted.length === 0) throw new UsageError("Say what to look for.");
        const found = await store.searchKnowledge(scope, wanted);
        if (values.json) print(JSON.stringify(found, null, 2));
        else if (found.length === 0)
          print(`Nothing known about anyone mentions ${wanted.join(", ")}.`);
        else
          for (const f of found) {
            print(`${String(f.score).padStart(3)}  ${summaryLine(f.person)}`);
            for (const m of f.matches)
              print(
                `     ${m.what}: ${m.text}${m.asOf ? ` (${m.asOf})` : ""}${m.source ? ` ${m.source}` : ""}`,
              );
          }
        return 0;
      }
      case "mutual": {
        const person = await onePerson(store, scope, args.join(" "));
        if (!person) return 1;
        const mutual = await store.mutualContacts(scope, person.id);
        if (values.json) print(JSON.stringify(mutual, null, 2));
        else if (mutual.length === 0)
          print("Nothing on record shows anyone else you know knowing them.");
        else for (const m of mutual) print(mutualLine(m));
        return 0;
      }
      case "intro": {
        const query = args.join(" ");
        if (query === "") throw new UsageError("Name a company or a person.");
        const byId = await store.getPerson(scope, query);
        const atCompany = byId ? [] : await store.peopleAt(scope, query, 1);
        const target =
          byId || atCompany.length === 0
            ? await onePerson(store, scope, query)
            : null;
        if (!target && atCompany.length === 0) return 1;
        const found = await store.introductions(
          scope,
          target ? { personId: target.id } : { company: query },
        );
        if (values.json) print(JSON.stringify(found, null, 2));
        else {
          if (!target)
            for (const p of found.direct.slice(0, 25))
              print(`${String(p.score).padStart(3)}  ${summaryLine(p)}`);
          print(
            found.through.length === 0
              ? "Nobody on record could introduce you."
              : "Could introduce you:",
          );
          for (const t of found.through)
            print(
              `${String(t.score).padStart(3)}  ${summaryLine(t.person)}\n     to ${nameText(t.to.name, t.to.email)}: ${t.why}`,
            );
        }
        return 0;
      }
      case "lookups": {
        const whole = (name: "met" | "ahead" | "emailed" | "stale") => {
          const value = values[name];
          if (value === undefined) return undefined;
          const n = Number(value);
          if (!Number.isInteger(n) || n < 1)
            throw new UsageError(`--${name} is a whole number, 1 or more.`);
          return n;
        };
        const [met, ahead, emailed, stale] = [
          whole("met"),
          whole("ahead"),
          whole("emailed"),
          whole("stale"),
        ];
        const group = {
          ...(met ? { metMonths: met } : {}),
          ...(ahead ? { meetingMonths: ahead } : {}),
          ...(emailed ? { emailedMonths: emailed } : {}),
          ...(values.at ? { company: values.at } : {}),
          ...(values.tag ? { tag: values.tag } : {}),
          ...(values.everyone ? { everyone: true } : {}),
        };
        const queue = await store.lookupQueue(
          scope,
          Object.keys(group).length > 0 ? group : DEFAULT_LOOKUP,
          stale ? { staleDays: stale } : {},
        );
        print(values.json ? JSON.stringify(queue, null, 2) : lookupText(queue));
        return 0;
      }
      case "guests": {
        const [file] = args;
        if (!file) throw new UsageError("Name the file with the guest list.");
        const handle = Bun.file(file);
        if (!(await handle.exists()))
          throw new UsageError(`No file at ${file}`);
        const guests = await store.matchGuests(
          scope,
          parseGuests(await handle.text()),
        );
        if (values.json) print(JSON.stringify(guests, null, 2));
        else {
          const known = guests.filter((g) => g.status !== "not_found");
          for (const g of known) {
            print(
              `${g.given.name ?? g.given.email}: ${g.status === "known" ? "" : "maybe, "}${g.why}`,
            );
            for (const p of g.people)
              print(
                `  ${String(p.score).padStart(3)}  ${summaryLine(p)}${p.goneQuiet ? `\n       ${p.goneQuiet}` : ""}`,
              );
          }
          print(
            `You may know ${known.length} of the ${guests.length} on the list.`,
          );
        }
        return 0;
      }
      case "link": {
        const [a, b, ...how] = args;
        if (!a || !b || how.length === 0)
          throw new UsageError(
            "Usage: ambit link <id> <id> <how they know each other>",
          );
        const { linkId } = await store.linkPeople(scope, a, b, {
          how: how.join(" "),
          sourceKind: "manual",
        });
        print(`Noted. Undo with: ambit unlink ${linkId}`);
        return 0;
      }
      case "unlink": {
        const [linkId] = args;
        if (!linkId || !(await store.unlinkPeople(scope, linkId)))
          throw new UsageError(
            "Give the link's id (see: ambit person <name> --json).",
          );
        print("Taken back.");
        return 0;
      }
      case "person": {
        const person = await onePerson(store, scope, args.join(" "));
        if (!person) return 1;
        print(
          values.json ? JSON.stringify(person, null, 2) : personText(person),
        );
        return 0;
      }
      case "top": {
        const people = await store.strongest(scope, 25);
        if (values.json) print(JSON.stringify(people, null, 2));
        else if (people.length === 0)
          print(
            "No scores yet. Connect mail and calendar: ambit connect google, or ambit connect microsoft",
          );
        else
          for (const p of people)
            print(
              `${String(p.score).padStart(3)}  ${summaryLine(p)}\n     ${p.explanation}`,
            );
        return 0;
      }
      case "reconnect": {
        const people = await store.reconnectSuggestions(scope, 15);
        if (values.json) print(JSON.stringify(people, null, 2));
        else if (people.length === 0)
          print("Nobody you regularly talk to has gone quiet.");
        else for (const p of people) print(`${summaryLine(p)}\n  ${p.why}`);
        return 0;
      }
      case "meetings": {
        const days = args[0] === undefined ? 7 : Number(args[0]);
        if (!Number.isInteger(days) || days < 1 || days > 30)
          throw new UsageError("Usage: ambit meetings [days, 1 to 30]");
        const meetings = await store.upcomingMeetings(scope, { days });
        if (values.json) print(JSON.stringify(meetings, null, 2));
        else if (meetings.length === 0)
          print(`No meetings with anyone else in the next ${days} days.`);
        else {
          for (const m of meetings) {
            print(`${when(m.at)}  ${m.subject ?? "(no title)"}  ${m.id}`);
            print(
              `  with ${m.people.map((p) => nameText(p.name, p.email, p.email ?? "(no name)")).join(", ")}`,
            );
          }
        }
        return 0;
      }
      case "brief": {
        const [meetingId] = args;
        const brief = await store.meetingBrief(scope, meetingId);
        if (!brief) {
          if (meetingId)
            throw new UsageError(
              `No upcoming meeting ${meetingId} (see: ambit meetings).`,
            );
          print("No meetings with anyone else in the next 30 days.");
          return 0;
        }
        print(values.json ? JSON.stringify(brief, null, 2) : briefText(brief));
        return 0;
      }
      case "facts": {
        const items = await store.factsToReview(scope, 200);
        if (values.json) print(JSON.stringify(items, null, 2));
        else if (items.length === 0) print("Nothing to review.");
        else {
          for (const i of items) {
            print(
              `${i.factId}  ${i.personName ?? "(no name)"}: ${i.kind.replace("_", " ")} "${i.value}"${i.quote ? `  (from "${i.quote}")` : ""}`,
            );
          }
          print(
            "Keep one with: ambit confirm-fact <id>. Remove one with: ambit remove-fact <id>",
          );
        }
        return 0;
      }
      case "confirm-fact":
      case "remove-fact":
      case "restore-fact": {
        const [factId] = args;
        if (!factId)
          throw new UsageError(
            "Give the fact id (see: ambit facts, or ambit person <name> --json).",
          );
        const done =
          command === "confirm-fact"
            ? await store.confirmFact(scope, factId)
            : command === "remove-fact"
              ? await store.removeFact(scope, factId)
              : await store.restoreFact(scope, factId);
        if (!done)
          throw new UsageError(
            `No fact ${factId} to ${command.replace("-fact", "")}.`,
          );
        print(
          command === "confirm-fact"
            ? "Confirmed."
            : command === "remove-fact"
              ? `Removed. It will not come back from an import or a conversation. Undo with: ambit restore-fact ${factId}`
              : "Restored.",
        );
        return 0;
      }
      case "tag":
      case "untag": {
        const [who, ...tagWords] = args;
        const tag = tagWords.join(" ");
        if (!who || !tag)
          throw new UsageError(`Usage: ambit ${command} <person> <tag>`);
        const person = await onePerson(store, scope, who);
        if (!person) return 1;
        if (command === "tag") {
          const result = await store.tag(scope, person.id, tag);
          print(
            result.added
              ? `Tagged ${person.name ?? person.id} "${result.tag}".`
              : `Already tagged "${result.tag}".`,
          );
        } else {
          print(
            (await store.untag(scope, person.id, tag))
              ? `Took "${tag}" off.`
              : `Not tagged "${tag}".`,
          );
        }
        return 0;
      }
      case "tags": {
        const tag = args.join(" ");
        if (tag) {
          const people = await store.peopleTagged(scope, tag);
          if (values.json) print(JSON.stringify(people, null, 2));
          else if (people.length === 0) print(`Nobody is tagged "${tag}".`);
          else for (const p of people) print(summaryLine(p));
        } else {
          const tags = await store.tags(scope);
          if (values.json) print(JSON.stringify(tags, null, 2));
          else if (tags.length === 0)
            print("No tags yet. Add one with: ambit tag <person> <tag>");
          else for (const t of tags) print(`${t.name} (${t.people})`);
        }
        return 0;
      }
      case "closeness": {
        const [who, level] = args;
        if (!who || !level || !(level in CLOSENESS))
          throw new UsageError(
            "Usage: ambit closeness <person> <close|distant|never|clear>",
          );
        const person = await onePerson(store, scope, who);
        if (!person) return 1;
        await store.setCloseness(scope, person.id, CLOSENESS[level] ?? null);
        print(
          level === "clear"
            ? "Cleared."
            : `Marked ${person.name ?? person.id} ${level === "never" ? "never to suggest" : level}.`,
        );
        return 0;
      }
      case "pin": {
        const [who, value] = args;
        const score = value === "clear" ? null : Number(value);
        if (
          !who ||
          value === undefined ||
          (score !== null &&
            !(Number.isInteger(score) && score >= 0 && score <= 100))
        ) {
          throw new UsageError("Usage: ambit pin <person> <0-100|clear>");
        }
        const person = await onePerson(store, scope, who);
        if (!person) return 1;
        await store.pinScore(scope, person.id, score);
        print(
          score === null
            ? "Unpinned; the score comes from mail and meetings again."
            : `Pinned at ${score}.`,
        );
        return 0;
      }
      case "connect": {
        const [provider] = args;
        const secrets = options.secrets ?? keychainSecrets();
        let connection: Connection;
        if (provider === "google") {
          const client = await oauthClient(values["client-file"]);
          connection = await connectGoogle(store, scope, secrets, client, {
            open: openBrowser,
          });
        } else if (provider === "microsoft") {
          const clientId =
            values["client-id"] ?? process.env.AMBIT_MICROSOFT_CLIENT_ID;
          if (!clientId) {
            throw new UsageError(
              'Ambit signs in with your own Microsoft Entra app. Register one ("Mobile and desktop applications", redirect http://localhost; see docs/sync.md), then run: ambit connect microsoft --client-id <its application id>',
            );
          }
          connection = await connectMicrosoft(
            store,
            scope,
            secrets,
            { clientId, ...(values.tenant ? { tenant: values.tenant } : {}) },
            { open: (url) => openBrowser(url, "Microsoft") },
          );
        } else {
          throw new UsageError(
            "Usage: ambit connect google [--client-file FILE] | ambit connect microsoft --client-id ID",
          );
        }
        print(
          `Connected ${connection.account}. Reading your calendar and mail now; this can take a while the first time.`,
        );
        return (await syncAll(store, scope, secrets)) > 0 ? 1 : 0;
      }
      case "sync": {
        const connections = await store.connections(scope);
        if (connections.length === 0)
          throw new UsageError(
            "Nothing connected. Start with: ambit connect google, or ambit connect microsoft",
          );
        return (await syncAll(
          store,
          scope,
          options.secrets ?? keychainSecrets(),
        )) > 0
          ? 1
          : 0;
      }
      case "connections": {
        const connections = await store.connections(scope);
        if (values.json) print(JSON.stringify(connections, null, 2));
        else if (connections.length === 0)
          print(
            "Nothing connected. Start with: ambit connect google, or ambit connect microsoft",
          );
        else for (const c of connections) print(connectionLine(c));
        return 0;
      }
      case "disconnect": {
        const [account] = args;
        const connection = (await store.connections(scope)).find(
          (c) => c.account === account?.trim().toLowerCase(),
        );
        if (!connection)
          throw new UsageError(
            `No connected account ${account ?? ""} (see: ambit connections).`,
          );
        const { forgotten } = await disconnectAccount(
          store,
          scope,
          options.secrets ?? keychainSecrets(),
          connection,
          {
            forget: values.forget,
          },
        );
        print(
          `Disconnected ${connection.account} and signed out.${values.forget ? ` Removed ${forgotten} interactions it brought in.` : ""}`,
        );
        if (connection.provider === "microsoft") {
          print(
            "To take back the app's access too, remove it at https://myaccount.microsoft.com (Apps and services).",
          );
        }
        return 0;
      }
      case "merges": {
        const merges = await store.listMerges(scope);
        if (values.json) print(JSON.stringify(merges, null, 2));
        else if (merges.length === 0) print("No merges.");
        else {
          for (const m of merges) {
            print(
              `${m.id}  ${m.merged ?? "(no name)"} into ${m.kept.name ?? "(no name)"}: ${describeReason(m.reason)}`,
            );
          }
          print("Undo one with: ambit split <merge-id>");
        }
        return 0;
      }
      case "duplicates": {
        const pairs = await store.possibleDuplicates(scope);
        if (values.json) print(JSON.stringify(pairs, null, 2));
        else if (pairs.length === 0)
          print("No entries look like the same person.");
        else {
          for (const p of pairs)
            print(
              `${p.a.name} (${p.a.headline ?? p.a.email ?? "no details"})  and  ${p.b.name} (${p.b.headline ?? p.b.email ?? "no details"})\n  ${p.why}. Merge: ambit merge ${p.a.id} ${p.b.id}   Two people: ambit not-same ${p.a.id} ${p.b.id}`,
            );
        }
        return 0;
      }
      case "not-same": {
        const [a, b] = args;
        if (!a || !b) throw new UsageError("Give the ids of the two people.");
        await store.markNotSame(scope, a, b);
        print("Noted: they will not be suggested as one person again.");
        return 0;
      }
      case "rematch": {
        const { merged } = await store.rematch(scope);
        print(
          merged === 0
            ? "Nothing new to match."
            : `Matched ${merged === 1 ? "1 pair" : `${merged} pairs`} with today's rules. See them with: ambit merges`,
        );
        return 0;
      }
      case "merge": {
        const [keep, other] = args;
        if (!keep || !other)
          throw new UsageError(
            "Give the id to keep and the id to merge into it.",
          );
        const mergeId = await store.merge(scope, keep, other);
        print(`Merged. Undo with: ambit split ${mergeId}`);
        return 0;
      }
      case "split": {
        const [mergeId] = args;
        if (!mergeId)
          throw new UsageError("Give the merge id (see: ambit merges).");
        await store.split(scope, mergeId);
        print("Split. Both people are back as they were.");
        return 0;
      }
      case "remove": {
        if (args.length === 0)
          throw new UsageError("Give the id of each person to remove.");
        const people = [];
        for (const id of new Set(args)) {
          const person = await store.getPerson(scope, id);
          if (!person)
            throw new UsageError(`No person ${id}. Nothing was removed.`);
          people.push(person);
        }
        if (!values.yes) {
          for (const p of people) {
            const email =
              p.identifiers.find((i) => i.kind === "email")?.raw ?? null;
            print(
              `${[nameText(p.name, email), email].filter(Boolean).join(" · ")}  ${p.id}`,
            );
          }
          print(
            `Nothing removed yet. Add --yes to remove ${people.length === 1 ? "them" : `these ${people.length}`} and everything about them. It cannot be undone.`,
          );
          return 1;
        }
        const ids = people.map((p) => p.id);
        // Backups first: if one cannot be changed, nobody is gone from here but still there.
        let changed = 0;
        if (values.backups) {
          const entries: string[] = [];
          for (const id of ids)
            entries.push(...(await store.entriesOf(scope, id)));
          changed = await removeFromBackups(dbPath, entries);
        }
        let removed = 0;
        for (const id of ids)
          if (await store.removePerson(scope, id)) removed++;
        print(
          `Removed ${removed === 1 ? "1 person" : `${removed} people`}. No sync or import will add them again.`,
        );
        await store.compact();
        const held = listBackups(dbPath).length;
        if (values.backups)
          print(`Also removed from ${changed} of ${held} backups.`);
        else if (held > 0)
          print(
            `Your ${held === 1 ? "backup" : `${held} backups`} may still hold them; the newest 7 are kept.`,
          );
        return 0;
      }
      case "let-back": {
        const [address] = args;
        if (!address)
          throw new UsageError("Give the email address of who to let back.");
        const lifted = await store.letBack(scope, address);
        print(
          lifted
            ? "They can be added again, by your next import, mail to them or meeting with them."
            : "Nobody you removed had that address.",
        );
        return lifted ? 0 : 1;
      }
      case "requests": {
        const found = await store.onlyFromRequests(scope);
        if (values.json) print(JSON.stringify(found, null, 2));
        else if (found.length === 0)
          print("Nobody is here only because of such a request.");
        else {
          for (const { person, subjects } of found)
            print(`${summaryLine(person)}\n  ${subjects.join("\n  ")}`);
          print("Remove any of them with: ambit remove <id>...");
        }
        return 0;
      }
      case "export": {
        const format = (values.format ?? "json") as ExportFormat;
        if (!["json", "csv", "vcard"].includes(format))
          throw new UsageError("--format is json, csv or vcard.");
        const text = exportPeople(
          values.tag
            ? await store.peopleById(
                scope,
                (await store.peopleTagged(scope, values.tag)).map((p) => p.id),
              )
            : await store.allPeople(scope),
          format,
        );
        if (values.out) {
          await Bun.write(values.out, text);
          print(`Wrote ${values.out}.`);
        } else process.stdout.write(text);
        return 0;
      }
      case "open": {
        const port = values.port === undefined ? 0 : Number(values.port);
        if (!Number.isInteger(port) || port < 0 || port > 65535)
          throw new UsageError("--port is a number from 1 to 65535");
        const view = startLocalView({ store, scope, port });
        print(`Ambit is open at ${view.url}`);
        print(
          "This link works only on this computer, until you stop Ambit with Ctrl-C.",
        );
        if (!values["no-browser"]) void openUrl(view.url);
        await new Promise<void>((resolve) => {
          process.once("SIGINT", resolve);
          process.once("SIGTERM", resolve);
        });
        await view.stop();
        return 0;
      }
      case "mcp": {
        const secrets = options.secrets ?? keychainSecrets();
        const hasAccounts = (await store.connections(scope)).some(
          (c) => c.status === "connected",
        );
        let timer: ReturnType<typeof setInterval> | undefined;
        if (hasAccounts && !values["no-sync"]) {
          // Quiet: stdout carries only the protocol; problems go to stderr, which clients log.
          let running = false;
          const tick = async () => {
            if (running) return;
            const done = takeTurn(dbPath);
            if (!done) return;
            running = true;
            await syncAll(store, scope, secrets, true).finally(() => {
              running = false;
              done();
            });
          };
          setTimeout(tick, 5_000);
          timer = setInterval(tick, 30 * 60_000);
        }
        // One view for as long as the client runs, started when it is first asked for.
        let view: LocalView | undefined;
        const openView = async (path: string) => {
          view ??= startLocalView({ store, scope });
          const url = view.link(path);
          return { opened: await openUrl(url), url };
        };
        await serveStdio(
          { store, scope, readContactFile, readPage, openView, inlineReview },
          { name: "ambit", version: pkg.version },
        );
        if (timer) clearInterval(timer);
        await view?.stop();
        return 0;
      }
      default:
        throw new UsageError(`Unknown command "${command}". See: ambit --help`);
    }
  } finally {
    await store.close();
  }
}

/**
 * Run the command and exit with its code: 2 for a usage problem, 1 for anything else that failed.
 * Called by bin.ts, the entry point of the binary and of `bun packages/cli/src/bin.ts`.
 */
export function main(argv: string[]): void {
  run(argv).then(
    (code) => process.exit(code),
    (e: unknown) => {
      const usage =
        e instanceof UsageError || e instanceof UnrecognizedContactFileError;
      if (e instanceof SignInError) {
        process.stderr.write(`ambit: ${e.message}\n`);
        process.exit(1);
      }
      process.stderr.write(
        `ambit: ${e instanceof Error ? e.message : String(e)}\n`,
      );
      process.exit(usage ? 2 : 1);
    },
  );
}
