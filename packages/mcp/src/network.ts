/**
 * Tools for the questions a network is for: who is where, who could introduce you, who knows
 * someone, who on this list do I know, who could help with this. And for keeping what the client
 * finds out about people on the web, with its page and date.
 */
import { type FactKind, nameKey } from "@ambit/core";
import type {
  GuestMatch,
  LookupGroup,
  LookupQueue,
  MutualContact,
} from "@ambit/store";
import { z } from "zod";
import {
  ADDS,
  day,
  limit,
  onePerson,
  PERSON_INPUT,
  plain,
  READ_ONLY,
  summaryLine,
  nameText,
  type Tool,
  ToolInputError,
} from "./shared";

const RESEARCH_KINDS = [
  "news",
  "affiliation",
  "location",
  "role_change",
] as const satisfies readonly FactKind[];

function webAddress(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ToolInputError(`"${raw}" is not a web address`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new ToolInputError(`"${raw}" is not a web address`);
  return url.href;
}

const atMost = (fallback: number) =>
  z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe(`At most this many. Default ${fallback}.`);

const months = (what: string) =>
  z.number().int().min(1).max(60).optional().describe(what);

/** Who is looked up when nobody says who. */
export const DEFAULT_LOOKUP: LookupGroup = { metMonths: 3, meetingMonths: 3 };

/** A queue of people to look up, with what helps tell them from a namesake. */
export function lookupText(q: LookupQueue): string {
  const left =
    q.leftOut > 0
      ? ` ${q.leftOut} more have no full name to look up, or are marked never to suggest.`
      : "";
  return [
    `${q.inGroup} people in this group: ${q.current} up to date, ${q.due} to look up.${left}`,
    ...q.next.map((p) =>
      [
        `${nameText(p.name, p.email)}${p.headline ? ` · ${p.headline}` : ""}${p.email ? ` · ${p.email}` : ""} [id ${p.id}]`,
        ...(p.linkedin ? [`  LinkedIn: ${p.linkedin}`] : []),
        ...(p.nextMeeting ? [`  Next meeting ${day(p.nextMeeting)}`] : []),
        p.lastLookedUp
          ? `  Last looked up ${day(p.lastLookedUp)}${p.found.length > 0 ? ". Found then:" : ""}`
          : "  Never looked up",
        ...p.found.map(
          (f) =>
            `    ${f.kind.replace("_", " ")}: ${f.value}${f.asOf ? ` (${f.asOf})` : ""}`,
        ),
      ].join("\n"),
    ),
  ].join("\n");
}

const contact = (p: {
  score: number;
  lastContact: number | null;
  goneQuiet?: string | null;
}) =>
  [
    p.score > 0 ? `${p.score}/100` : "no score",
    p.lastContact ? `last in touch ${day(p.lastContact)}` : "never in touch",
    ...(p.goneQuiet ? [`gone quiet: ${p.goneQuiet}`] : []),
  ].join("; ");

export function mutualLine(m: MutualContact): string {
  return `${summaryLine(m.person)} (${m.score}/100 with the user): ${m.why}`;
}

function guestText(g: GuestMatch): string {
  const who = [g.given.name, g.given.email, g.given.company]
    .filter(Boolean)
    .join(", ");
  const people = g.people
    .map((p) => `\n  ${summaryLine(p)}: ${contact(p)}`)
    .join("");
  switch (g.status) {
    case "known":
      return `${who}: in the network (${g.why})${people}`;
    case "check":
      return `${who}: maybe, check it is the same person (${g.why})${people}`;
    case "several":
      return `${who}: could be any of these (${g.why})${people}`;
    case "not_found":
      return `${who}: not in the network`;
  }
}

export const NETWORK_TOOLS: Tool[] = [
  {
    name: "people_in_place",
    title: "People in a place",
    description:
      "Who the user knows in a place, closest first, for a trip or a visit. Pass every name the place goes by: the city, its neighbourhoods and nearby towns, and the region, such as Venice Beach, Los Angeles, Santa Monica, California. Few people have a location on record, so it also lists the strongest relationships with none: look those up if you can, save what you find with save_research, and ask again.",
    inputSchema: z.strictObject({
      places: z
        .array(z.string())
        .min(1)
        .max(30)
        .describe("Names the place goes by, most specific first."),
      limit: atMost(50),
    }),
    annotations: { title: "People in a place", ...READ_ONLY },
    async call(args, { store, scope }) {
      const places = args.places as string[];
      const found = await store.peopleIn(scope, places, {
        limit: limit(args.limit, 50),
      });
      const lines =
        found.people.length === 0
          ? [`Nobody is on record as being in ${places.join(", ")}.`]
          : found.people.map(
              (p) =>
                `${summaryLine(p)}\n  ${p.location}${p.confirmed ? "" : " (not yet confirmed)"}; ${contact(p)}`,
            );
      if (found.notLocated.length > 0)
        lines.push(
          `\nOnly ${found.located} ${found.located === 1 ? "person has" : "people have"} a location on record. The strongest relationships without one:`,
          ...found.notLocated.map((p) => `${p.score}/100 ${summaryLine(p)}`),
        );
      return plain(lines.join("\n"), found);
    },
  },
  {
    name: "search_knowledge",
    title: "Search what is known about people",
    description:
      "Find people by what the user knows about them rather than by name: notes, facts, saved research, job titles, tags, and the subjects of mail and meetings with them. Use it for questions like who could help me hire a designer, or who did I talk to about pricing. Pass several short phrases for the same idea, such as design lead, hiring designers, head of design; people who match more of them come first.",
    inputSchema: z.strictObject({
      phrases: z
        .array(z.string())
        .min(1)
        .max(20)
        .describe(
          "Short phrases, one to three words each. Every word of a phrase must appear.",
        ),
      limit: atMost(20),
    }),
    annotations: { title: "Search what is known about people", ...READ_ONLY },
    async call(args, { store, scope }) {
      const phrases = args.phrases as string[];
      const found = await store.searchKnowledge(
        scope,
        phrases,
        limit(args.limit, 20),
      );
      if (found.length === 0)
        return plain(
          `Nothing known about anyone mentions ${phrases.join(", ")}.`,
          {
            found,
          },
        );
      return plain(
        found
          .map((f) =>
            [
              `${summaryLine(f.person)} (${f.score}/100 with the user)`,
              ...f.matches.map(
                (m) =>
                  `  ${m.what}: ${m.text.replaceAll("\n", " ")}${m.asOf ? ` (${m.asOf})` : ""}${m.source ? ` ${m.source}` : ""}`,
              ),
            ].join("\n"),
          )
          .join("\n"),
        { found },
      );
    },
  },
  {
    name: "mutual_contacts",
    title: "Who else knows someone",
    description:
      "People in the user's network who know a given person, closest first, each with how Ambit can tell: the user said so, a page showed it, or they were on the same small meetings or mail. Being on one meeting does not prove they know each other well: say what it rests on.",
    inputSchema: z.strictObject({ ...PERSON_INPUT, limit: atMost(20) }),
    annotations: { title: "Who else knows someone", ...READ_ONLY },
    async call(args, ctx) {
      const person = await onePerson(args, ctx);
      if ("content" in person) return person;
      const mutual = await ctx.store.mutualContacts(
        ctx.scope,
        person.id,
        limit(args.limit, 20),
      );
      return plain(
        mutual.length === 0
          ? `Nothing on record shows anyone else in the network knowing ${person.name ?? "them"}.`
          : mutual.map(mutualLine).join("\n"),
        { mutual },
      );
    },
  },
  {
    name: "find_introductions",
    title: "Find a warm introduction",
    description:
      "How the user can reach a company, or someone they hardly know: who they already know there, and who in their network could introduce them and to whom. Give a company, or a person already in the network. For a person who is not in it, use their company, and search_knowledge with their name.",
    inputSchema: z.strictObject({
      company: z.string().optional().describe("The company to reach."),
      ...PERSON_INPUT,
      limit: atMost(10),
    }),
    annotations: { title: "Find a warm introduction", ...READ_ONLY },
    async call(args, ctx) {
      const company =
        typeof args.company === "string" ? args.company.trim() : "";
      let target: { company: string } | { personId: string };
      let label = company;
      if (company) target = { company };
      else {
        const person = await onePerson(args, ctx);
        if ("content" in person) return person;
        target = { personId: person.id };
        label = person.name ?? "them";
      }
      const { direct, through } = await ctx.store.introductions(
        ctx.scope,
        target,
        limit(args.limit, 10),
      );
      const lines = [
        ...(company
          ? direct.length === 0
            ? [`The user knows nobody at ${label}.`]
            : [
                `Known at ${label}:`,
                ...direct
                  .slice(0, 25)
                  .map(
                    (p) =>
                      `${summaryLine(p)}: ${contact(p)}${p.why ? `; ${p.why}` : ""}`,
                  ),
                ...(direct.length > 25
                  ? [`and ${direct.length - 25} more, less in touch`]
                  : []),
              ]
          : []),
        through.length === 0
          ? `Nobody on record could introduce the user to ${company ? `anyone at ${label}` : label}.`
          : "Could introduce them:",
        ...through.map(
          (t) =>
            `${summaryLine(t.person)} (${t.score}/100 with the user), to ${t.to.name ?? t.to.email ?? "(no name)"}: ${t.why}`,
        ),
      ];
      return plain(lines.join("\n"), { direct, through });
    },
  },
  {
    name: "match_guest_list",
    title: "Who on a list the user knows",
    description:
      "Check a list of people, such as an event's guests or a team page, against the user's network: who they know, how close they are, when they were last in touch and who has gone quiet. Give names with emails or companies where the list has them: a name alone may be someone else.",
    inputSchema: z.strictObject({
      guests: z
        .array(
          z.strictObject({
            name: z.string().optional(),
            email: z.string().optional(),
            company: z.string().optional(),
          }),
        )
        .min(1)
        .max(500),
    }),
    annotations: { title: "Who on a list the user knows", ...READ_ONLY },
    async call(args, { store, scope }) {
      const guests = await store.matchGuests(
        scope,
        args.guests as GuestMatch["given"][],
      );
      const order = { known: 0, check: 1, several: 2, not_found: 3 };
      const sorted = [...guests].sort(
        (a, b) =>
          order[a.status] - order[b.status] ||
          (b.people[0]?.score ?? 0) - (a.people[0]?.score ?? 0),
      );
      const strangers = guests.filter((g) => g.status === "not_found").length;
      return plain(
        [
          `${guests.length - strangers} of ${guests.length} on the list may be people the user knows.`,
          ...sorted.filter((g) => g.status !== "not_found").map(guestText),
        ].join("\n"),
        { guests: sorted },
      );
    },
  },
  {
    name: "people_to_look_up",
    title: "Who to look up next",
    description:
      "The next people in a group to look up on the web, so the user's network has where they are, what they do now and what is new: who they met or will meet, who they wrote to, a company, a tag, or everyone. Give any mix; with none, it is people met in the last 3 months or being met in the next 3. Someone looked up within older_than_days is left out, so asking again after saving carries on where you stopped, and asking months later refreshes. Whoever the user meets soonest comes first, then their closest. Look each person up, then call save_research for each, with an empty list when you found nothing certain.",
    inputSchema: z.strictObject({
      met_in_last_months: months(
        "People they had a meeting with this recently.",
      ),
      meeting_in_next_months: months(
        "People they have a meeting with coming up.",
      ),
      emailed_in_last_months: months(
        "People they exchanged mail with this recently.",
      ),
      company: z.string().optional().describe("People at this company."),
      tag: z.string().optional().describe("People with this tag."),
      everyone: z.boolean().optional().describe("The whole network."),
      include_colleagues: z
        .boolean()
        .optional()
        .describe("Also people at the user's own company. Default false."),
      older_than_days: z
        .number()
        .int()
        .min(1)
        .max(3650)
        .optional()
        .describe(
          "Leave out anyone looked up more recently than this. Default 90.",
        ),
      limit: atMost(10),
    }),
    annotations: { title: "Who to look up next", ...READ_ONLY },
    async call(args, { store, scope }) {
      const group: LookupGroup = {
        ...(args.met_in_last_months !== undefined
          ? { metMonths: Number(args.met_in_last_months) }
          : {}),
        ...(args.meeting_in_next_months !== undefined
          ? { meetingMonths: Number(args.meeting_in_next_months) }
          : {}),
        ...(args.emailed_in_last_months !== undefined
          ? { emailedMonths: Number(args.emailed_in_last_months) }
          : {}),
        ...(typeof args.company === "string" ? { company: args.company } : {}),
        ...(typeof args.tag === "string" ? { tag: args.tag } : {}),
        ...(args.everyone === true ? { everyone: true } : {}),
      };
      const queue = await store.lookupQueue(
        scope,
        Object.keys(group).length > 0 ? group : DEFAULT_LOOKUP,
        {
          limit: limit(args.limit, 10),
          colleagues: args.include_colleagues === true,
          ...(args.older_than_days !== undefined
            ? { staleDays: Number(args.older_than_days) }
            : {}),
        },
      );
      return plain(lookupText(queue), queue);
    },
  },
  {
    name: "save_research",
    title: "Save what a page says about a person",
    description:
      "Keep what you found on the web about someone in the user's network, each with the page it came from: news (a launch, a talk, an article), affiliation (a company they founded, invested in or are on the board of), location (their city, never an address), or role_change. Call it once per person looked up, with an empty list when you found nothing certain: that is how Ambit knows not to ask for them again soon. Save only what the page itself says, one short sentence each, and only when you are sure the page is about this person and not a namesake: their employer, face or history must match. Leave out health, religion, politics, family and other private matters. It is held as captured until the user confirms it.",
    inputSchema: z.strictObject({
      ...PERSON_INPUT,
      findings: z
        .array(
          z.strictObject({
            kind: z.enum(RESEARCH_KINDS),
            value: z
              .string()
              .describe(
                'One plain sentence. For a location, only the place, such as "Santa Monica, California".',
              ),
            source_url: z.string().describe("The page that says it."),
            as_of: z
              .string()
              .optional()
              .describe(
                "When it was so, if the page says: 2026, 2026-11 or 2026-11-04.",
              ),
          }),
        )
        .max(30),
    }),
    annotations: { title: "Save what a page says about a person", ...ADDS },
    async call(args, ctx) {
      const findings = (
        args.findings as {
          kind: FactKind;
          value: string;
          source_url: string;
          as_of?: string;
        }[]
      ).map((f) => ({ ...f, source: webAddress(f.source_url) }));
      const person = await onePerson(args, ctx);
      if ("content" in person) return person;
      const counts = { added: 0, exists: 0, removed_before: 0, invalid: 0 };
      for (const f of findings) {
        const result = await ctx.store.addFact(ctx.scope, person.id, {
          kind: f.kind,
          value: f.value,
          status: "captured",
          sourceKind: "research",
          sourceRef: f.source,
          asOf: f.as_of ?? null,
        });
        counts[result.status]++;
      }
      await ctx.store.markLookedUp(
        ctx.scope,
        person.id,
        counts.added + counts.exists,
      );
      if (findings.length === 0)
        return plain(
          `Noted: ${person.name ?? "they"} looked up, nothing certain found.`,
          { personId: person.id, ...counts },
        );
      const parts = [
        `Saved ${counts.added} for ${person.name ?? "them"}, held as captured until the user confirms.`,
        ...(counts.exists > 0 ? [`${counts.exists} already known.`] : []),
        ...(counts.removed_before > 0
          ? [
              `${counts.removed_before} the user removed before, not saved again.`,
            ]
          : []),
        ...(counts.invalid > 0
          ? [
              `${counts.invalid} not saved: empty, or an as_of date Ambit cannot read.`,
            ]
          : []),
      ];
      return plain(parts.join(" "), { personId: person.id, ...counts });
    },
  },
  {
    name: "link_people",
    title: "Note that two people know each other",
    description:
      'Record that two people in the user\'s network know each other, when the user says so ("Maya and Dev worked together") or a page shows it. Never for a guess, or because they are at the same large company.',
    inputSchema: z.strictObject({
      person_id: z.string().describe("One person's id, from search_people."),
      other_person_id: z.string().describe("The other person's id."),
      how: z
        .string()
        .describe('How, in a few words: "worked together at Example".'),
      source_url: z
        .string()
        .optional()
        .describe("The page that shows it, if a page does."),
    }),
    annotations: { title: "Note that two people know each other", ...ADDS },
    async call(args, { store, scope }) {
      const page = args.source_url ? webAddress(String(args.source_url)) : null;
      const result = await store.linkPeople(
        scope,
        String(args.person_id),
        String(args.other_person_id),
        {
          how: String(args.how),
          sourceKind: page ? "research" : "conversation",
          sourceRef: page,
        },
      );
      return plain(
        result.status === "added"
          ? "Noted. The user can take it back on either person's page."
          : result.status === "exists"
            ? "Already noted; nothing changed."
            : "The user took this back before, so it was not added again.",
        result,
      );
    },
  },
  {
    name: "import_contacts",
    title: "Import a contacts file",
    description:
      "Import a contacts file from the user's computer when they ask and say where it is: LinkedIn's Connections.csv, a Google Contacts or Outlook CSV, or a vCard (.vcf). Importing the same file twice changes nothing. A zip must be unzipped first.",
    inputSchema: z.strictObject({
      path: z
        .string()
        .describe("The file's full path. ~ is the user's home folder."),
    }),
    annotations: { title: "Import a contacts file", ...ADDS },
    async call(args, { store, scope, readContactFile }) {
      if (!readContactFile)
        throw new ToolInputError(
          "This Ambit cannot read files. Import with the ambit command.",
        );
      const path = String(args.path);
      if (!/\.(csv|vcf)$/i.test(path))
        throw new ToolInputError(
          "Ambit imports .csv and .vcf contact files here. For a Google Takeout folder, use: ambit import <folder>",
        );
      const report = await store.importFile(scope, await readContactFile(path));
      if (report.status === "already_imported")
        return plain(
          `Already imported on ${day(report.importedAt)}; nothing changed.`,
          { status: report.status },
        );
      return plain(
        [
          `Imported ${report.records} records: ${report.created} new people, ${report.updated} matched people already there${report.merged > 0 ? `, ${report.merged} merged` : ""}${report.skipped > 0 ? `, ${report.skipped} skipped with nothing to identify them by` : ""}.`,
          ...report.warnings.map((w) => `Note: ${w}`),
        ].join("\n"),
        report,
      );
    },
  },
];

/** A guest list as people paste it: one person a line, "Name, email or company". */
export function parseGuests(text: string): GuestMatch["given"][] {
  return text.split(/\r?\n/).flatMap((line) => {
    const parts = line
      .split(/[,\t]/)
      .map((p) => p.trim())
      .filter(Boolean);
    const email = parts.find((p) => p.includes("@"));
    const [name, company] = parts.filter((p) => p !== email);
    if (!email && (!name || nameKey(name) === "")) return [];
    return [
      {
        ...(name ? { name } : {}),
        ...(email ? { email } : {}),
        ...(company ? { company } : {}),
      },
    ];
  });
}

/** Prompts for the jobs that take several tools and the client's own reading of the web. */
export const NETWORK_PROMPTS: readonly {
  name: string;
  title: string;
  description: string;
  text: string;
}[] = [
  {
    name: "enrich_my_network",
    title: "Look up the people in my network",
    description:
      "Fill in where the user's contacts are, what they do now and what is new, from the web, a batch at a time; run it again later to refresh.",
    text: `Look up people in my network, so Ambit knows where they are, what they do now and what is new.

Who: if I said who (people I met in the last 3 months, everyone I emailed in the last year, a company, a tag), use that. Otherwise use people I met in the last 3 months or am meeting in the next 3.

1. Call people_to_look_up for that group, 10 at a time.
2. For each person, search the web by name and employer. Never put their email address or phone number in a search. Use pages anyone can read without signing in: their company's team page, their own site, news, talks, press releases. Do not open or copy LinkedIn pages.
3. Be sure it is them: their employer, history or face must match what Ambit has. If you cannot tell them from a namesake, treat it as nothing found.
4. Save with save_research, once per person: the city they are in, their current role if it changed, companies they founded, invested in or are on the board of, and up to three things from the last year. Each needs its page, and its date when the page gives one. Only their public, professional life: no home address, health, family, religion, politics, age or money. If you found nothing certain, save an empty list.
5. If someone was looked up before, check what was found then and save only what changed.
6. When a page shows that two people in my network know each other, use link_people.
7. After each batch say how many are left. If I am here, ask before going past 30 people, since this uses up my Claude usage. If this is a scheduled run, do one batch of 10 and stop.
8. Finish with what is worth knowing: moves, new jobs, news. Remind me that what you saved waits in Ambit for me to confirm.`,
  },
  {
    name: "prepare_for_meeting",
    title: "Prepare me for my next meeting",
    description:
      "Brief the user on everyone in their next meeting: what Ambit knows, what they have been up to, who you both know, and what to open with.",
    text: `Prepare me for my next meeting.

1. Call meeting_brief. If I named a meeting, find it with upcoming_meetings first.
2. For each person who is not a colleague, search the web for what they have done lately and which companies they are tied to. Make sure each page is about this person and not a namesake. Skip anyone looked up in the last month.
3. Save what you find with save_research, each with its page and date. When a page shows two people in my network know each other, use link_people.
4. Call mutual_contacts for the people I know least.
5. Tell me, for each person: who they are, how I know them and when we last spoke, what is new with a link, who we both know, and one good question to open with. Say what you could not find. Do not guess.`,
  },
  {
    name: "who_to_see",
    title: "Who should I see on my trip?",
    description:
      "Find who the user knows where they are going, why now is a good time to meet each, and where; then draft the notes.",
    text: `Help me choose who to see on a trip. If I have not said where and when, ask.

1. Call people_in_place with the city, its neighbourhoods and nearby towns, and the region.
2. It lists my strongest relationships with no location. Look up where the likeliest ones live, save it with save_research, and call people_in_place again.
3. For the best candidates, call get_person, and search the web for what is new with them. Save it with save_research.
4. If you can read my calendar, check when I am free. If you can search places, suggest somewhere to meet near where I am staying, with its distance; otherwise leave the place to me.
5. Give me up to six people, grouped by area: why them and why now, with the source, when we last spoke, and a day and place. Then offer to draft a note to each. Do not send anything I have not seen.`,
  },
  {
    name: "who_is_going",
    title: "Who do I know at this event?",
    description:
      "Check an event's guest list against the user's network: who they know, who they have lost touch with, and what each has been up to.",
    text: `Tell me who I know at an event. If I have not given you the guest list or a page with it, ask.

1. Read the list and call match_guest_list with every name, and each email or company it gives.
2. For anyone marked check or several, compare their company and say so if you are not sure.
3. Lead with people I know well and people I have lost touch with. For those, search the web for what they have been up to and save it with save_research.
4. For people I do not know but should meet, call find_introductions with their company.
5. Give me a short list: who, how I know them, when we last spoke, what is new, and what to ask them.`,
  },
];
