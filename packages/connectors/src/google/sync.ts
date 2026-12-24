/**
 * One sync of a Google account: Gmail headers, then Calendar events, into interactions. It picks up
 * where the last one stopped, saving its place after every page, so a first sync of a big mailbox can
 * be stopped and resumed. How it decides what counts is in core's mail.ts; what it reads is in
 * docs/sync.md.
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

const DAY = 86_400_000;

/** The headers asked for. With the metadata scope Google returns these and labels, and nothing else. */
export const METADATA_HEADERS = [
  "From",
  "To",
  "Cc",
  "Subject",
  "List-Id",
  "List-Unsubscribe",
  "Precedence",
  "Auto-Submitted",
];

export type GoogleSyncState = {
  gmail?: {
    /** Where the next incremental sync starts. Null until the first full sync finishes. */
    historyId: string | null;
    /**
     * A first full sync under way. It reads your sent mail first, then everything, so a reply is
     * matched to someone your own mail already added. It keeps the next page, how far back it goes,
     * and where history picks up after.
     */
    full: {
      phase: "sent" | "all";
      pageToken: string | null;
      cutoff: number;
      startHistoryId: string;
    } | null;
  };
  calendar?: { since: number };
};

export type SyncOptions = {
  /** How far back a first sync reads. */
  lookbackDays?: number;
  /** How far ahead the calendar is read, for upcoming meetings. */
  aheadDays?: number;
  /** Stop after this many messages in one run; the next run carries on. */
  maxMessages?: number;
  /** Parallel message fetches. */
  concurrency?: number;
  now?: () => number;
  onProgress?: (line: string) => void;
};

export type SyncReport = {
  mail: InteractionReport & { messages: number; skipped: number };
  meetings: InteractionReport & { events: number; skipped: number };
  /** False when a first full sync stopped at maxMessages and has more to read. */
  complete: boolean;
};

type GmailHeader = { name: string; value: string };
type GmailMessage = {
  id: string;
  internalDate?: string;
  labelIds?: string[];
  payload?: { headers?: GmailHeader[] };
};

/** A Gmail metadata response as core reads mail. Repeated address headers are joined. */
export function mailFromGmail(message: GmailMessage): MailHeaders {
  const headers: Record<string, string> = {};
  for (const { name, value } of message.payload?.headers ?? []) {
    const key = name.toLowerCase();
    headers[key] =
      headers[key] !== undefined && ["to", "cc"].includes(key)
        ? `${headers[key]}, ${value}`
        : value;
  }
  return {
    id: message.id,
    at: Number(message.internalDate ?? 0),
    headers,
    ...(message.labelIds ? { labels: message.labelIds } : {}),
  };
}

type GoogleEvent = {
  id: string;
  status?: string;
  summary?: string;
  start?: { dateTime?: string; date?: string };
  attendees?: {
    email?: string;
    displayName?: string;
    self?: boolean;
    resource?: boolean;
    organizer?: boolean;
    responseStatus?: string;
  }[];
};

/** A Calendar API event as core reads meetings. */
export function eventFromGoogle(event: GoogleEvent): CalendarEvent {
  return {
    id: event.id,
    status: event.status ?? null,
    start: event.start?.dateTime ? Date.parse(event.start.dateTime) : null,
    title: event.summary ?? null,
    attendees: (event.attendees ?? []).flatMap((a) =>
      a.email
        ? [
            {
              email: a.email,
              name: a.displayName ?? null,
              self: a.self === true,
              resource: a.resource === true,
              organizer: a.organizer === true,
              response: a.responseStatus ?? null,
            },
          ]
        : [],
    ),
  };
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i] as T);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

function addReports(into: InteractionReport, from: InteractionReport) {
  into.added += from.added;
  into.newPeople += from.newPeople;
  into.unknownSkipped += from.unknownSkipped;
}

