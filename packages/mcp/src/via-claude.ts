/**
 * Mail and calendar through the AI client's own connectors (Claude's Gmail, Google Calendar and
 * Microsoft 365): the client reads, and hands Ambit only who, when and with what subject. Ambit
 * registers no app and holds no token. Each message and meeting goes through the same rules as
 * Ambit's own sync (core's mail.ts), so what counts and who is added is the same either way.
 */
import {
  type CalendarEvent,
  type FoundInteraction,
  interactionFromEvent,
  interactionFromMail,
  type MailHeaders,
} from "@ambit/core";
import type { Connection } from "@ambit/store";
import { z } from "zod";
import type { Tool, ToolContext, ToolResult } from "./tools";

const DAY = 86_400_000;
/**
 * How far back a catch-up through the client goes. The client writes every header into its tool
 * calls, so a year of mail costs hundreds of calls and the user's usage; three months is what that
 * way does well, and Ambit's own sync reads a year.
 */
const REACH = 90 * DAY;
export const VIA_CLAUDE = "claude";

const ADDS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const messageInput = z.strictObject({
  id: z
    .string()
    .describe("The message's id in the mailbox, so it is never counted twice."),
  date: z
    .string()
    .describe(
      "When it was sent or received, as the connector gives it (ISO 8601 or an email Date).",
    ),
  from: z.string().describe('The sender, as "Name <address>" or an address.'),
  to: z
    .string()
    .optional()
    .describe("Recipients, comma-separated, as in the To header."),
  cc: z.string().optional().describe("Copied recipients, comma-separated."),
  subject: z.string().optional(),
  labels: z
    .array(z.string())
    .optional()
    .describe(
      "Mailbox labels or folders, such as SENT, INBOX or CATEGORY_PROMOTIONS.",
    ),
  list: z
    .boolean()
    .optional()
    .describe(
      "True when the message came from a mailing list or newsletter (has List-Id or List-Unsubscribe).",
    ),
  automated: z
    .boolean()
    .optional()
    .describe(
      "True for automatic or bulk mail (Auto-Submitted, Precedence: bulk).",
    ),
});

const attendeeInput = z.strictObject({
  email: z.string(),
  name: z.string().optional(),
  response: z
    .string()
    .optional()
    .describe("accepted, declined, tentative or needsAction."),
  resource: z.boolean().optional().describe("True for a room or equipment."),
  organizer: z.boolean().optional(),
});

const eventInput = z.strictObject({
  id: z
    .string()
    .describe(
      "The event's id in the calendar (for a repeating event, this occurrence's).",
    ),
  start: z
    .string()
    .optional()
    .describe(
      "Start time, ISO 8601 with its offset. Leave out for an all-day event.",
    ),
  all_day: z.boolean().optional(),
  title: z.string().optional(),
  status: z.string().optional().describe("confirmed or cancelled."),
  my_response: z
    .string()
    .optional()
    .describe(
      "The user's own answer: accepted, declined, tentative or needsAction.",
    ),
  attendees: z
    .array(attendeeInput)
    .describe(
      "Everyone invited, the organizer included, as the calendar lists them.",
    ),
});

type MessageIn = z.infer<typeof messageInput>;
type EventIn = z.infer<typeof eventInput>;

/** A message as the connector reported it, as core reads mail. */
export function mailFromReport(m: MessageIn): MailHeaders {
  const headers: Record<string, string> = { from: m.from };
  if (m.to) headers.to = m.to;
  if (m.cc) headers.cc = m.cc;
  if (m.subject) headers.subject = m.subject;
  if (m.list) headers["list-unsubscribe"] = "<reported by the client>";
  if (m.automated) headers.precedence = "bulk";
  return {
    id: m.id,
    at: Date.parse(m.date),
    headers,
    ...(m.labels ? { labels: m.labels.map((l) => l.toUpperCase()) } : {}),
  };
}

/** An event as the connector reported it, as core reads meetings. The user is always there. */
export function eventFromReport(
  e: EventIn,
  me: ReadonlySet<string>,
): CalendarEvent {
  const attendees = e.attendees.map((a) => {
    const email = a.email.trim().toLowerCase();
    const self = me.has(email);
    return {
      email,
      name: a.name ?? null,
      self,
      resource: a.resource === true,
      organizer: a.organizer === true,
      response: self && e.my_response ? e.my_response : (a.response ?? null),
    };
  });
  if (!attendees.some((a) => a.self)) {
    attendees.push({
      email: [...me][0] ?? "",
      name: null,
      self: true,
      resource: false,
      organizer: false,
      response: e.my_response ?? null,
    });
  }
  const start = e.all_day || !e.start ? null : Date.parse(e.start);
  return {
    id: e.id,
    status: e.status ?? "confirmed",
    start: start === null || Number.isNaN(start) ? null : start,
    title: e.title ?? null,
    attendees,
  };
}

