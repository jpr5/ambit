/**
 * The tools an AI client can call. Reads are marked `readOnlyHint`; the few that change things say
 * so, and everything they write is held as captured, for the person to confirm or remove.
 *
 * Each returns plain text for the model to read and the same answer as structured content.
 */
import { DRAWN_REVIEW, SHOW_REVIEW } from "./inline";
import {
  FACT_KINDS,
  type FactKind,
  type MatchReason,
  type Scope,
  shownName,
  workDomain,
} from "@ambit/core";
import type {
  AmbitStore,
  BriefAttendee,
  Closeness,
  MeetingBrief,
  PersonSummary,
  PersonView,
  RecentContact,
  Relationship,
  UpcomingMeeting,
} from "@ambit/store";
import { z } from "zod";
import { mutualLine, NETWORK_TOOLS } from "./network";
import {
  type ToolContext,
  type ToolResult,
  type Tool,
  READ_ONLY,
  ADDS,
  REMOVES,
  day,
  ToolInputError,
  text,
  limit,
  nameText,
  firstEmail,
  domainFromEmail,
  withGuess,
  summaryLine,
  list,
  onePerson,
  PERSON_INPUT,
  plain,
  mailRef,
  readTheMail,
} from "./shared";
import { VIA_CLAUDE_TOOLS } from "./via-claude";

export function describeReason(
  reason: MatchReason | { by: "by_hand" },
): string {
  switch (reason.by) {
    case "email":
      return `same email (${reason.value})`;
    case "linkedin":
      return `same LinkedIn profile (${reason.value})`;
    case "name_and_company":
      return reason.fromAddress
        ? `the name ${reason.fromAddress} spells, at the same company (${reason.company})`
        : `same name at the same company (${reason.company})`;
    case "name_and_phone":
      return `same name and phone (${reason.phone})`;
    case "by_hand":
      return "merged by hand";
  }
}

/** A person's page as text: who they are, how you know them, and where each thing came from. */
/** When a fact was so and the page it came from, for one found on the web. */
function origin(fact: PersonView["facts"][number]): string {
  const parts = [
    ...(fact.asOf ? [fact.asOf] : []),
    ...(fact.source.kind === "research" && fact.source.ref
      ? [fact.source.ref]
      : []),
  ];
  return parts.length > 0 ? ` [${parts.join(", ")}]` : "";
}

export function personText(p: PersonView): string {
  const lines = [`${nameText(p.name, firstEmail(p))} [id ${p.id}]`];
  for (const role of p.roles)
    lines.push(`Role: ${role.title ? `${role.title} at ` : ""}${role.company}`);
  const domain = p.roles.length === 0 ? domainFromEmail(p) : null;
  if (domain) lines.push(`Works at, by their email address: ${domain}`);
  if (p.colleague)
    lines.push("Colleague: has an address at the user's own work domain.");
  const byKind = (kind: string) =>
    p.identifiers.filter((i) => i.kind === kind).map((i) => i.raw);
  const emails = byKind("email");
  if (emails.length > 0) lines.push(`Email: ${emails.join(", ")}`);
  const phones = byKind("phone");
  if (phones.length > 0) lines.push(`Phone: ${phones.join(", ")}`);
  const linkedin = byKind("linkedin");
  if (linkedin.length > 0) lines.push(`LinkedIn: ${linkedin.join(", ")}`);
  for (const fact of p.facts) {
    const pending =
      fact.status === "confirmed" ? "" : ` (${fact.status}, not yet confirmed)`;
    const label = `${fact.kind[0]?.toUpperCase()}${fact.kind.slice(1).replace("_", " ")}`;
    lines.push(
      `${label}: ${fact.value.replaceAll("\n", "\n  ")}${origin(fact)}${pending}`,
    );
  }
  for (const link of p.knows)
    lines.push(
      `Knows: ${summaryLine(link.person)}: ${link.how}${link.source.kind === "research" && link.source.ref ? ` [${link.source.ref}]` : ""}`,
    );
  const knownSince = p.appearances.find((a) => a.knownSince)?.knownSince;
  if (knownSince) lines.push(`Connected on LinkedIn: ${knownSince}`);
  if (p.appearances.length > 0) {
    lines.push(
      `Sources: ${p.appearances.map((a) => `${a.source} (${a.ref})`).join("; ")}`,
    );
  }
  for (const page of p.pages)
    lines.push(`Page: ${page.url} (${page.kind.replace("_", " ")})`);
  if (p.tags.length > 0) lines.push(`Tags: ${p.tags.join(", ")}`);
  lines.push(...relationshipLines(p.relationship));
  for (const same of p.possiblySame)
    lines.push(
      `Possibly the same person as: ${summaryLine(same.person)} (${same.why}). If so, merge them in Ambit: ambit merge ${p.id} ${same.person.id}; if not: ambit not-same ${p.id} ${same.person.id}`,
    );
  for (const merge of p.merges)
    lines.push(
      `Merged another record into this one: ${describeReason(merge.reason)}`,
    );
  return lines.join("\n");
}

