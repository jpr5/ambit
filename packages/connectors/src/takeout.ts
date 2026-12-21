/// <reference path="./mbox-reader.d.ts" />
/**
 * Mail and calendar from a Google Takeout export: the Mail folder's .mbox and the Calendar folder's
 * .ics files. Only headers are read from the mbox, never a body, and each message and meeting goes
 * through the same rules in core as a live sync. Nothing is fetched: it works on files on the
 * person's own computer, with no app to register and no sign-in.
 */
import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import {
  type CalendarAttendee,
  type CalendarEvent,
  type FoundInteraction,
  interactionFromEvent,
  interactionFromMail,
  type MailHeaders,
  normalizeEmail,
  parseAddressList,
  type Scope,
} from "@ambit/core";
import type { AmbitStore } from "@ambit/store";
import type { Attendee, Organizer, VEvent } from "node-ical";

/**
 * The mbox and calendar libraries load only when a Takeout import runs: every other ambit command
 * starts without them (on a cold Windows machine they cost seconds).
 */
const loadIcal = async () => (await import("node-ical")).default;
const loadMbox = async () => (await import("mbox-reader")).mboxReader;

const DAY = 86_400_000;
export const TAKEOUT = "takeout";

/** Gmail's label names in a Takeout mbox, as the labels the rules in core know. */
const LABELS: Record<string, string> = {
  sent: "SENT",
  inbox: "INBOX",
  spam: "SPAM",
  trash: "TRASH",
  draft: "DRAFT",
  drafts: "DRAFT",
  "category promotions": "CATEGORY_PROMOTIONS",
  "category social": "CATEGORY_SOCIAL",
  "category updates": "CATEGORY_UPDATES",
  "category forums": "CATEGORY_FORUMS",
  chat: "CHAT",
};

export function gmailLabels(labels: readonly string[]): string[] {
  return labels.flatMap((label) => {
    const known = LABELS[label.trim().toLowerCase()];
    return known ? [known] : [];
  });
}

/** The headers the rules read, from mbox-reader's map of lower-case name to header lines. */
const WANTED = [
  "from",
  "to",
  "cc",
  "date",
  "subject",
  "message-id",
  "delivered-to",
  "list-id",
  "list-unsubscribe",
  "precedence",
  "auto-submitted",
];

type MboxMessage = {
  returnPath?: string | false;
  time?: Date | false;
  labels?: string[];
  headers?: Map<string, string[]>;
};

/**
 * One message's headers in the shape core reads. Its id is Gmail's own: Takeout writes the message's
 * number on the From line, the same id Gmail's API gives in hexadecimal.
 */
export function mailFromMbox(message: MboxMessage): MailHeaders | null {
  const headers: Record<string, string> = {};
  for (const name of WANTED) {
    const lines = message.headers?.get(name);
    if (lines && lines.length > 0)
      headers[name] = lines
        .join(", ")
        .replace(/\r?\n[ \t]+/g, " ")
        .trim();
  }
  const fromLine =
    typeof message.returnPath === "string" ? message.returnPath : "";
  const number = /^(\d{15,20})@/.exec(fromLine)?.[1];
  const id = number
    ? BigInt(number).toString(16)
    : (headers["message-id"] ?? null);
  if (!id) return null;
  const dated = headers.date ? Date.parse(headers.date) : Number.NaN;
  const at = Number.isNaN(dated)
    ? message.time instanceof Date
      ? message.time.getTime()
      : Number.NaN
    : dated;
  return { id, at, headers, labels: gmailLabels(message.labels ?? []) };
}

type Param = { val?: unknown; params?: Record<string, unknown> };

function paramValue(value: Attendee | Organizer | undefined): {
  email: string | null;
  params: Record<string, unknown>;
} {
  if (value === undefined) return { email: null, params: {} };
  const raw =
    typeof value === "string" ? value : String((value as Param).val ?? "");
  const params =
    typeof value === "string" ? {} : ((value as Param).params ?? {});
  return { email: normalizeEmail(raw.replace(/^mailto:/i, "")), params };
}

const RESPONSES: Record<string, string> = {
  ACCEPTED: "accepted",
  DECLINED: "declined",
  TENTATIVE: "tentative",
  "NEEDS-ACTION": "needsAction",
};

