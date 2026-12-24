/**
 * Ambit's MCP server, on the official TypeScript SDK: the protocol, version negotiation and input
 * checking are the SDK's; the tools and what they say are Ambit's. Nothing but protocol goes to
 * stdout; diagnostics go to stderr.
 */
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import {
  ToolInputError,
  type ToolContext,
  type ToolResult,
  TOOLS,
} from "./tools";
import { registerReview, VIEW_TOOLS, viewMeta } from "./inline";
import { NETWORK_PROMPTS } from "./network";
import { CATCH_UP } from "./via-claude";

const INSTRUCTIONS =
  "Ambit holds the user's own network of contacts: who they know, where those people work, how the user knows them, how often they are in touch, and facts such as birthdays. It adds to what you already have; it does not replace it. Ambit knows who and when, never what was said. So for a question about a person, a meeting or who could help, use both: find the people here, then, if you can read the user's mail and calendar, open the latest messages with the ones who matter (Ambit gives their ids) and answer from the two together, with what was agreed, what is still open, and whether that person is still the right one. Use search_people or people_at_company to find people, then get_person for one person's details and where each detail came from; strongest_relationships and reconnect_suggestions for who they are close to and who has gone quiet; people_in_place for a trip; find_introductions and mutual_contacts for who could introduce them; match_guest_list for an event; search_knowledge for who could help with something. When you look someone up on the web for the user, keep what you find with save_research, with its page. To fill in or refresh many people, take them from people_to_look_up a batch at a time: check_pages says what changed on the pages kept for someone, and read_page reads a public page. When the user tells you something about a person they know (a birthday, a child's name, a move, a new job), save it with remember_fact, quoting their words; when they say something is wrong, forget_fact. With remember_fact, save only what the user said, never your own guesses. What you save is held as captured until they confirm it. If you can read the user's Gmail, Google Calendar or Microsoft 365 through a connector, you can keep Ambit current: call mail_coverage, then pass who, when and subject (never bodies) to record_mail_and_meetings; the catch_up prompt has the steps. Everything here is the user's private data: use it to answer them, and do not share it elsewhere without being asked.";

export type ServerInfo = { name: string; version: string };

/** A tool's failure goes back to the model as a tool result, so it can correct itself or tell the user. */
function failure(e: unknown): ToolResult {
  const message = e instanceof Error ? e.message : String(e);
  return {
    content: [
      {
        type: "text",
        text:
          e instanceof ToolInputError
            ? message
            : `Ambit could not do that: ${message}`,
      },
    ],
    isError: true,
  };
}

/** An MCP server with every Ambit tool, answering for one person's network. */
export function createServer(ctx: ToolContext, info: ServerInfo): McpServer {
  const server = new McpServer(
    { name: info.name, title: "Ambit", version: info.version },
    { instructions: INSTRUCTIONS },
  );
  for (const tool of ctx.inlineReview ? [...TOOLS, ...VIEW_TOOLS] : TOOLS) {
    const meta = viewMeta(tool, ctx);
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
        ...(meta ? { _meta: meta } : {}),
      },
      async (args: Record<string, unknown>) => {
        try {
          return await tool.call(args, ctx);
        } catch (e) {
          return failure(e);
        }
      },
    );
  }
  registerReview(server, ctx);
  server.registerPrompt(
    "catch_up",
    {
      title: "Catch up from my mail and calendar",
      description:
        "Read the user's mail and calendar through your Gmail, Google Calendar or Microsoft 365 connector and give Ambit who, when and subject, so it knows who they are in touch with.",
    },
    () => ({
      messages: [
        {
          role: "user" as const,
          content: { type: "text" as const, text: CATCH_UP },
        },
      ],
    }),
  );
  for (const prompt of NETWORK_PROMPTS)
    server.registerPrompt(
      prompt.name,
      { title: prompt.title, description: prompt.description },
      () => ({
        messages: [
          {
            role: "user" as const,
            content: { type: "text" as const, text: prompt.text },
          },
        ],
      }),
    );
  return server;
}

/** Serve over stdin and stdout until stdin closes. */
export async function serveStdio(
  ctx: ToolContext,
  info: ServerInfo,
): Promise<void> {
  const server = createServer(ctx, info);
  const transport = new StdioServerTransport();
  const closed = new Promise<void>((resolve) => {
    transport.onclose = resolve;
  });
  await server.connect(transport);
  // The transport stops reading when stdin ends; close so the command can exit.
  process.stdin.once("end", () => void server.close());
  await closed;
}
