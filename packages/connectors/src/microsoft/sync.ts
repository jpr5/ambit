/**
 * One sync of a Microsoft 365 or Outlook.com account through Microsoft Graph: the calendar, then a
 * year of sent mail, then a year of the inbox, into interactions by the same rules as Gmail (core's
 * mail.ts). After that, Graph's delta query for each folder brings only what is new.
 *
 * Mail.ReadBasic gives no raw headers, so lists and bulk mail are recognised by their sender
 * address alone (noreply@ and the like), not by List-Unsubscribe as with Gmail.
 */
import {
  type CalendarEvent,
  type FoundInteraction,
  interactionFromEvent,
  interactionFromMail,
  type MailHeaders,
  type Scope,
} from "@ambit/core";
import type { AmbitStore, Connection, InteractionReport } from "@ambit/store";
import { type Api, ApiError } from "../http";
import type { SyncOptions, SyncReport } from "../google/sync";

const DAY = 86_400_000;
const FOLDERS = ["sentitems", "inbox"] as const;
type Folder = (typeof FOLDERS)[number];

/** What Ambit asks Graph for: never body, bodyPreview or attachments, which Mail.ReadBasic withholds anyway. */
export const MESSAGE_FIELDS =
  "id,receivedDateTime,sentDateTime,from,toRecipients,ccRecipients,subject,isDraft";
export const EVENT_FIELDS =
  "id,subject,start,isAllDay,isCancelled,responseStatus,attendees,organizer";

export type MicrosoftSyncState = {
  mail?: {
    /** A first full read under way: which folder, the next page's link, how far back it goes. */
    full: {
      folder: Folder | "delta";
      next: string | null;
      cutoff: number;
      startedAt: number;
    } | null;
    /** Where each folder's delta query carries on. */
    delta: Partial<Record<Folder, string>>;
  };
  calendar?: { since: number };
};

type Recipient = { emailAddress?: { name?: string; address?: string } };
type GraphMessage = {
  id: string;
  receivedDateTime?: string;
  sentDateTime?: string;
  from?: Recipient;
  toRecipients?: Recipient[];
  ccRecipients?: Recipient[];
  subject?: string;
  isDraft?: boolean;
  "@removed"?: unknown;
};
type Page<T> = {
  value?: T[];
  "@odata.nextLink"?: string;
  "@odata.deltaLink"?: string;
};

function address(r: Recipient | undefined): string | null {
  const email = r?.emailAddress?.address;
  if (!email) return null;
  const name = r?.emailAddress?.name;
  return name && name.toLowerCase() !== email.toLowerCase()
    ? `"${name.replaceAll('"', "")}" <${email}>`
    : email;
}

/** A Graph message as core reads mail. Sent items carry the SENT label, as Gmail's do. */
export function mailFromGraph(
  message: GraphMessage,
  folder: Folder,
): MailHeaders {
  const list = (rs: Recipient[] | undefined) =>
    (rs ?? [])
      .map(address)
      .filter((a): a is string => a !== null)
      .join(", ");
  const headers: Record<string, string> = {};
  const from = address(message.from);
  if (from) headers.from = from;
  if (message.toRecipients?.length) headers.to = list(message.toRecipients);
  if (message.ccRecipients?.length) headers.cc = list(message.ccRecipients);
  if (message.subject) headers.subject = message.subject;
  const labels = [
    ...(folder === "sentitems" ? ["SENT"] : []),
    ...(message.isDraft ? ["DRAFT"] : []),
  ];
  const when =
    folder === "sentitems"
      ? (message.sentDateTime ?? message.receivedDateTime)
      : message.receivedDateTime;
  return { id: message.id, at: Date.parse(when ?? "") || 0, headers, labels };
}

type GraphEvent = {
  id: string;
  subject?: string;
  start?: { dateTime?: string; timeZone?: string };
  isAllDay?: boolean;
  isCancelled?: boolean;
  responseStatus?: { response?: string };
  organizer?: Recipient;
  attendees?: (Recipient & { type?: string; status?: { response?: string } })[];
};

/** Graph's times come back in UTC (asked for with Prefer) without a zone marker; read them as UTC. */
function utc(dateTime: string | undefined): number | null {
  if (!dateTime) return null;
  const parsed = Date.parse(
    /[zZ]|[+-]\d\d:\d\d$/.test(dateTime) ? dateTime : `${dateTime}Z`,
  );
  return Number.isNaN(parsed) ? null : parsed;
}

