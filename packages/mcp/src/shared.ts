/**
 * What every tool shares: its shape, how it reads its input, and how it writes people out.
 */
import { type Scope, shownName, workDomain } from "@ambit/core";
import type {
  AmbitStore,
  MailRef,
  PersonSummary,
  PersonView,
} from "@ambit/store";
import { z } from "zod";

export type ToolContext = {
  store: AmbitStore;
  scope: Scope;
  /** Reads a contacts file the user named, where Ambit runs on their own computer. */
  readContactFile?: (path: string) => Promise<{ label: string; text: string }>;
  /** Reads one public web page, where Ambit may go on the web. */
  readPage?: (url: string) => Promise<WebPage>;
  /** The review as a page the client can show inside the chat (an MCP App), as one HTML text. */
  inlineReview?: () => Promise<string>;
  /**
   * Opens a page of the local view in the user's browser, where Ambit runs on their own computer.
   * Says whether a browser took it, and the link if not.
   */
  openView?: (path: string) => Promise<{ opened: boolean; url: string }>;
};

export type WebPage = {
  url: string;
  title: string | null;
  text: string;
  links: { text: string; url: string }[];
  /** The same for the same text. */
  digest: string;
};

export type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export type Tool = {
  name: string;
  title: string;
  description: string;
  /** Checked by the MCP SDK before `call` runs; listed to clients as JSON Schema. */
  inputSchema: z.ZodObject;
  annotations: Record<string, unknown>;
  call(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
};

export const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
/** Adds to the network; nothing is lost, and the person can undo it. */
export const ADDS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
/** Takes something away: a client should ask first. */
export const REMOVES = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

export const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export class ToolInputError extends Error {}

export function text(value: unknown, name: string, required: true): string;
export function text(
  value: unknown,
  name: string,
  required: false,
): string | undefined;
export function text(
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

export function limit(value: unknown, fallback: number): number {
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

/** A person's name for the model to read; a name guessed from their address says so. */
export function nameText(
  name: string | null,
  email: string | null | undefined,
  fallback = "(no name)",
): string {
  const shown = shownName(name, email);
  if (!shown) return fallback;
  return shown.guessed
    ? `${shown.name} (name guessed from address)`
    : shown.name;
}

export const firstEmail = (p: PersonView) =>
  p.identifiers.find((i) => i.kind === "email")?.raw ?? null;

/** Where someone's work email says they work, for a person with no role on record. */
export function domainFromEmail(p: PersonView): string | null {
  for (const i of p.identifiers) {
    const domain = i.kind === "email" ? workDomain(i.value) : null;
    if (domain) return domain;
  }
  return null;
}

/** A person as structured content, with a guessed name beside a missing one. */
export function withGuess<
  T extends { name: string | null; email?: string | null },
>(
  p: T,
  email: string | null | undefined = p.email,
): T & { guessedName?: string } {
  const shown = shownName(p.name, email);
  return shown?.guessed ? { ...p, guessedName: shown.name } : p;
}

/** Structured content, with every person in a "people" list given their guessed name. */
export function guessed(
  structured: Record<string, unknown>,
): Record<string, unknown> {
  const people = structured.people;
  if (!Array.isArray(people)) return structured;
  return {
    ...structured,
    people: people.map((p) =>
      p && typeof p === "object" && "name" in p ? withGuess(p) : p,
    ),
  };
}

export function summaryLine(p: PersonSummary): string {
  return (
    [
      nameText(p.name, p.email),
      p.headline,
      p.email,
      p.colleague ? "colleague" : null,
    ]
      .filter(Boolean)
      .join(" · ") + ` [id ${p.id}]`
  );
}

export function list(people: PersonSummary[], empty: string): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: people.length === 0 ? empty : people.map(summaryLine).join("\n"),
      },
    ],
    structuredContent: { people: people.map((p) => withGuess(p)) },
  };
}

/** One person from an id, or a name that fits exactly one person. Anything else is a question back. */
export async function onePerson(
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
    return {
      id: person.id,
      name: shownName(person.name, firstEmail(person))?.name ?? null,
    };
  }
  if (!name) throw new ToolInputError('Give "person_id" or "name"');
  const found = await store.searchPeople(scope, name, 10);
  if (found.length === 1 && found[0])
    return {
      id: found[0].id,
      name: shownName(found[0].name, found[0].email)?.name ?? null,
    };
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

export const PERSON_INPUT = {
  person_id: z
    .string()
    .optional()
    .describe("The id from search_people. Preferred."),
  name: z
    .string()
    .optional()
    .describe("A name, when there is no id. Must fit exactly one person."),
};

/** A message's id, for a client that can open the user's mail. */
export const mailRef = (mail: MailRef | undefined) =>
  mail ? ` [mail ${mail.id}]` : "";

/**
 * What to do with the messages an answer names. Ambit knows who and when, never what was said: that
 * is in the mail, which the client may be able to read.
 */
export function readTheMail(refs: readonly (MailRef | undefined)[]): string[] {
  const accounts = [...new Set(refs.flatMap((r) => (r ? [r.account] : [])))];
  if (accounts.length === 0) return [];
  return [
    "",
    `Ambit has only these subjects and dates. What was said, what is still open and whether it still holds are in the mail (${accounts.join(", ")}): if you can read it, open the ones that matter by their id, or by subject and date, before you answer.`,
  ];
}

export const plain = (
  line: string,
  structured?: Record<string, unknown>,
): ToolResult => ({
  content: [{ type: "text", text: line }],
  ...(structured ? { structuredContent: guessed(structured) } : {}),
});