export async function syncGoogle(
  api: Api,
  store: AmbitStore,
  scope: Scope,
  connection: Connection,
  endpoints: { gmail: string; calendar: string },
  options: SyncOptions = {},
): Promise<SyncReport> {
  const now = (options.now ?? Date.now)();
  const say = options.onProgress ?? (() => undefined);
  const concurrency = options.concurrency ?? 8;
  const lookback = (options.lookbackDays ?? 365) * DAY;
  let budget = options.maxMessages ?? Number.POSITIVE_INFINITY;
  const state: GoogleSyncState = structuredClone(
    connection.state as GoogleSyncState,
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

  const profile = await api.get<{ emailAddress: string; historyId: string }>(
    `${endpoints.gmail}/users/me/profile`,
  );
  const me = new Set([connection.account, profile.emailAddress.toLowerCase()]);

  const record = async (messages: GmailMessage[]) => {
    const found: FoundInteraction[] = [];
    for (const message of messages) {
      const result = interactionFromMail(mailFromGmail(message), me);
      if ("skipped" in result) report.mail.skipped++;
      else found.push(result);
    }
    report.mail.messages += messages.length;
    addReports(
      report.mail,
      await store.recordInteractions(scope, connection.sourceId, found),
    );
  };
  const fetchAll = (ids: string[]) =>
    mapLimit(ids, concurrency, async (id) => {
      try {
        return await api.get<GmailMessage>(
          `${endpoints.gmail}/users/me/messages/${encodeURIComponent(id)}`,
          {
            format: "metadata",
            metadataHeaders: METADATA_HEADERS,
          },
        );
      } catch (e) {
        // Deleted between the list and the fetch.
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    }).then((all) => all.filter((m): m is GmailMessage => m !== null));

  // Calendar first, since meetings add people: from where the last sync stopped (a day of overlap)
  // through the next three months. Future meetings are read fresh each time: they move and get cancelled.
  const since = state.calendar
    ? Math.min(state.calendar.since, now) - DAY
    : now - lookback;
  const until = now + (options.aheadDays ?? 92) * DAY;
  await store.forgetInteractionsAfter(
    scope,
    connection.sourceId,
    "meeting",
    now,
  );
  let pageToken: string | undefined;
  do {
    const page = await api.get<{
      items?: GoogleEvent[];
      nextPageToken?: string;
    }>(`${endpoints.calendar}/calendars/primary/events`, {
      singleEvents: "true",
      orderBy: "startTime",
      timeMin: new Date(since).toISOString(),
      timeMax: new Date(until).toISOString(),
      maxResults: "250",
      pageToken,
    });
    const found: FoundInteraction[] = [];
    for (const event of page.items ?? []) {
      report.meetings.events++;
      const result = interactionFromEvent(eventFromGoogle(event), me);
      if ("skipped" in result) report.meetings.skipped++;
      else found.push(result);
    }
    addReports(
      report.meetings,
      await store.recordInteractions(scope, connection.sourceId, found),
    );
    pageToken = page.nextPageToken;
  } while (pageToken);
  state.calendar = { since: now };
  await save();
  say(`Calendar: read ${report.meetings.events} events`);

  // Mail: carry on from history, or read the past year page by page.
  let gmail = state.gmail ?? { historyId: null, full: null };
  if (gmail.historyId) {
    try {
      let pageToken: string | undefined;
      let latest = gmail.historyId;
      do {
        const page = await api.get<{
          history?: { messagesAdded?: { message: { id: string } }[] }[];
          historyId: string;
          nextPageToken?: string;
        }>(`${endpoints.gmail}/users/me/history`, {
          startHistoryId: gmail.historyId,
          historyTypes: "messageAdded",
          pageToken,
        });
        const ids = [
          ...new Set(
            (page.history ?? []).flatMap((h) =>
              (h.messagesAdded ?? []).map((m) => m.message.id),
            ),
          ),
        ];
        await record(await fetchAll(ids));
        latest = page.historyId;
        pageToken = page.nextPageToken;
      } while (pageToken);
      gmail = { historyId: latest, full: null };
      state.gmail = gmail;
      await save();
    } catch (e) {
      // Google keeps history for about a week; older than that it answers 404 and a full sync starts over.
      if (!(e instanceof ApiError && e.status === 404)) throw e;
      say("Mail history expired; reading the past year again");
      gmail = { historyId: null, full: null };
    }
  }
  if (!gmail.historyId) {
    let full = gmail.full ?? {
      phase: "sent" as "sent" | "all",
      pageToken: null as string | null,
      cutoff: now - lookback,
      startHistoryId: profile.historyId,
    };
    // An export of this mailbox already holds the year, under the same message ids. Take it over and
    // read only what is newer: Gmail lets one person read about 300 messages a minute.
    const coveredTo = await store.adoptExport(scope, connection, full.cutoff);
    if (coveredTo !== null) {
      full = {
        ...full,
        phase: "sent",
        pageToken: null,
        cutoff: Math.max(full.cutoff, coveredTo - DAY),
      };
      say("Mail: took over your export; reading what is newer");
    }
    gmail = { historyId: null, full };
    state.gmail = gmail;
    for (;;) {
      if (budget <= 0) {
        report.complete = false;
        break;
      }
      const page = await api.get<{
        messages?: { id: string }[];
        nextPageToken?: string;
      }>(`${endpoints.gmail}/users/me/messages`, {
        maxResults: String(Math.min(100, budget)),
        pageToken: full.pageToken ?? undefined,
        labelIds: full.phase === "sent" ? "SENT" : undefined,
      });
      const ids = (page.messages ?? []).map((m) => m.id);
      // Mail already recorded, by the sent pass or an export, is not fetched again.
      const known = await store.recordedExternalIds(
        scope,
        connection.sourceId,
        ids,
      );
      const messages = await fetchAll(ids.filter((id) => !known.has(id)));
      const inWindow = messages.filter(
        (m) => Number(m.internalDate ?? 0) >= full.cutoff,
      );
      await record(inWindow);
      budget -= messages.length;
      // The list runs newest first: a page with nothing inside the window is the end of it.
      const times = [
        ...known.values(),
        ...messages.map((m) => Number(m.internalDate ?? 0)),
      ];
      const oldest = times.length > 0 ? Math.min(...times) : null;
      say(
        `Mail: read ${report.mail.messages} messages${oldest === null ? "" : `, back to ${new Date(oldest).toLocaleDateString("en-US", { dateStyle: "medium" })}`}`,
      );
      const finished =
        !page.nextPageToken ||
        (times.length > 0 && times.every((at) => at < full.cutoff));
      if (finished && full.phase === "sent") {
        full.phase = "all";
        full.pageToken = null;
        await save();
        continue;
      }
      if (finished) {
        state.gmail = { historyId: full.startHistoryId, full: null };
        await save();
        break;
      }
      full.pageToken = page.nextPageToken ?? null;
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