const RESPONSES: Record<string, string> = {
  accepted: "accepted",
  organizer: "accepted",
  tentativelyAccepted: "tentative",
  declined: "declined",
  notResponded: "needsAction",
  none: "needsAction",
};

/** A Graph event as core reads meetings. The organizer counts as coming; rooms are resources. */
export function eventFromGraph(
  event: GraphEvent,
  me: ReadonlySet<string>,
): CalendarEvent {
  const people = new Map<string, CalendarEvent["attendees"][number]>();
  const add = (
    r: Recipient | undefined,
    response: string | undefined,
    resource: boolean,
    organizer: boolean,
  ) => {
    const email = r?.emailAddress?.address?.toLowerCase();
    if (!email || people.has(email)) return;
    const self = me.has(email);
    people.set(email, {
      email,
      name: r?.emailAddress?.name ?? null,
      self,
      resource,
      organizer,
      response:
        self && event.responseStatus?.response
          ? (RESPONSES[event.responseStatus.response] ?? null)
          : (RESPONSES[response ?? ""] ?? null),
    });
  };
  add(event.organizer, "organizer", false, true);
  for (const a of event.attendees ?? [])
    add(a, a.status?.response, a.type === "resource", false);
  // You are always at your own calendar's events, even when Graph lists you nowhere.
  if (![...people.values()].some((p) => p.self)) {
    people.set("(you)", {
      email: [...me][0] ?? "",
      self: true,
      response: RESPONSES[event.responseStatus?.response ?? ""] ?? null,
    });
  }
  return {
    id: event.id,
    status: event.isCancelled ? "cancelled" : "confirmed",
    start: event.isAllDay ? null : utc(event.start?.dateTime),
    title: event.subject ?? null,
    attendees: [...people.values()],
  };
}

function addReports(into: InteractionReport, from: InteractionReport) {
  into.added += from.added;
  into.newPeople += from.newPeople;
  into.unknownSkipped += from.unknownSkipped;
}

/** Graph says a delta link is too old or broken this way; the folder is read again in full. */
function deltaExpired(e: unknown): boolean {
  return (
    e instanceof ApiError &&
    (e.status === 410 ||
      (e.reason ?? "").toLowerCase().includes("syncstate") ||
      e.reason === "resyncRequired")
  );
}

