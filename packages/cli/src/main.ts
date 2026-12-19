#!/usr/bin/env bun
/**
 * The `ambit` command.
 *
 * Output for people goes to stdout; problems go to stderr with a non-zero exit. `ambit mcp` speaks
 * only the protocol on stdout.
 */
import { mkdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import { parseArgs } from "node:util";
import { UnrecognizedContactFileError } from "@ambit/importers";
import { describeReason, personText, serveStdio } from "@ambit/mcp";
import {
  AmbitStore,
  backupDatabase,
  type ExportFormat,
  exportPeople,
  listBackups,
  openSqlite,
  type PersonSummary,
  restoreDatabase,
} from "@ambit/store";
import pkg from "../package.json";
import { defaultDatabasePath } from "./paths";

const HELP = `ambit ${pkg.version}: know the people you know, on your own computer.

Usage: ambit <command> [options]

Commands:
  import <file>...             Import contact files: vCard (.vcf), LinkedIn's Connections.csv,
                               Google Contacts CSV or Outlook CSV. The format is recognised.
  people [query]               List everyone, or search by name, email, phone, profile or company.
  person <id or name>          Everything about one person, and where each detail came from.
  at <company>                 People who work or worked at a company.
  merges                       Merges in place, newest first, with why each happened.
  merge <keep-id> <other-id>   Merge two people by hand.
  split <merge-id>             Undo a merge.
  export [--format F] [--out FILE]
                               Everyone, as json (default), csv or vcard.
  backup                       Save today's backup beside the database; the newest 7 are kept.
  restore <backup-file>        Put a backup back. The current database is saved first.
  mcp                          Serve your network to an AI client over MCP (stdio).
  where                        Show where the database is.

Options:
  --db <path>     The database file. Default: AMBIT_DB, or your system's app data folder.
  --json          Machine-readable output for people, person, at and merges.
  -h, --help      This help.
  -v, --version   The version.
`;

class UsageError extends Error {}

function print(text: string) {
  process.stdout.write(`${text}\n`);
}

function summaryLine(p: PersonSummary): string {
  return [p.name ?? "(no name)", p.headline, p.email].filter(Boolean).join(" · ") + `  ${p.id}`;
}

async function openStore(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const store = await AmbitStore.open(openSqlite(path));
  return { store, scope: await store.localScope() };
}

export async function run(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      db: { type: "string" },
      json: { type: "boolean", default: false },
      format: { type: "string" },
      out: { type: "string" },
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
    print(`Saved ${path}${removed.length > 0 ? `; removed ${removed.length} older` : ""}.`);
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
    print(`Restored ${backup}.${saved ? ` The database before it is at ${saved}.` : ""}`);
    return 0;
  }

  const { store, scope } = await openStore(dbPath);
  try {
    switch (command) {
      case "import": {
        if (args.length === 0) throw new UsageError("Name at least one file to import.");
        for (const file of args) {
          const handle = Bun.file(file);
          if (!(await handle.exists())) throw new UsageError(`No file at ${file}`);
          const report = await store.importFile(scope, { label: basename(file), text: await handle.text() });
          if (report.status === "already_imported") {
            print(`${file}: already imported on ${new Date(report.importedAt).toISOString().slice(0, 10)} as ${report.label}; nothing changed.`);
            continue;
          }
          const parts = [`${report.created} new`, `${report.updated} matched people you already had`];
          if (report.merged > 0) parts.push(`${report.merged} merged (see: ambit merges)`);
          if (report.skipped > 0) parts.push(`${report.skipped} skipped, with nothing to identify them by`);
          print(`${file} (${report.format}, ${report.records} records): ${parts.join(", ")}.`);
          for (const look of report.lookalikes) {
            print(`  ${look.sourceRef} looked like ${look.lookalikeIds.length} people equally; kept apart. Merge by hand if they are one: ambit merge <keep> <other>`);
          }
          for (const warning of report.warnings) print(`  Note: ${warning}`);
        }
        return 0;
      }
      case "people":
      case "at": {
        const query = args.join(" ");
        if (command === "at" && query === "") throw new UsageError("Name a company.");
        const people =
          command === "at" ? await store.peopleAt(scope, query, 500) : await store.searchPeople(scope, query, 500);
        if (values.json) print(JSON.stringify(people, null, 2));
        else if (people.length === 0) print(query ? `Nobody matches "${query}".` : "Nobody yet. Start with: ambit import <file>");
        else for (const p of people) print(summaryLine(p));
        return 0;
      }
      case "person": {
        const query = args.join(" ");
        if (query === "") throw new UsageError("Name a person, or give their id.");
        let person = await store.getPerson(scope, query);
        if (!person) {
          const found = await store.searchPeople(scope, query, 20);
          if (found.length === 0) throw new UsageError(`Nobody matches "${query}".`);
          if (found.length > 1) {
            print(`Several people match "${query}":`);
            for (const p of found) print(`  ${summaryLine(p)}`);
            return 1;
          }
          person = found[0] ? await store.getPerson(scope, found[0].id) : null;
        }
        if (!person) throw new UsageError(`Nobody matches "${query}".`);
        print(values.json ? JSON.stringify(person, null, 2) : personText(person));
        return 0;
      }
      case "merges": {
        const merges = await store.listMerges(scope);
        if (values.json) print(JSON.stringify(merges, null, 2));
        else if (merges.length === 0) print("No merges.");
        else {
          for (const m of merges) {
            print(`${m.id}  ${m.merged ?? "(no name)"} into ${m.kept.name ?? "(no name)"}: ${describeReason(m.reason)}`);
          }
          print("Undo one with: ambit split <merge-id>");
        }
        return 0;
      }
      case "merge": {
        const [keep, other] = args;
        if (!keep || !other) throw new UsageError("Give the id to keep and the id to merge into it.");
        const mergeId = await store.merge(scope, keep, other);
        print(`Merged. Undo with: ambit split ${mergeId}`);
        return 0;
      }
      case "split": {
        const [mergeId] = args;
        if (!mergeId) throw new UsageError("Give the merge id (see: ambit merges).");
        await store.split(scope, mergeId);
        print("Split. Both people are back as they were.");
        return 0;
      }
      case "export": {
        const format = (values.format ?? "json") as ExportFormat;
        if (!["json", "csv", "vcard"].includes(format)) throw new UsageError("--format is json, csv or vcard.");
        const text = exportPeople(await store.allPeople(scope), format);
        if (values.out) {
          await Bun.write(values.out, text);
          print(`Wrote ${values.out}.`);
        } else process.stdout.write(text);
        return 0;
      }
      case "mcp":
        await serveStdio({ store, scope }, { name: "ambit", version: pkg.version });
        return 0;
      default:
        throw new UsageError(`Unknown command "${command}". See: ambit --help`);
    }
  } finally {
    await store.close();
  }
}

if (import.meta.main) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      const usage = e instanceof UsageError || e instanceof UnrecognizedContactFileError;
      process.stderr.write(`ambit: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(usage ? 2 : 1);
    },
  );
}