/**
 * One occurrence of an event as core reads it, or null when it is not on the person's own calendar
 * (they neither organised it nor were invited): a teammate's shared calendar, a holiday calendar.
 */
export function eventFromIcs(
  event: VEvent,
  start: Date,
  allDay: boolean,
  me: ReadonlySet<string>,
): CalendarEvent | null {
  const organizer = paramValue(event.organizer).email;
  const list = event.attendee
    ? Array.isArray(event.attendee)
      ? event.attendee
      : [event.attendee]
    : [];
  const attendees: CalendarAttendee[] = list.flatMap((a) => {
    const { email, params } = paramValue(a);
    if (!email) return [];
    const type = String(params.CUTYPE ?? "").toUpperCase();
    return [
      {
        email,
        name: typeof params.CN === "string" ? params.CN : null,
        self: me.has(email),
        resource: type === "ROOM" || type === "RESOURCE",
        response:
          RESPONSES[String(params.PARTSTAT ?? "").toUpperCase()] ?? null,
        organizer: email === organizer,
      },
    ];
  });
  // An event with nobody on it is the calendar owner's own block of time.
  const mine =
    (organizer === null && attendees.length === 0) ||
    (organizer !== null && me.has(organizer)) ||
    attendees.some((a) => a.self);
  if (!mine) return null;
  const summary = event.summary;
  const title =
    typeof summary === "string"
      ? summary
      : String((summary as Param | undefined)?.val ?? "");
  return {
    id: `${event.uid}/${start.toISOString()}`,
    status: event.status === "CANCELLED" ? "cancelled" : "confirmed",
    start: allDay ? null : start.getTime(),
    title: title || null,
    attendees,
  };
}

/** Every occurrence between `from` and `to` of the events in one .ics file. */
export async function eventsFromIcs(
  text: string,
  me: ReadonlySet<string>,
  from: number,
  to: number,
): Promise<{ events: CalendarEvent[]; notMine: number }> {
  const ical = await loadIcal();
  const parsed = ical.sync.parseICS(text);
  const events: CalendarEvent[] = [];
  let notMine = 0;
  const add = (event: VEvent, start: Date, allDay: boolean) => {
    const found = eventFromIcs(event, start, allDay, me);
    if (found) events.push(found);
    else notMine++;
  };
  for (const item of Object.values(parsed)) {
    if (!item || item.type !== "VEVENT") continue;
    const event = item as VEvent;
    if (event.rrule) {
      for (const instance of ical.expandRecurringEvent(event, {
        from: new Date(from),
        to: new Date(to),
      }))
        add(instance.event, instance.start, instance.isFullDay);
      continue;
    }
    const start = event.start?.getTime();
    if (start === undefined || start < from || start > to) continue;
    add(event, event.start, event.datetype === "date");
  }
  return { events, notMine };
}

/** The .mbox and .ics files in a Takeout folder, or the one file named. */
export async function takeoutFiles(
  path: string,
): Promise<{ mbox: string[]; ics: string[] }> {
  const found = { mbox: [] as string[], ics: [] as string[] };
  const visit = async (p: string) => {
    const info = await stat(p);
    if (info.isDirectory()) {
      for (const entry of await readdir(p)) await visit(join(p, entry));
      return;
    }
    const ext = extname(p).toLowerCase();
    if (ext === ".mbox") found.mbox.push(p);
    else if (ext === ".ics") found.ics.push(p);
  };
  await visit(path);
  return found;
}

export type TakeoutReport = {
  account: string;
  mailFiles: number;
  calendarFiles: number;
  messages: number;
  events: number;
  added: number;
  newPeople: number;
  unknownSkipped: number;
  skipped: Record<string, number>;
};

export type TakeoutOptions = {
  /** The person's own address. Found from the export when left out. */
  account?: string;
  /** How far back to read. */
  lookbackDays?: number;
  /** How far ahead the calendar is read, for upcoming meetings. */
  aheadDays?: number;
  now?: number;
  onProgress?: (messagesRead: number) => void;
};

/**
 * Read a Takeout export into interactions, under a "takeout" connection for the account. Reading it
 * again adds nothing new: every message and meeting is recorded by its own id.
 */