async function connectionFor(
  ctx: ToolContext,
  account: string,
): Promise<Connection> {
  const key = account.trim().toLowerCase();
  if (await ctx.store.liveConnection(ctx.scope, key))
    throw new Error(
      `Ambit already syncs ${key} itself: there is nothing to record for it.`,
    );
  const existing = (await ctx.store.connections(ctx.scope)).find(
    (c) => c.provider === VIA_CLAUDE && c.account === key,
  );
  return (
    existing ??
    ctx.store.connect(ctx.scope, VIA_CLAUDE, key, {
      via: "the AI client's connectors",
    })
  );
}

/** What to read next, so three months are covered and the latest stays current. */
export function nextReads(
  coverage: Awaited<ReturnType<ToolContext["store"]["interactionCoverage"]>>,
  now: number,
): string[] {
  const steps: string[] = [];
  const mail = coverage.email;
  if (mail.count === 0) {
    steps.push(
      `Mail: start with sent mail from ${day(now - 30 * DAY)} to today, then received mail for the same days.`,
    );
  } else {
    if ((mail.latest ?? 0) < now - DAY) {
      steps.push(
        `Mail: catch up from ${day(mail.latest ?? now)} to today, sent and received.`,
      );
    }
    if ((mail.earliest ?? now) > now - REACH + 7 * DAY) {
      const until = mail.earliest ?? now;
      steps.push(
        `Mail: go further back, ${day(Math.max(until - 30 * DAY, now - REACH))} to ${day(until)}, sent first. Three months back is ${day(now - REACH)}; older mail is for Ambit's own sync.`,
      );
    }
  }
  const meetings = coverage.meeting;
  steps.push(
    meetings.count === 0
      ? `Calendar: read ${day(now - REACH)} to ${day(now + 14 * DAY)} and pass it with that calendar_window.`
      : `Calendar: read ${day(now - 7 * DAY)} to ${day(now + 14 * DAY)} again with that calendar_window, so moved and cancelled meetings are right.`,
  );
  return steps;
}

