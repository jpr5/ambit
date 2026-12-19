/**
 * The Model Context Protocol, server side, over stdio: JSON-RPC 2.0 messages, one per line.
 *
 * Covers what a tools-only server needs: `initialize`, `ping`, `tools/list` and `tools/call`.
 * Messages without an id are notifications and get no answer. Nothing but protocol goes to stdout;
 * diagnostics go to stderr.
 */
import { ToolInputError, type ToolContext, TOOLS } from "./tools";

/** Protocol versions this server speaks, newest first. */
export const PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

const INSTRUCTIONS =
  "Ambit holds the user's own network of contacts: who they know, where those people work, how the user knows them, how often they are in touch, and facts such as birthdays. Use search_people or people_at_company to find people, then get_person for one person's details and where each detail came from; strongest_relationships and reconnect_suggestions for who they are close to and who has gone quiet. When the user tells you something about a person they know (a birthday, a child's name, a move, a new job), save it with remember_fact, quoting their words; when they say something is wrong, forget_fact. Save only what the user said, never your own guesses. What you save is held as captured until they confirm it. Everything here is the user's private data: use it to answer them, and do not share it elsewhere without being asked.";

type JsonRpcId = string | number;
type Request = {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
};
type Response =
  | { jsonrpc: "2.0"; id: JsonRpcId | null; result: unknown }
  | {
      jsonrpc: "2.0";
      id: JsonRpcId | null;
      error: { code: number; message: string };
    };

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

function error(id: JsonRpcId | null, code: number, message: string): Response {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export type ServerInfo = { name: string; version: string };

/** Answers one decoded message, or null for a notification. */
export async function handleMessage(
  message: unknown,
  ctx: ToolContext,
  info: ServerInfo,
): Promise<Response | null> {
  if (
    typeof message !== "object" ||
    message === null ||
    (message as Request).jsonrpc !== "2.0"
  ) {
    return error(null, INVALID_REQUEST, "Not a JSON-RPC 2.0 message");
  }
  const request = message as Request;
  if (typeof request.method !== "string") {
    return "id" in request
      ? error(request.id ?? null, INVALID_REQUEST, "No method")
      : null;
  }
  if (request.id === undefined) return null; // a notification: initialized, cancelled, ...
  const { id } = request;
  const params = request.params ?? {};

  switch (request.method) {
    case "initialize": {
      const asked =
        typeof params.protocolVersion === "string"
          ? params.protocolVersion
          : "";
      const protocolVersion = (PROTOCOL_VERSIONS as readonly string[]).includes(
        asked,
      )
        ? asked
        : PROTOCOL_VERSIONS[0];
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: {
            name: info.name,
            title: "Ambit",
            version: info.version,
          },
          instructions: INSTRUCTIONS,
        },
      };
    }
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: TOOLS.map(
            ({ name, title, description, inputSchema, annotations }) => ({
              name,
              title,
              description,
              inputSchema,
              annotations,
            }),
          ),
        },
      };
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool)
        return error(
          id,
          INVALID_PARAMS,
          `Unknown tool: ${String(params.name)}`,
        );
      const args =
        typeof params.arguments === "object" && params.arguments !== null
          ? (params.arguments as Record<string, unknown>)
          : {};
      try {
        return { jsonrpc: "2.0", id, result: await tool.call(args, ctx) };
      } catch (e) {
        if (e instanceof ToolInputError)
          return error(id, INVALID_PARAMS, e.message);
        // A failure inside the tool is reported to the model as a tool result, so it can recover.
        const message = e instanceof Error ? e.message : String(e);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              { type: "text", text: `Ambit could not do that: ${message}` },
            ],
            isError: true,
          },
        };
      }
    }
    default:
      return error(id, METHOD_NOT_FOUND, `Unknown method: ${request.method}`);
  }
}

/** Decode one line and answer it. Batches (arrays) are answered element by element. */
export async function handleLine(
  line: string,
  ctx: ToolContext,
  info: ServerInfo,
): Promise<string | null> {
  let decoded: unknown;
  try {
    decoded = JSON.parse(line);
  } catch {
    return JSON.stringify(error(null, PARSE_ERROR, "Not valid JSON"));
  }
  if (Array.isArray(decoded)) {
    const answers = (
      await Promise.all(decoded.map((m) => handleMessage(m, ctx, info)))
    ).filter((a): a is Response => a !== null);
    return answers.length > 0 ? JSON.stringify(answers) : null;
  }
  const answer = await handleMessage(decoded, ctx, info);
  return answer ? JSON.stringify(answer) : null;
}

/** Serve on stdin and stdout until stdin closes. Messages are answered in the order they arrive. */
export async function serveStdio(
  ctx: ToolContext,
  info: ServerInfo,
): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of Bun.stdin.stream()) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line !== "") {
        const answer = await handleLine(line, ctx, info);
        if (answer) process.stdout.write(`${answer}\n`);
      }
      newline = buffer.indexOf("\n");
    }
  }
}
