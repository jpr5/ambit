/**
 * The tools an AI client can call. Reads are marked `readOnlyHint`; the few that change things say
 * so, and everything they write is held as captured, for the person to confirm or remove.
 *
 * Each returns plain text for the model to read and the same answer as structured content.
 */
import {
  FACT_KINDS,
  type FactKind,
  type MatchReason,
  type Scope,
} from "@ambit/core";
import type {
  AmbitStore,
  Closeness,
  PersonSummary,
  PersonView,
  Relationship,
} from "@ambit/store";

export type ToolContext = { store: AmbitStore; scope: Scope };

export type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, unknown>;
  call(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
};

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
/** Adds to the network; nothing is lost, and the person can undo it. */
const ADDS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
/** Takes something away. Reversible, but a client should ask first. */
const REMOVES = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export class ToolInputError extends Error {}

function text(value: unknown, name: string, required: true): string;
function text(
  value: unknown,
  name: string,
  required: false,
): string | undefined;
function text(
  value: unknown,
  name: string,
  required: boolean,
): string | undefined {
  if (value === undefined || value === null || value === "") {
    if (required) throw new ToolInputError(`"${name}" is required`);
    return undefined;
  }
  if (typeof value !== "string")
    throw new ToolInputError(`"${name}" must be text`);
  return value;
}

function limit(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 100
  ) {
    throw new ToolInputError('"limit" must be a whole number from 1 to 100');
  }
  return value;
}

function summaryLine(p: PersonSummary): string {
  return (
    [p.name ?? "(no name)", p.headline, p.email].filter(Boolean).join(" · ") +
    ` [id ${p.id}]`
  );
}

function list(people: PersonSummary[], empty: string): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: people.length === 0 ? empty : people.map(summaryLine).join("\n"),
      },
    ],
    structuredContent: { people },
  };
}

export function describeReason(
  reason: MatchReason | { by: "by_hand" },
): string {
  switch (reason.by) {
    case "email":
      return `same email (${reason.value})`;
    case "linkedin":
      return `same LinkedIn profile (${reason.value})`;
    case "name_and_company":
      return `same name at the same company (${reason.company})`;
    case "name_and_phone":
      return `same name and phone (${reason.phone})`;
    case "by_hand":
      return "merged by hand";
  }
}

/** A person's page as text: who they are, how you know them, and where each thing came from. */
export function personText(p: PersonView): string {
  const lines = [`${p.name ?? "(no name)"} [id ${p.id}]`];
  for (const role of p.roles)
    lines.push(`Role: ${role.title ? `${role.title} at ` : ""}${role.company}`);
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
    lines.push(`${label}: ${fact.value.replaceAll("\n", "\n  ")}${pending}`);
  }
  const knownSince = p.appearances.find((a) => a.knownSince)?.knownSince;
  if (knownSince) lines.push(`Connected on LinkedIn: ${knownSince}`);
  if (p.appearances.length > 0) {
    lines.push(
      `Sources: ${p.appearances.map((a) => `${a.source} (${a.ref})`).join("; ")}`,
    );
  }
  if (p.tags.length > 0) lines.push(`Tags: ${p.tags.join(", ")}`);
  lines.push(...relationshipLines(p.relationship));
  for (const merge of p.merges)
    lines.push(
      `Merged another record into this one: ${describeReason(merge.reason)}`,
    );
  return lines.join("\n");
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

/** One person from an id, or a name that fits exactly one person. Anything else is a question back. */
async function onePerson(
  args: Record<string, unknown>,
  { store, scope }: ToolContext,
): Promise<{ id: string; name: string | null } | ToolResult> {
  const id = text(args.person_id, "person_id", false);
  const name = text(args.name, "name", false);
  if (id) {
    const person = await store.getPerson(scope, id);
    if (!person)
      return {
        content: [{ type: "text", text: `No person with id ${id}.` }],
        isError: true,
      };
    return { id: person.id, name: person.name };
  }
  if (!name) throw new ToolInputError('Give "person_id" or "name"');
  const found = await store.searchPeople(scope, name, 10);
  if (found.length === 1 && found[0])
    return { id: found[0].id, name: found[0].name };
  if (found.length === 0) {
    return {
      content: [
        {
          type: "text",
          text: `Nobody in the network is called "${name}". Nothing was saved.`,
        },
      ],
      isError: true,
    };
  }
  const result = list(found, "");
  result.content.unshift({
    type: "text",
    text: `Several people match "${name}"; nothing was saved. Ask which one, then call again with their person_id:`,
  });
  result.isError = true;
  return result;
}

const PERSON_INPUT = {
  person_id: {
    type: "string",
    description: "The id from search_people. Preferred.",
  },
  name: {
    type: "string",
    description: "A name, when there is no id. Must fit exactly one person.",
  },
};

function kindOf(value: unknown): FactKind {
  const kind = text(value, "kind", true) as FactKind;
  if (!FACT_KINDS.includes(kind))
    throw new ToolInputError(`"kind" must be one of ${FACT_KINDS.join(", ")}`);
  return kind;
}

