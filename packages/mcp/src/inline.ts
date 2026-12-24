/**
 * Ambit inside the chat: the review, as an MCP App (the io.modelcontextprotocol/ui extension). One
 * tool shows it. Two more serve the view itself and are hidden from the model; deciding also needs a
 * ticket that only the view holds, so in a client that shows every tool to its model, the model
 * still cannot confirm anything for the user.
 */
import type { Scope } from "@ambit/core";
import type { FactAction } from "@ambit/store";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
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
    "Show the user what is waiting for their review, inside this chat, a person at a time: they confirm or remove each finding themselves. Use it when they ask to see, review or confirm what was found or captured, and after looking people up. Only they decide; do not list the findings again in text. If this client shows no view, use open_in_browser with page review.",
  inputSchema: z.strictObject({}),
  annotations: { title: "Review what was found", ...READ_ONLY },
  async call(_args, { store, scope }) {
    const people = await store.peopleToReview(scope);
    const findings = people.reduce((n, p) => n + p.items.length, 0);
    return plain(
      findings === 0
        ? "Nothing is waiting for review."
        : `Shown to the user in the chat, if this client can show views: ${findings} waiting, about ${people.length === 1 ? "1 person" : `${people.length} people`}. They decide there. If they see nothing, use open_in_browser with page review.`,
      { findings, about: people.length },
    );
  },
};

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