export async function importTakeout(
  store: AmbitStore,
  scope: Scope,
  path: string,
  options: TakeoutOptions = {},
): Promise<TakeoutReport> {
  const now = options.now ?? Date.now();
  const from = now - (options.lookbackDays ?? 365) * DAY;
  const to = now + (options.aheadDays ?? 60) * DAY;
  const files = await takeoutFiles(path);
  if (files.mbox.length === 0 && files.ics.length === 0)
    throw new Error(
      `No .mbox or .ics files in ${path}. Unzip the Takeout export and name its folder.`,
    );

  const skipped: Record<string, number> = {};
  const skip = (why: string) => {
    skipped[why] = (skipped[why] ?? 0) + 1;
  };
  const me = new Set<string>();
  let account = options.account ? normalizeEmail(options.account) : null;
  if (account) me.add(account);
  // Takeout names the primary calendar after the account.
  if (!account) {
    for (const file of files.ics) {
      const named = normalizeEmail(basename(file, extname(file)));
      if (named) {
        account = named;
        me.add(named);
        break;
      }
    }
  }

  // Read every header first: mail you sent then adds people before their replies are matched.
  const mail: MailHeaders[] = [];
  let messages = 0;
  const mboxReader = files.mbox.length > 0 ? await loadMbox() : null;
  for (const file of files.mbox) {
    if (!mboxReader) break;
    for await (const message of mboxReader(createReadStream(file))) {
      messages++;
      if (messages % 5000 === 0) options.onProgress?.(messages);
      const headers = mailFromMbox(message as MboxMessage);
      if (!headers) {
        skip("no id");
        continue;
      }
      if (!account) {
        const delivered = normalizeEmail(headers.headers["delivered-to"] ?? "");
        if (delivered) {
          account = delivered;
          me.add(delivered);
        }
      }
      if (headers.labels?.includes("SENT")) {
        const sender = parseAddressList(headers.headers.from ?? "")[0];
        if (sender) me.add(sender.email);
      }
      if (Number.isNaN(headers.at)) skip("date not readable");
      else if (headers.at < from || headers.at > now) skip("outside the year");
      else if (headers.labels?.includes("CHAT")) skip("chat message");
      else mail.push(headers);
    }
  }
  if (!account)
    throw new Error(
      "Could not tell whose export this is. Name the account: --account you@example.com",
    );

  const found: FoundInteraction[] = [];
  for (const headers of mail) {
    const result = interactionFromMail(headers, me);
    if ("skipped" in result)
      skip(
        result.skipped.startsWith("label ")
          ? "promotions, social, updates, forums, spam or trash"
          : result.skipped
              .replace(/^\d+ recipients$/, "too many recipients")
              .replace(/^precedence .*$/, "mailing list"),
      );
    else found.push(result);
  }
  let events = 0;
  for (const file of files.ics) {
    const read = await eventsFromIcs(await Bun.file(file).text(), me, from, to);
    for (let i = 0; i < read.notMine; i++) skip("not on your own calendar");
    for (const event of read.events) {
      events++;
      const result = interactionFromEvent(event, me);
      if ("skipped" in result)
        skip(result.skipped.replace(/^\d+ attendees$/, "too many attendees"));
      else found.push(result);
    }
  }

  if (await store.liveConnection(scope, account))
    throw new Error(
      `Ambit already syncs ${account} itself, so this export would count its mail twice. Nothing was imported.`,
    );
  const connection = await store.connect(scope, TAKEOUT, account, {
    from: "a Google Takeout export",
  });
  // Mail you sent and meetings first, across every batch, so the people they add are known when
  // the mail they received is matched.
  found.sort((a, b) => Number(b.mayCreatePeople) - Number(a.mayCreatePeople));
  const report = { added: 0, newPeople: 0, unknownSkipped: 0 };
  for (let i = 0; i < found.length; i += 1000) {
    const part = await store.recordInteractions(
      scope,
      connection.sourceId,
      found.slice(i, i + 1000),
    );
    report.added += part.added;
    report.newPeople += part.newPeople;
    report.unknownSkipped += part.unknownSkipped;
  }
  await store.updateConnection(scope, connection.id, { lastSyncedAt: now });
  return {
    account,
    mailFiles: files.mbox.length,
    calendarFiles: files.ics.length,
    messages,
    events,
    ...report,
    skipped,
  };
}