const plain = (
  line: string,
  structured?: Record<string, unknown>,
): ToolResult => ({
  content: [{ type: "text", text: line }],
  ...(structured ? { structuredContent: structured } : {}),
});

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
        `Saved for ${who}: ${kind.replace("_", " ")} "${value}". It is held as captured until the user confirms it, and they can remove it from their review list.`,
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
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Any part of a name, email, phone, LinkedIn handle or company.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "At most this many. Default 20.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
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
      "Everything the user's network holds about one person: roles, emails, phones, LinkedIn, facts such as birthdays and family, where each came from, and how long they have been connected. Give person_id from search_people, or a name; if a name fits several people, they are listed instead.",
    inputSchema: {
      type: "object",
      properties: {
        person_id: {
          type: "string",
          description: "The id from search_people.",
        },
        name: { type: "string", description: "A name, when there is no id." },
      },
      additionalProperties: false,
    },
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
      return {
        content: [{ type: "text", text: personText(person) }],
        structuredContent: { person },
      };
    },
  },
  {
    name: "people_at_company",
    title: "People at a company",
    description:
      "People in the user's network who work or worked at a company, found by their roles and by work email addresses at the company's domain. Legal suffixes like Inc or Ltd do not matter.",
    inputSchema: {
      type: "object",
      properties: {
        company: {
          type: "string",
          description: "The company's name, or the name its email domain uses.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "At most this many. Default 50.",
        },
      },
      required: ["company"],
      additionalProperties: false,
    },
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
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { title: "Network summary", ...READ_ONLY },
    async call(_args, { store, scope }) {
      const stats = await store.stats(scope);
      const n = (count: number, one: string, many: string) =>
        `${count} ${count === 1 ? one : many}`;
      return {
        content: [
          {
            type: "text",
            text: `${n(stats.people, "person", "people")}, ${n(stats.companies, "company", "companies")}, ${n(stats.facts, "fact", "facts")}, from ${n(stats.sources, "imported source", "imported sources")}.`,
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
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "At most this many. Default 20.",
        },
      },
      additionalProperties: false,
    },
    annotations: { title: "Strongest relationships", ...READ_ONLY },
    async call(args, { store, scope }) {
      const people = await store.strongest(scope, limit(args.limit, 20));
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
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "At most this many. Default 10.",
        },
      },
      additionalProperties: false,
    },
    annotations: { title: "People to get back in touch with", ...READ_ONLY },
    async call(args, { store, scope }) {
      const people = await store.reconnectSuggestions(
        scope,
        limit(args.limit, 10),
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
    name: "people_tagged",
    title: "People with a tag",
    description:
      "People the user tagged, such as investor or climbing. Without a tag, lists every tag and how many people carry it.",
    inputSchema: {
      type: "object",
      properties: {
        tag: { type: "string", description: "The tag. Case does not matter." },
      },
      additionalProperties: false,
    },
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
      "What was captured from conversations and is waiting for the user to confirm or remove, newest first, with who it is about and the words it came from.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "At most this many. Default 50.",
        },
      },
      additionalProperties: false,
    },
    annotations: { title: "Captured facts to review", ...READ_ONLY },
    async call(args, { store, scope }) {
      const items = await store.factsToReview(scope, limit(args.limit, 50));
      if (items.length === 0)
        return plain("Nothing is waiting for review.", { items });
      return plain(
        items
          .map(
            (i) =>
              `${i.personName ?? "(no name)"}: ${i.kind.replace("_", " ")} "${i.value}" (${i.status} ${day(i.createdAt)})${i.quote ? `, from "${i.quote}"` : ""} [fact ${i.factId}]`,
          )
          .join("\n"),
        { items },
      );
    },
  },
  {
    name: "remember_fact",
    title: "Remember something about a person",
    description:
      'Save something the user said about a person in their network: a birthday, anniversary, family member, preference, where they live or a change of role. Use it when the user states it themselves ("Sam\'s birthday is March 3"); never for guesses or for what someone else wrote. It is held as captured until the user confirms it. If the name fits several people, ask which one first.',
    inputSchema: {
      type: "object",
      properties: {
        ...PERSON_INPUT,
        kind: {
          type: "string",
          enum: FACT_KINDS.filter((k) => k !== "note"),
          description: "What sort of fact.",
        },
        value: {
          type: "string",
          description:
            'The fact, plainly: a date like 1985-03-03 or March 3 for dates, "Spouse: Jordan" for family, a short phrase otherwise.',
        },
        quote: {
          type: "string",
          description: "The user's own words it came from.",
        },
      },
      required: ["kind", "value"],
      additionalProperties: false,
    },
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
    inputSchema: {
      type: "object",
      properties: {
        ...PERSON_INPUT,
        note: {
          type: "string",
          description: "The note. Line breaks are kept.",
        },
      },
      required: ["note"],
      additionalProperties: false,
    },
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
    inputSchema: {
      type: "object",
      properties: {
        ...PERSON_INPUT,
        tag: { type: "string", description: "The tag. Case does not matter." },
        remove: { type: "boolean", description: "Take the tag off instead." },
      },
      required: ["tag"],
      additionalProperties: false,
    },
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
    inputSchema: {
      type: "object",
      properties: {
        ...PERSON_INPUT,
        closeness: {
          type: ["string", "null"],
          enum: ["close", "distant", "do_not_suggest", null],
        },
      },
      required: ["closeness"],
      additionalProperties: false,
    },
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
    inputSchema: {
      type: "object",
      properties: { fact_id: { type: "string" } },
      required: ["fact_id"],
      additionalProperties: false,
    },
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
];
