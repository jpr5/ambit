/**
 * The tools an AI client can call. All read-only in v0.1: each is marked `readOnlyHint`, so clients
 * can tell them from tools that change things.
 *
 * Each returns plain text for the model to read and the same answer as structured content.
 */
import type { MatchReason, Scope } from "@ambit/core";
import type { AmbitStore, PersonSummary, PersonView } from "@ambit/store";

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

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export class ToolInputError extends Error {}

function text(value: unknown, name: string, required: true): string;
function text(value: unknown, name: string, required: false): string | undefined;
function text(value: unknown, name: string, required: boolean): string | undefined {
  if (value === undefined || value === null || value === "") {
    if (required) throw new ToolInputError(`"${name}" is required`);
    return undefined;
  }
  if (typeof value !== "string") throw new ToolInputError(`"${name}" must be text`);
  return value;
}

function limit(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 100) {
    throw new ToolInputError('"limit" must be a whole number from 1 to 100');
  }
  return value;
}

function summaryLine(p: PersonSummary): string {
  return [p.name ?? "(no name)", p.headline, p.email].filter(Boolean).join(" · ") + ` [id ${p.id}]`;
}

function list(people: PersonSummary[], empty: string): ToolResult {
  return {
    content: [{ type: "text", text: people.length === 0 ? empty : people.map(summaryLine).join("\n") }],
    structuredContent: { people },
  };
}

export function describeReason(reason: MatchReason | { by: "by_hand" }): string {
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
  for (const role of p.roles) lines.push(`Role: ${role.title ? `${role.title} at ` : ""}${role.company}`);
  const byKind = (kind: string) => p.identifiers.filter((i) => i.kind === kind).map((i) => i.raw);
  const emails = byKind("email");
  if (emails.length > 0) lines.push(`Email: ${emails.join(", ")}`);
  const phones = byKind("phone");
  if (phones.length > 0) lines.push(`Phone: ${phones.join(", ")}`);
  const linkedin = byKind("linkedin");
  if (linkedin.length > 0) lines.push(`LinkedIn: ${linkedin.join(", ")}`);
  for (const fact of p.facts) {
    const pending = fact.status === "confirmed" ? "" : ` (${fact.status}, not yet confirmed)`;
    const label = `${fact.kind[0]?.toUpperCase()}${fact.kind.slice(1).replace("_", " ")}`;
    lines.push(`${label}: ${fact.value.replaceAll("\n", "\n  ")}${pending}`);
  }
  const knownSince = p.appearances.find((a) => a.knownSince)?.knownSince;
  if (knownSince) lines.push(`Connected on LinkedIn: ${knownSince}`);
  if (p.appearances.length > 0) {
    lines.push(`Sources: ${p.appearances.map((a) => `${a.source} (${a.ref})`).join("; ")}`);
  }
  for (const merge of p.merges) lines.push(`Merged another record into this one: ${describeReason(merge.reason)}`);
  return lines.join("\n");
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
        query: { type: "string", description: "Any part of a name, email, phone, LinkedIn handle or company." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "At most this many. Default 20." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { title: "Search people", ...READ_ONLY },
    async call(args, { store, scope }) {
      const query = text(args.query, "query", false) ?? "";
      const people = await store.searchPeople(scope, query, limit(args.limit, 20));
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
        person_id: { type: "string", description: "The id from search_people." },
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
        if (found.length === 0) return list(found, `Nobody in the network is called "${name}".`);
        if (found.length > 1) {
          const result = list(found, "");
          result.content.unshift({ type: "text", text: `Several people match "${name}"; call again with a person_id:` });
          return result;
        }
        id = found[0]?.id;
      }
      const person = id ? await store.getPerson(scope, id) : null;
      if (!person) {
        return { content: [{ type: "text", text: `No person with id ${id}.` }], isError: true };
      }
      return { content: [{ type: "text", text: personText(person) }], structuredContent: { person } };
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
        company: { type: "string", description: "The company's name, or the name its email domain uses." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "At most this many. Default 50." },
      },
      required: ["company"],
      additionalProperties: false,
    },
    annotations: { title: "People at a company", ...READ_ONLY },
    async call(args, { store, scope }) {
      const company = text(args.company, "company", true);
      const people = await store.peopleAt(scope, company, limit(args.limit, 50));
      return list(people, `Nobody in the network is known to work at ${company}.`);
    },
  },
  {
    name: "network_summary",
    title: "Network summary",
    description: "How many people, companies, facts and imported sources the user's network holds.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "Network summary", ...READ_ONLY },
    async call(_args, { store, scope }) {
      const stats = await store.stats(scope);
      const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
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
];