export const VIA_CLAUDE_TOOLS: Tool[] = [
  {
    name: "record_mail_and_meetings",
    title: "Record mail and meetings read through a connector",
    description:
      "Give Ambit the mail and calendar events you read through the user's Gmail, Google Calendar or Microsoft 365 connector, so it learns who they are in touch with. Pass only who, when and the subject: never a message body. Ambit applies the same rules as its own sync: mail the user sent and meetings can add people; mail they received counts only for people already known; lists, bulk and automated mail are left out. Send up to 200 messages and 200 events a call; ids already recorded are skipped. When passing every event from a date range, give that range as calendar_window, so moved and cancelled meetings in it are corrected.",
    inputSchema: z.strictObject({
      account: z
        .string()
        .describe("The user's own address in this mailbox or calendar."),
      messages: z.array(messageInput).max(200).optional(),
      events: z.array(eventInput).max(200).optional(),
      calendar_window: z
        .strictObject({ from: z.string(), to: z.string() })
        .optional()
        .describe(
          "The date range the events cover in full (ISO dates). What was recorded before in it is replaced.",
        ),
    }),
    annotations: {
      title: "Record mail and meetings read through a connector",
      ...ADDS,
    },
    async call(args, ctx): Promise<ToolResult> {
      const account = String(args.account ?? "")
        .trim()
        .toLowerCase();
      if (!account.includes("@"))
        return {
          content: [
            { type: "text", text: '"account" must be the user\'s address.' },
          ],
          isError: true,
        };
      const me = new Set([account]);
      const messages = (args.messages as MessageIn[] | undefined) ?? [];
      const events = (args.events as EventIn[] | undefined) ?? [];
      const connection = await connectionFor(ctx, account);

      const found: FoundInteraction[] = [];
      const skipped = new Map<string, number>();
      const skip = (why: string) =>
        skipped.set(why, (skipped.get(why) ?? 0) + 1);
      for (const message of messages) {
        const mail = mailFromReport(message);
        if (Number.isNaN(mail.at)) {
          skip("date not readable");
          continue;
        }
        const result = interactionFromMail(mail, me);
        if ("skipped" in result)
          skip(
            result.skipped.startsWith("label ")
              ? "promotions, social or updates"
              : result.skipped.replace(
                  /^\d+ recipients$/,
                  "too many recipients",
                ),
          );
        else found.push(result);
      }
      for (const event of events) {
        const result = interactionFromEvent(eventFromReport(event, me), me);
        if ("skipped" in result)
          skip(result.skipped.replace(/^\d+ attendees$/, "too many attendees"));
        else found.push(result);
      }

      const window = args.calendar_window as
        | { from: string; to: string }
        | undefined;
      let replaced = 0;
      if (window) {
        const from = Date.parse(window.from);
        const to = Date.parse(window.to);
        if (Number.isNaN(from) || Number.isNaN(to) || to <= from) {
          return {
            content: [
              {
                type: "text",
                text: "calendar_window needs a from date before its to date.",
              },
            ],
            isError: true,
          };
        }
        replaced = await ctx.store.forgetInteractionsBetween(
          ctx.scope,
          connection.sourceId,
          "meeting",
          from,
          to,
        );
      }
      const report = await ctx.store.recordInteractions(
        ctx.scope,
        connection.sourceId,
        found,
      );
      await ctx.store.updateConnection(ctx.scope, connection.id, {
        lastSyncedAt: Date.now(),
        lastError: null,
      });
      const coverage = await ctx.store.interactionCoverage(
        ctx.scope,
        connection.sourceId,
      );

      const lines = [
        `Read ${messages.length} messages and ${events.length} events: ${report.added} new interactions, ${report.newPeople} people added.`,
      ];
      if (report.unknownSkipped > 0)
        lines.push(
          `${report.unknownSkipped} from people not in the network were left out, as received mail does not add people.`,
        );
      if (skipped.size > 0)
        lines.push(
          `Left out: ${[...skipped].map(([why, n]) => `${n} ${why}`).join(", ")}.`,
        );
      if (coverage.email.count > 0) {
        lines.push(
          `Mail recorded so far: ${coverage.email.count} messages, ${day(coverage.email.earliest ?? 0)} to ${day(coverage.email.latest ?? 0)}.`,
        );
      }
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          ...report,
          replaced,
          skipped: Object.fromEntries(skipped),
          coverage,
        },
      };
    },
  },
  {
    name: "mail_coverage",
    title: "What Ambit has read of the user's mail and calendar",
    description:
      "For each mailbox the user's mail and calendar were read from through a connector: how much is recorded, from when to when, and what to read next to cover three months and stay current. Call it before reading mail for Ambit.",
    inputSchema: z.strictObject({
      account: z
        .string()
        .optional()
        .describe("One mailbox; all of them when left out."),
    }),
    annotations: {
      title: "What Ambit has read of the user's mail and calendar",
      ...READ_ONLY,
    },
    async call(args, ctx): Promise<ToolResult> {
      const now = Date.now();
      const wanted =
        typeof args.account === "string"
          ? args.account.trim().toLowerCase()
          : null;
      const connections = (await ctx.store.connections(ctx.scope)).filter(
        (c) => c.provider === VIA_CLAUDE && (!wanted || c.account === wanted),
      );
      if (connections.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: `Nothing read through a connector yet${wanted ? ` for ${wanted}` : ""}. ${nextReads({ email: { count: 0, earliest: null, latest: null }, meeting: { count: 0, earliest: null, latest: null } }, now).join(" ")}`,
            },
          ],
          structuredContent: { mailboxes: [] },
        };
      }
      const mailboxes = [];
      const lines: string[] = [];
      for (const c of connections) {
        const coverage = await ctx.store.interactionCoverage(
          ctx.scope,
          c.sourceId,
        );
        const next = nextReads(coverage, now);
        mailboxes.push({ account: c.account, coverage, next });
        const span = (
          s: { count: number; earliest: number | null; latest: number | null },
          what: string,
        ) =>
          s.count === 0
            ? `no ${what}`
            : `${s.count} ${what}, ${day(s.earliest ?? 0)} to ${day(s.latest ?? 0)}`;
        lines.push(
          `${c.account}: ${span(coverage.email, "messages")}; ${span(coverage.meeting, "meetings")}.`,
          ...next.map((n) => `  Next: ${n}`),
        );
      }
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: { mailboxes },
      };
    },
  },
];

/** The instructions behind the "Catch up from my mail and calendar" prompt. */
export const CATCH_UP = `Bring Ambit up to date from my mail and calendar, using the Gmail, Google Calendar or Microsoft 365 connector you have.

1. Call mail_coverage to see what Ambit already has and what to read next.
2. Mail: search my sent mail first, then mail I received, one date range at a time, newest first, as mail_coverage suggests. Ask for headers only wherever the connector offers that (for Gmail, the metadata view), and never read or pass a message body. Search results can show only some of the messages in a thread: when a thread holds more messages than the search showed, read that thread's headers as well, so none is missed. For each message take its id, date, sender, recipients (To and Cc) with their names, the subject if the headers give it, and its labels: SENT and any category label such as CATEGORY_UPDATES; leave the other labels out. Take each address as the message gives it. Mark a message as a list if it is a newsletter or mailing list, and as automated if it is a notification, receipt or other machine-sent mail.
3. Pass what you found to record_mail_and_meetings, up to 200 messages a call, with my own address as account.
4. Calendar: list my events for the range mail_coverage suggests, with their attendees and my response, and pass them all with that range as calendar_window.
5. Keep going range by range until mail_coverage says three months are covered and nothing is left to catch up, or until I ask you to stop. Then tell me in a sentence or two what was added: how many messages and meetings, and how many people.`;