/** A meeting's time as the person's own computer shows it: the MCP server runs there. */
export function when(at: number): string {
  return new Date(at).toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function meetingLine(m: UpcomingMeeting): string {
  const names = m.people
    .map((p) => nameText(p.name, p.email, p.email ?? "(no name)"))
    .join(", ");
  return `${when(m.at)}: ${m.subject ?? "(no title)"}, with ${names} [meeting ${m.id}]`;
}

/** One conversation or meeting: when, which way, its subject, and the message's id. */
function recentLine(r: RecentContact): string {
  const what =
    r.kind === "meeting"
      ? "met"
      : r.direction === "sent"
        ? "you wrote"
        : "they wrote";
  return `${day(r.at)}, ${what}: ${r.subject ?? "(no subject)"}${mailRef(r.mail)}`;
}

function attendeeText(a: BriefAttendee): string {
  const p = a.person;
  const role = p.roles[0];
  const domain = role ? null : domainFromEmail(p);
  const at = role
    ? `, ${role.title ? `${role.title} at ` : ""}${role.company}`
    : domain
      ? `, at ${domain} (by email address)`
      : "";
  const lines = [
    `${nameText(p.name, firstEmail(p))}${at}${p.colleague ? ", a colleague" : ""} [id ${p.id}]`,
  ];
  const r = p.relationship;
  if (r.score > 0 || r.pinned)
    lines.push(`  Relationship: ${r.score}/100. ${r.explanation}`);
  else lines.push("  No mail or meetings with them before this one.");
  for (const recent of a.recent.slice(0, 3))
    lines.push(`  ${recentLine(recent)}`);
  for (const fact of p.facts) {
    const pending = fact.status === "confirmed" ? "" : " (not yet confirmed)";
    lines.push(
      `  ${fact.kind.replace("_", " ")}: ${fact.value.replaceAll("\n", " ")}${origin(fact)}${pending}`,
    );
  }
  if (!p.colleague) {
    const looked = p.lastLookedUp;
    lines.push(
      looked === null
        ? "  Never looked up on the web."
        : `  Last looked up on the web ${day(looked)}.`,
    );
    for (const m of a.mutual) lines.push(`  Also known by: ${mutualLine(m)}`);
  }
  if (p.tags.length > 0) lines.push(`  Tags: ${p.tags.join(", ")}`);
  for (const same of p.possiblySame)
    lines.push(
      `  Possibly the same person as: ${summaryLine(same.person)} (${same.why})`,
    );
  return lines.join("\n");
}

export function briefText(b: MeetingBrief): string {
  return [
    `${b.subject ?? "(no title)"}, ${when(b.at)} [meeting ${b.id}]`,
    ...b.attendees.map(attendeeText),
    ...readTheMail(
      b.attendees.flatMap((a) => a.recent.slice(0, 3).map((r) => r.mail)),
    ).filter((line) => line !== ""),
  ].join("\n\n");
}

function relationshipLines(r: Relationship): string[] {
  const lines: string[] = [];
  if (r.score > 0 || r.pinned)
    lines.push(`Relationship: ${r.score}/100. ${r.explanation}`);
  if (r.closeness) lines.push(`Marked: ${r.closeness.replaceAll("_", " ")}`);
  if (r.nextMeeting)
    lines.push(
      `Next meeting: ${day(r.nextMeeting.at)}${r.nextMeeting.subject ? ` (${r.nextMeeting.subject})` : ""}`,
    );
  if (r.coolingExplanation) lines.push(`Gone quiet: ${r.coolingExplanation}`);
  return lines;
}

/** What remember_fact takes: every kind but a note, which add_note writes. */
const CAPTURE_KINDS = FACT_KINDS.filter((k) => k !== "note") as [
  FactKind,
  ...FactKind[],
];

function kindOf(value: unknown): FactKind {
  const kind = text(value, "kind", true) as FactKind;
  if (!FACT_KINDS.includes(kind))
    throw new ToolInputError(`"kind" must be one of ${FACT_KINDS.join(", ")}`);
  return kind;
}

async function capture(
  ctx: ToolContext,
  person: { id: string; name: string | null },
  kind: FactKind,
  value: string,
  quote: string | undefined,
): Promise<ToolResult> {
  const result = await ctx.store.addFact(ctx.scope, person.id, {
    kind,
    value,
    status: "captured",
    sourceKind: "conversation",
    quote: quote ?? null,
  });
  const who = person.name ?? "them";
  switch (result.status) {
    case "added":
      return plain(
        `Saved for ${who}: ${kind.replace("_", " ")} "${value}". It is held as captured until the user confirms it, with review_findings.`,
        { saved: true, factId: result.factId, personId: person.id },
      );
    case "exists":
      return plain(`Already known for ${who}; nothing changed.`, {
        saved: false,
        factId: result.factId,
        personId: person.id,
      });
    case "removed_before":
      return plain(
        `The user removed this about ${who} before, so it was not saved again. They can restore it themselves.`,
        {
          saved: false,
          removedBefore: true,
          factId: result.factId,
          personId: person.id,
        },
      );
    case "invalid":
      return {
        content: [
          {
            type: "text",
            text: `That is not a ${kind} Ambit can read: "${value}". For a date, use a form like 1985-03-03 or March 3.`,
          },
        ],
        isError: true,
      };
  }
}

export const TOOLS: Tool[] = [
  {
    name: "search_people",
    title: "Search people",
    description:
      "Search the user's network by name, email, phone, LinkedIn profile or company. Returns matching people with their headline and an id for get_person. An empty query lists people by name.",
    inputSchema: z.strictObject({
      query: z
        .string()
        .describe(
          "Any part of a name, email, phone, LinkedIn handle or company.",
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("At most this many. Default 20."),
    }),
    annotations: { title: "Search people", ...READ_ONLY },
    async call(args, { store, scope }) {
      const query = text(args.query, "query", false) ?? "";
      const people = await store.searchPeople(
        scope,
        query,
        limit(args.limit, 20),
      );
      return list(people, `Nobody in the network matches "${query}".`);
    },
  },
  {
    name: "get_person",
    title: "Get a person",
    description:
      "Everything the user's network holds about one person: roles, emails, phones, LinkedIn, facts such as birthdays and family, where each came from, how long they have been connected, and the latest mail and meetings with them, by subject and date. Each message has its id: read those in the user's mail, if you can, for what was said. Give person_id from search_people, or a name; if a name fits several people, they are listed instead.",
    inputSchema: z.strictObject({
      person_id: z.string().optional().describe("The id from search_people."),
      name: z.string().optional().describe("A name, when there is no id."),
    }),
    annotations: { title: "Get a person", ...READ_ONLY },
    async call(args, { store, scope }) {
      let id = text(args.person_id, "person_id", false);
      const name = text(args.name, "name", false);
      if (!id && !name) throw new ToolInputError('Give "person_id" or "name"');
      if (!id && name) {
        const found = await store.searchPeople(scope, name, 10);
        if (found.length === 0)
          return list(found, `Nobody in the network is called "${name}".`);
        if (found.length > 1) {
          const result = list(found, "");
          result.content.unshift({
            type: "text",
            text: `Several people match "${name}"; call again with a person_id:`,
          });
          return result;
        }
        id = found[0]?.id;
      }
      const person = id ? await store.getPerson(scope, id) : null;
      if (!person) {
        return {
          content: [{ type: "text", text: `No person with id ${id}.` }],
          isError: true,
        };
      }
      const recent = await store.recentContact(scope, person.id);
      return {
        content: [
          {
            type: "text",
            text: [
              personText(person),
              ...recent.map((r) => `Lately: ${recentLine(r)}`),
              ...readTheMail(recent.map((r) => r.mail)),
            ].join("\n"),
          },
        ],
        structuredContent: {
          person: withGuess(person, firstEmail(person)),
          recent,
        },
      };
    },
  },
  {
    name: "people_at_company",
    title: "People at a company",
    description:
      "People in the user's network who work or worked at a company, found by their roles and by work email addresses at the company's domain. Legal suffixes like Inc or Ltd do not matter.",
    inputSchema: z.strictObject({
      company: z
        .string()
        .describe("The company's name, or the name its email domain uses."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("At most this many. Default 50."),
    }),
    annotations: { title: "People at a company", ...READ_ONLY },
    async call(args, { store, scope }) {
      const company = text(args.company, "company", true);
      const people = await store.peopleAt(
        scope,
        company,
        limit(args.limit, 50),
      );
      return list(
        people,
        `Nobody in the network is known to work at ${company}.`,
      );
    },
  },
  {
    name: "network_summary",
    title: "Network summary",
    description:
      "How many people, companies, facts and imported sources the user's network holds.",
    inputSchema: z.strictObject({}),
    annotations: { title: "Network summary", ...READ_ONLY },
    async call(_args, { store, scope }) {
      const stats = await store.stats(scope);
      const n = (count: number, one: string, many: string) =>
        `${count} ${count === 1 ? one : many}`;
      return {
        content: [
          {
            type: "text",
            text: `${n(stats.people, "person", "people")}, ${n(stats.companies, "company", "companies")}, ${n(stats.workDomains, "organisation", "organisations")} by work email address, ${n(stats.facts, "fact", "facts")}, from ${n(stats.sources, "imported source", "imported sources")}.`,
          },
        ],
        structuredContent: stats,
      };
    },
  },
  {
    name: "strongest_relationships",
    title: "Strongest relationships",
    description:
      "The people the user is most in touch with, by mail and meetings: recent, frequent and two-way contact counts most. Each comes with a score from 0 to 100 and what it rests on. Empty until a mail or calendar account is connected.",
    inputSchema: z.strictObject({
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("At most this many. Default 20."),
      outside_my_company: z
        .boolean()
        .optional()
        .describe(
          "Leave out colleagues: people with an address at the user's own work domain. Set it for questions about the user's wider network.",
        ),
    }),
    annotations: { title: "Strongest relationships", ...READ_ONLY },
    async call(args, { store, scope }) {
      const people = await store.strongest(
        scope,
        limit(args.limit, 20),
        undefined,
        { outsideMyCompany: args.outside_my_company === true },
      );
      if (people.length === 0)
        return plain(
          "No relationship scores yet: connect a mail or calendar account and sync.",
          { people },
        );
      return plain(
        people
          .map((p) => `${p.score}/100 ${summaryLine(p)}\n  ${p.explanation}`)
          .join("\n"),
        { people },
      );
    },
  },
  {
    name: "reconnect_suggestions",
    title: "People to get back in touch with",
    description:
      "People the user was in regular touch with who have gone quiet for much longer than usual, strongest first, each with why. People the user marked distant or not to suggest are left out.",
    inputSchema: z.strictObject({
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe("At most this many. Default 10."),
      outside_my_company: z
        .boolean()
        .optional()
        .describe(
          "Leave out colleagues: people with an address at the user's own work domain. Set it for questions about the user's wider network.",
        ),
    }),
    annotations: { title: "People to get back in touch with", ...READ_ONLY },
    async call(args, { store, scope }) {
      const people = await store.reconnectSuggestions(
        scope,
        limit(args.limit, 10),
        undefined,
        { outsideMyCompany: args.outside_my_company === true },
      );
      if (people.length === 0)
        return plain("Nobody the user regularly talks to has gone quiet.", {
          people,
        });
      return plain(
        people.map((p) => `${summaryLine(p)}\n  ${p.why}`).join("\n"),
        { people },
      );
    },
  },
  {
    name: "possible_duplicates",
    title: "Entries that may be one person",
    description:
      "Pairs of entries in the user's network that may be the same person: the same name, a middle initial, or a nickname (Joe and Joseph), those at the same company first. Nothing is merged: the user merges a pair with `ambit merge`, or marks it as two people with `ambit not-same`.",
    inputSchema: z.strictObject({
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("At most this many pairs. Default 25."),
    }),
    annotations: { title: "Entries that may be one person", ...READ_ONLY },
    async call(args, { store, scope }) {
      const pairs = await store.possibleDuplicates(
        scope,
        limit(args.limit, 25),
      );
      if (pairs.length === 0)
        return plain("No entries look like the same person.", { pairs });
      return plain(
        pairs
          .map(
            (p) =>
              `${summaryLine(p.a)}\n${summaryLine(p.b)}\n  ${p.why}. Merge: ambit merge ${p.a.id} ${p.b.id}`,
          )
          .join("\n\n"),
        { pairs },
      );
    },
  },
  {
    name: "people_tagged",
    title: "People with a tag",
    description:
      "People the user tagged, such as investor or climbing. Without a tag, lists every tag and how many people carry it.",
    inputSchema: z.strictObject({
      tag: z.string().optional().describe("The tag. Case does not matter."),
    }),
    annotations: { title: "People with a tag", ...READ_ONLY },
    async call(args, { store, scope }) {
      const tag = text(args.tag, "tag", false);
      if (!tag) {
        const tags = await store.tags(scope);
        if (tags.length === 0) return plain("No tags yet.", { tags });
        return plain(tags.map((t) => `${t.name} (${t.people})`).join("\n"), {
          tags,
        });
      }
      return list(
        await store.peopleTagged(scope, tag),
        `Nobody is tagged "${tag}".`,
      );
    },
  },
  {
    name: "facts_to_review",
    title: "Captured facts to review",
    description:
      "What was captured from conversations and the web and is waiting for the user to confirm or remove, newest first, with who it is about and the words or page it came from. Only the user confirms: when they want to go through it, show it with review_findings.",
    inputSchema: z.strictObject({
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("At most this many. Default 50."),
    }),
    annotations: { title: "Captured facts to review", ...READ_ONLY },
    async call(args, { store, scope }) {
      const items = await store.factsToReview(scope, limit(args.limit, 50));
      if (items.length === 0)
        return plain("Nothing is waiting for review.", { items });
      return plain(
        items
          .map(
            (i) =>
              `${nameText(i.personName, i.personEmail)}: ${i.kind.replace("_", " ")} "${i.value}"${i.asOf ? `, as of ${i.asOf}` : ""} (${i.status} ${day(i.createdAt)})${i.quote ? `, from "${i.quote}"` : ""}${i.source.kind === "research" && i.source.ref ? `, from ${i.source.ref}` : ""} [fact ${i.factId}]`,
          )
          .join("\n"),
        { items },
      );
    },
  },
  {
    name: "open_in_browser",
    title: "Open Ambit in the browser",
    description:
      "Open Ambit's own page in the browser on the user's computer. Use it when they ask to see, open or go through something in Ambit: review is where they confirm or remove what was captured (review_findings shows the same inside the chat: prefer it); person is one person's page (give person_id); people is everyone, with search and export; meetings; merges, where a wrong merge is split. The page works until their AI client quits.",
    inputSchema: z.strictObject({
      page: z
        .enum(["review", "people", "person", "meetings", "merges"])
        .describe("Which page to open."),
      person_id: z
        .string()
        .optional()
        .describe("For person: the id from search_people."),
    }),
    annotations: { title: "Open Ambit in the browser", ...READ_ONLY },
    async call(args, { store, scope, openView }) {
      if (!openView)
        throw new ToolInputError("Ambit is not running on the user's computer");
      let path = args.page === "people" ? "/" : `/${String(args.page)}`;
      if (args.page === "person") {
        const id = text(args.person_id, "person_id", true);
        const person = await store.getPerson(scope, id);
        if (!person) throw new ToolInputError(`No person with id ${id}`);
        path = `/people/${encodeURIComponent(person.id)}`;
      }
      const { opened, url } = await openView(path);
      const waiting =
        args.page === "review" ? await store.peopleToReview(scope) : null;
      const count = waiting
        ? ` Waiting there: ${waiting.reduce((n, p) => n + p.items.length, 0)}, about ${waiting.length === 1 ? "1 person" : `${waiting.length} people`}.`
        : "";
      return plain(
        (opened
          ? "Opened in the browser on the user's computer."
          : `No browser opened. Give the user this link, which works only on their own computer: ${url}`) +
          count,
        { opened },
      );
    },
  },
  {
    name: "upcoming_meetings",
    title: "Upcoming meetings",
    description:
      "The user's meetings over the next days, soonest first, with who else is coming. Each has a meeting id for meeting_brief. Empty until a calendar is connected.",
    inputSchema: z.strictObject({
      days: z
        .number()
        .int()
        .min(1)
        .max(30)
        .optional()
        .describe("How many days ahead. Default 7."),
    }),
    annotations: { title: "Upcoming meetings", ...READ_ONLY },
    async call(args, { store, scope }) {
      const meetings = await store.upcomingMeetings(scope, {
        days: (args.days as number | undefined) ?? 7,
      });
      if (meetings.length === 0)
        return plain("No meetings with anyone else coming up.", { meetings });
      return plain(meetings.map(meetingLine).join("\n"), { meetings });
    },
  },
  {
    name: "meeting_brief",
    title: "Brief for a meeting",
    description:
      "What the user should know before a meeting: each person coming, their role, how strong the relationship is and why, what they last wrote or met about, what is saved about them, and who else in the network knows them. The next meeting unless a meeting_id from upcoming_meetings is given.",
    inputSchema: z.strictObject({
      meeting_id: z
        .string()
        .optional()
        .describe(
          "The meeting id from upcoming_meetings. Default: the next meeting.",
        ),
    }),
    annotations: { title: "Brief for a meeting", ...READ_ONLY },
    async call(args, { store, scope }) {
      const id = text(args.meeting_id, "meeting_id", false);
      const brief = await store.meetingBrief(scope, id);
      if (!brief) {
        return id
          ? {
              content: [
                {
                  type: "text",
                  text: `No upcoming meeting ${id} in the next 30 days.`,
                },
              ],
              isError: true,
            }
          : plain("No meetings with anyone else in the next 30 days.");
      }
      return plain(briefText(brief), { brief });
    },
  },
  {
    name: "remember_fact",
    title: "Remember something about a person",
    description:
      'Save something the user said about a person in their network: a birthday, anniversary, family member, preference, where they live or a change of role. Use it when the user states it themselves ("Sam\'s birthday is March 3"); never for guesses or for what someone else wrote. It is held as captured until the user confirms it. If the name fits several people, ask which one first.',
    inputSchema: z.strictObject({
      ...PERSON_INPUT,
      kind: z.enum(CAPTURE_KINDS).describe("What sort of fact."),
      value: z
        .string()
        .describe(
          'The fact, plainly: a date like 1985-03-03 or March 3 for dates, "Spouse: Jordan" for family, a short phrase otherwise.',
        ),
      quote: z
        .string()
        .optional()
        .describe("The user's own words it came from."),
    }),
    annotations: { title: "Remember something about a person", ...ADDS },
    async call(args, ctx) {
      const kind = kindOf(args.kind);
      const value = text(args.value, "value", true);
      const quote = text(args.quote, "quote", false);
      const person = await onePerson(args, ctx);
      if ("content" in person) return person;
      return capture(ctx, person, kind, value, quote);
    },
  },
  {
    name: "add_note",
    title: "Add a note to a person",
    description:
      "Add a free-form note the user asked for to a person's page, such as how they met or what they talked about. Held as captured until the user confirms it.",
    inputSchema: z.strictObject({
      ...PERSON_INPUT,
      note: z.string().describe("The note. Line breaks are kept."),
    }),
    annotations: { title: "Add a note to a person", ...ADDS },
    async call(args, ctx) {
      const note = text(args.note, "note", true);
      const person = await onePerson(args, ctx);
      if ("content" in person) return person;
      return capture(ctx, person, "note", note, undefined);
    },
  },
  {
    name: "tag_person",
    title: "Tag a person",
    description:
      "Tag a person, such as investor, climbing or family, so they can be found by it later. With remove, takes the tag off.",
    inputSchema: z.strictObject({
      ...PERSON_INPUT,
      tag: z.string().describe("The tag. Case does not matter."),
      remove: z.boolean().optional().describe("Take the tag off instead."),
    }),
    annotations: { title: "Tag a person", ...ADDS },
    async call(args, ctx) {
      const tag = text(args.tag, "tag", true);
      const person = await onePerson(args, ctx);
      if ("content" in person) return person;
      const who = person.name ?? "them";
      if (args.remove === true) {
        const removed = await ctx.store.untag(ctx.scope, person.id, tag);
        return plain(
          removed
            ? `Took "${tag}" off ${who}.`
            : `${who} was not tagged "${tag}".`,
          { removed },
        );
      }
      const result = await ctx.store.tag(ctx.scope, person.id, tag);
      return plain(
        result.added
          ? `Tagged ${who} "${result.tag}".`
          : `${who} was already tagged "${result.tag}".`,
        result,
      );
    },
  },
  {
    name: "set_closeness",
    title: "Say how close the user is to someone",
    description:
      "Record what the user said about a relationship: close, distant, or do_not_suggest (never suggest getting back in touch). Clear it with null.",
    inputSchema: z.strictObject({
      ...PERSON_INPUT,
      closeness: z
        .enum(["close", "distant", "do_not_suggest"])
        .nullable()
        .describe(
          "close, distant, or do_not_suggest (never suggest getting back in touch); null clears it.",
        ),
    }),
    annotations: { title: "Say how close the user is to someone", ...ADDS },
    async call(args, ctx) {
      const closeness = args.closeness ?? null;
      if (
        closeness !== null &&
        !["close", "distant", "do_not_suggest"].includes(String(closeness))
      ) {
        throw new ToolInputError(
          '"closeness" must be close, distant, do_not_suggest or null',
        );
      }
      const person = await onePerson(args, ctx);
      if ("content" in person) return person;
      await ctx.store.setCloseness(
        ctx.scope,
        person.id,
        closeness as Closeness | null,
      );
      const who = person.name ?? "them";
      return plain(
        closeness
          ? `Marked ${who} ${String(closeness).replaceAll("_", " ")}.`
          : `Cleared how close ${who} is.`,
      );
    },
  },
  {
    name: "forget_fact",
    title: "Forget a fact",
    description:
      "Remove a fact from a person's page when the user says it is wrong or asks to forget it. Give the fact id from get_person's structured content or facts_to_review. It stays removed: imports and conversations will not add it back. The user can restore it.",
    inputSchema: z.strictObject({
      fact_id: z
        .string()
        .describe("The fact's id, from get_person or facts_to_review."),
    }),
    annotations: { title: "Forget a fact", ...REMOVES },
    async call(args, { store, scope }) {
      const factId = text(args.fact_id, "fact_id", true);
      const removed = await store.removeFact(scope, factId);
      return removed
        ? plain("Removed. It will not be added back.", { removed })
        : {
            content: [{ type: "text", text: `No fact ${factId}.` }],
            isError: true,
          };
    },
  },
  {
    name: "remove_person",
    title: "Remove a person",
    description:
      "Remove one person and everything about them from the user's network, for good. Only when the user asks for that person to be removed, or to be forgotten; for one wrong detail use forget_fact. It cannot be undone, and no later sync or import adds them again. Give the id from search_people, and make sure it is the right person first.",
    inputSchema: z.strictObject({
      person_id: z.string().describe("The person's id, from search_people."),
    }),
    annotations: { title: "Remove a person", ...REMOVES },
    async call(args, { store, scope }) {
      const id = text(args.person_id, "person_id", true);
      const removed = await store.removePerson(scope, id);
      return removed
        ? plain(
            "Removed, with everything about them. Daily backups may still hold them: `ambit remove` with --backups clears those.",
            { removed: true },
          )
        : {
            content: [{ type: "text", text: `No person with id ${id}.` }],
            isError: true,
          };
    },
  },
];

export { type Tool, type ToolContext, ToolInputError, type ToolResult };

// Places, introductions, guest lists, research.
TOOLS.push(...NETWORK_TOOLS);
// The review, inside the chat.
TOOLS.push(SHOW_REVIEW, ...DRAWN_REVIEW);
// Mail and calendar read through the AI client's own connectors.
TOOLS.push(...VIA_CLAUDE_TOOLS);
