/**
 * Ambit inside the chat: the review, as an MCP App (the io.modelcontextprotocol/ui extension). One
 * tool shows it. Three more serve the view itself and are hidden from the model; deciding also needs a
 * ticket that only the view holds, so in a client that shows every tool to its model, the model
 * still cannot confirm anything for the user.
 *
 * Some chats never show a local server's view: Claude's, when they run in the cloud. For those the
 * client draws the review itself, from review_to_draw, and passes the user's choices to save_review.
 */
import type { Scope } from "@ambit/core";
import type { FactAction, ReviewItem } from "@ambit/store";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  nameText,
  plain,
  READ_ONLY,
  REMOVES,
  type Tool,
  type ToolContext,
  ToolInputError,
} from "./shared";

export const REVIEW_URI = "ui://ambit/review";
const MIME = "text/html;profile=mcp-app";

/** The same for every process that serves this network, and never told to the model. */
function ticket(scope: Scope): string {
  return new Bun.CryptoHasher("sha256")
    .update(`review/${scope.tenantId}/${scope.ownerId}`)
    .digest("hex");
}

export const SHOW_REVIEW: Tool = {
  name: "review_findings",
  title: "Review what was found",
  description:
    "Show the user what is waiting for their review, inside this chat, a person at a time: they confirm or remove each finding themselves. Use it when they ask to see, review or confirm what was found or captured, and after looking people up. Only they decide; do not list the findings again in text. In a Claude chat that runs in the cloud and reaches the computer through the desktop app, this view does not appear: use review_to_draw there, or if they say they see nothing.",
  inputSchema: z.strictObject({}),
  annotations: { title: "Review what was found", ...READ_ONLY },
  async call(_args, { store, scope }) {
    const people = await store.peopleToReview(scope);
    const findings = people.reduce((n, p) => n + p.items.length, 0);
    return plain(
      findings === 0
        ? "Nothing is waiting for review."
        : `Shown to the user in the chat, if this client can show views: ${findings} waiting, about ${people.length === 1 ? "1 person" : `${people.length} people`}. They decide there. If this chat runs in the cloud, or they see nothing, draw it with review_to_draw.`,
      { findings, about: people.length },
    );
  },
};

/** A finding's short name for one review: the end of its id, long enough to be the only one. */
function codes(items: readonly ReviewItem[]): Map<string, string> {
  const ids = items.map((i) => i.factId.replaceAll("-", ""));
  for (let length = 6; ; length++) {
    const short = ids.map((id) => id.slice(-length));
    if (length >= 32 || new Set(short).size === short.length)
      return new Map(short.map((code, i) => [code, items[i]?.factId ?? ""]));
  }
}

const CODES = z
  .array(z.string())
  .max(500)
  .optional()
  .describe("Codes from review_to_draw.");

/** For a client that draws the review itself. */
export const DRAWN_REVIEW: Tool[] = [
  {
    name: "review_to_draw",
    title: "Findings to draw for review",
    description:
      "The next people waiting for the user's review, closest first, for you to draw in the chat with your own tool for interactive visuals. Use it where the view of review_findings does not appear. Without such a tool, use open_in_browser with page review.",
    inputSchema: z.strictObject({
      people: z
        .number()
        .int()
        .min(1)
        .max(25)
        .optional()
        .describe("How many people. Default 10."),
      skip: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe(
          "People to pass over: those shown before and left undecided.",
        ),
    }),
    annotations: { title: "Findings to draw for review", ...READ_ONLY },
    async call(args, { store, scope }) {
      const all = await store.peopleToReview(scope);
      const skip = (args.skip as number | undefined) ?? 0;
      const people = all.slice(
        skip,
        skip + ((args.people as number | undefined) ?? 10),
      );
      if (people.length === 0)
        return plain(
          all.length === 0
            ? "Nothing is waiting for review."
            : "Nobody further down is waiting for review.",
          { waiting: all.length },
        );
      const byId = new Map(
        [...codes(all.flatMap((p) => p.items))].map(([code, id]) => [id, code]),
      );
      const findings = all.reduce((n, p) => n + p.items.length, 0);
      return plain(
        [
          `Waiting for review: ${findings}, about ${all.length === 1 ? "1 person" : `${all.length} people`}. Here are ${people.length}.`,
          "",
          ...people.flatMap(({ person, items }) => [
            [nameText(person.name, person.email), person.headline, person.email]
              .filter(Boolean)
              .join(" · "),
            ...items.map(
              (i) =>
                `  [${byId.get(i.factId)}] ${i.kind.replace("_", " ")}: ${i.value.replaceAll("\n", " ")}${i.asOf ? ` (${i.asOf})` : ""}${i.source.kind === "research" && i.source.ref ? ` ${i.source.ref}` : ""}${i.quote ? ` from "${i.quote}"` : ""}`,
            ),
          ]),
          "",
          "Draw these in the chat, everything a person's together: their name, each finding with a link to its page, one plain checkbox to confirm the person, one to put them off (Not now), and one on each finding to mark it wrong. Tick nothing yourself. One Save button sends the choices back as a message, by code, such as: Ambit review: confirm a1b2c3, d4e5f6; remove 0f9e8d; later 7c6b5a. A finding marked wrong is removed; the rest of a confirmed person is confirmed; for Not now send one code of that person's; anyone left alone stays waiting where they are. Then call save_review with exactly those codes.",
        ].join("\n"),
      );
    },
  },
  {
    name: "save_review",
    title: "Save the user's review",
    description:
      "Save what the user chose in a review you drew from review_to_draw. Only with the codes the user picked or named themselves: never decide for them, never confirm because something looks right. What they remove is not saved again; whoever they put off moves to the end of the review.",
    inputSchema: z.strictObject({
      confirm: CODES,
      remove: CODES,
      later: CODES.describe(
        "One code of each person to put off: they move to the end, with nothing decided.",
      ),
    }),
    annotations: { title: "Save the user's review", ...REMOVES },
    async call(args, { store, scope }) {
      const all = await store.peopleToReview(scope);
      const known = codes(all.flatMap((p) => p.items));
      const facts = (given: unknown) =>
        [...new Set((given as string[] | undefined) ?? [])].map((code) => {
          const id = known.get(code.trim().toLowerCase());
          if (!id)
            throw new ToolInputError(
              `Nothing waiting has the code ${code}, so nothing was saved. Call review_to_draw for what is waiting now`,
            );
          return id;
        });
      const confirm = facts(args.confirm);
      const remove = facts(args.remove);
      const putOff = new Set(facts(args.later));
      const later = all.filter((p) =>
        p.items.some((i) => putOff.has(i.factId)),
      );
      if (confirm.length + remove.length + later.length === 0)
        throw new ToolInputError("Give the codes the user chose");
      if (confirm.some((id) => remove.includes(id)))
        throw new ToolInputError(
          "A finding is in both lists, so nothing was saved. Ask the user which they meant",
        );
      if (confirm.length > 0)
        await store.reviewFacts(scope, confirm, "confirm");
      if (remove.length > 0) await store.reviewFacts(scope, remove, "remove");
      for (const { person } of later)
        await store.reviewLater(scope, person.id, true);
      const left = await store.peopleToReview(scope);
      return plain(
        `Saved: ${confirm.length} confirmed, ${remove.length} removed${later.length > 0 ? `, ${later.length === 1 ? "1 person" : `${later.length} people`} put off` : ""}. Still waiting: ${left.reduce((n, p) => n + p.items.length, 0)}, about ${left.length === 1 ? "1 person" : `${left.length} people`}.`,
        { confirmed: confirm.length, removed: remove.length },
      );
    },
  },
];