export async function syncMicrosoft(
  api: Api,
  store: AmbitStore,
  scope: Scope,
  connection: Connection,
  graph: string,
  options: SyncOptions = {},
): Promise<SyncReport> {
  const now = (options.now ?? Date.now)();
  const say = options.onProgress ?? (() => undefined);
  const lookback = (options.lookbackDays ?? 365) * DAY;
  let budget = options.maxMessages ?? Number.POSITIVE_INFINITY;
  const state: MicrosoftSyncState = structuredClone(
    connection.state as MicrosoftSyncState,
  );
  const report: SyncReport = {
    mail: {
      messages: 0,
      skipped: 0,
      added: 0,
      newPeople: 0,
      unknownSkipped: 0,
    },
    meetings: {
      events: 0,
      skipped: 0,
      added: 0,
      newPeople: 0,
      unknownSkipped: 0,
    },
    complete: true,
  };
  const save = () =>
    store.updateConnection(scope, connection.id, {
      state: state as Record<string, unknown>,
    });
  const utcHeaders = { prefer: 'outlook.timezone="UTC"' };

  const profile = await api.get<{
    mail?: string | null;
    userPrincipalName?: string;
  }>(`${graph}/me`, {
    $select: "mail,userPrincipalName",
  });
  const me = new Set(
    [connection.account, profile.mail, profile.userPrincipalName]
      .filter((a): a is string => !!a)
      .map((a) => a.toLowerCase()),
  );

  // Calendar first, since meetings add people; upcoming meetings are read fresh each time.
  const since = state.calendar
    ? Math.min(state.calendar.since, now) - DAY
    : now - lookback;
  await store.forgetInteractionsAfter(
    scope,
    connection.sourceId,
    "meeting",
    now,
  );
  let link: string | undefined = `${graph}/me/calendarView`;
  let params: Record<string, string> | undefined = {
    startDateTime: new Date(since).toISOString(),
    endDateTime: new Date(now + (options.aheadDays ?? 14) * DAY).toISOString(),
    $select: EVENT_FIELDS,
    $top: "100",
  };
  while (link) {
    const page: Page<GraphEvent> = await api.get<Page<GraphEvent>>(
      link,
      params,
      utcHeaders,
    );
    const found: FoundInteraction[] = [];
    for (const event of page.value ?? []) {
      report.meetings.events++;
      const result = interactionFromEvent(eventFromGraph(event, me), me);
      if ("skipped" in result) report.meetings.skipped++;
      else found.push(result);
    }
    addReports(
      report.meetings,
      await store.recordInteractions(scope, connection.sourceId, found),
    );
    link = page["@odata.nextLink"];
    params = undefined;
  }
  state.calendar = { since: now };
  await save();
  say(`Calendar: read ${report.meetings.events} events`);

  const record = async (
    messages: GraphMessage[],
    folder: Folder,
    cutoff: number,
  ) => {
    const found: FoundInteraction[] = [];
    let counted = 0;
    for (const message of messages) {
      if (message["@removed"]) continue;
      const mail = mailFromGraph(message, folder);
      if (mail.at < cutoff) continue;
      counted++;
      const result = interactionFromMail(mail, me);
      if ("skipped" in result) report.mail.skipped++;
      else found.push(result);
    }
    report.mail.messages += counted;
    addReports(
      report.mail,
      await store.recordInteractions(scope, connection.sourceId, found),
    );
    return counted;
  };

  // Mail: carry on through each folder's delta, or read the past year.
  let mail = state.mail ?? { full: null, delta: {} };
  const haveDelta = FOLDERS.every((f) => mail.delta[f]);
  if (!mail.full && haveDelta) {
    try {
      for (const folder of FOLDERS) {
        let next: string | undefined = mail.delta[folder];
        while (next) {
          const page: Page<GraphMessage> =
            await api.get<Page<GraphMessage>>(next);
          await record(page.value ?? [], folder, 0);
          if (page["@odata.deltaLink"])
            mail.delta[folder] = page["@odata.deltaLink"];
          next = page["@odata.nextLink"];
        }
      }
      state.mail = mail;
      await save();
    } catch (e) {
      if (!deltaExpired(e)) throw e;
      say("Mail changes expired; reading the past year again");
      mail = { full: null, delta: {} };
    }
  }
  if (mail.full || !FOLDERS.every((f) => mail.delta[f])) {
    const full = mail.full ?? {
      folder: "sentitems" as Folder | "delta",
      next: null,
      cutoff: now - lookback,
      startedAt: now,
    };
    mail = { full, delta: mail.delta };
    state.mail = mail;
    // Sent mail, then the inbox, newest first, a page at a time.
    while (full.folder !== "delta") {
      if (budget <= 0) {
        report.complete = false;
        break;
      }
      const folder: Folder = full.folder;
      const page: Page<GraphMessage> = await api.get<Page<GraphMessage>>(
        full.next ?? `${graph}/me/mailFolders/${folder}/messages`,
        full.next
          ? undefined
          : {
              $filter: `receivedDateTime ge ${new Date(full.cutoff).toISOString()}`,
              $orderby: "receivedDateTime desc",
              $select: MESSAGE_FIELDS,
              $top: String(Math.min(100, budget)),
            },
      );
      const messages = page.value ?? [];
      await record(messages, folder, full.cutoff);
      budget -= messages.length;
      say(`Mail: read ${report.mail.messages} messages`);
      full.next = page["@odata.nextLink"] ?? null;
      if (!full.next) full.folder = folder === "sentitems" ? "inbox" : "delta";
      await save();
    }
    // Then start each folder's delta from when this read began, so nothing in between is missed.
    if (full.folder === "delta" && report.complete) {
      for (const folder of FOLDERS) {
        let next: string | undefined =
          `${graph}/me/mailFolders/${folder}/messages/delta`;
        let deltaParams: Record<string, string> | undefined = {
          $filter: `receivedDateTime ge ${new Date(full.startedAt).toISOString()}`,
          $select: MESSAGE_FIELDS,
        };
        while (next) {
          const page: Page<GraphMessage> = await api.get<Page<GraphMessage>>(
            next,
            deltaParams,
          );
          await record(page.value ?? [], folder, 0);
          if (page["@odata.deltaLink"])
            mail.delta[folder] = page["@odata.deltaLink"];
          next = page["@odata.nextLink"];
          deltaParams = undefined;
        }
      }
      mail.full = null;
      state.mail = mail;
      await save();
    }
  }

  await store.updateConnection(scope, connection.id, {
    state: state as Record<string, unknown>,
    lastSyncedAt: now,
    lastError: null,
    status: "connected",
  });
  if (report.complete) await store.retireCopies(scope, connection);
  return report;
}