const checked = (args: Record<string, unknown>, scope: Scope) => {
  if (args.ticket !== ticket(scope))
    throw new ToolInputError(
      "Only the user decides, in Ambit's own view: show it with review_findings",
    );
};
const TICKET = z.string().describe("Held by Ambit's own view.");

/** For the view only. */
export const VIEW_TOOLS: Tool[] = [
  {
    name: "review_list",
    title: "Load the review",
    description: "For Ambit's own view in the chat. Use review_findings.",
    inputSchema: z.strictObject({ ticket: TICKET }),
    annotations: { title: "Load the review", ...READ_ONLY },
    async call(args, { store, scope }) {
      checked(args, scope);
      // A client may set a very long answer aside instead of handing it to the view.
      const people = (await store.peopleToReview(scope)).slice(0, 150);
      return plain("Loaded.", { people });
    },
  },
  {
    name: "review_decide",
    title: "Save the user's decision",
    description: "For Ambit's own view in the chat. Use review_findings.",
    inputSchema: z.strictObject({
      ticket: TICKET,
      fact_ids: z.array(z.string()).min(1),
      action: z.enum(["confirm", "remove", "restore", "reopen"]),
    }),
    annotations: { title: "Save the user's decision", ...REMOVES },
    async call(args, { store, scope }) {
      checked(args, scope);
      const done = await store.reviewFacts(
        scope,
        args.fact_ids as string[],
        args.action as FactAction,
      );
      return plain("Saved.", { done });
    },
  },
  {
    name: "review_later",
    title: "Put a person off",
    description: "For Ambit's own view in the chat. Use review_findings.",
    inputSchema: z.strictObject({
      ticket: TICKET,
      person_id: z.string(),
      later: z.boolean(),
    }),
    annotations: { title: "Put a person off", ...REMOVES },
    async call(args, { store, scope }) {
      checked(args, scope);
      const done = await store.reviewLater(
        scope,
        args.person_id as string,
        args.later as boolean,
      );
      return plain("Saved.", { done });
    },
  },
];

/** What a client needs to know about a tool's view. */
export function viewMeta(tool: Tool, ctx: ToolContext) {
  if (!ctx.inlineReview) return undefined;
  if (tool === SHOW_REVIEW)
    return {
      ui: { resourceUri: REVIEW_URI },
      // The name before the extension was settled; some clients still read it.
      "ui/resourceUri": REVIEW_URI,
    };
  return VIEW_TOOLS.includes(tool)
    ? { ui: { visibility: ["app"] } }
    : undefined;
}

/** The view itself, with its ticket put in as it is handed out. */
export function registerReview(server: McpServer, ctx: ToolContext): void {
  const { inlineReview, scope } = ctx;
  if (!inlineReview) return;
  server.registerResource(
    "Review what was found",
    REVIEW_URI,
    { description: "Ambit's review, shown in the chat.", mimeType: MIME },
    async () => ({
      contents: [
        {
          uri: REVIEW_URI,
          mimeType: MIME,
          text: (await inlineReview()).replace(
            'name="ambit-ticket" content=""',
            `name="ambit-ticket" content="${ticket(scope)}"`,
          ),
        },
      ],
    }),
  );
}
