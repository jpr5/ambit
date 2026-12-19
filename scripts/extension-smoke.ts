/**
 * Start a built extension the way Claude Desktop does, from its manifest's command, and talk MCP to
 * it: the handshake, then one tool. Exits non-zero, saying why, if anything is off.
 *
 *   bun scripts/extension-smoke.ts darwin-arm64
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const target = process.argv[2];
if (!target) throw new Error("Name the platform, such as darwin-arm64");
const dir = resolve("dist", "extension", target);
const manifest = (await Bun.file(join(dir, "manifest.json")).json()) as {
  server: { mcp_config: { command: string; args: string[] } };
};
const command = manifest.server.mcp_config.command.replace("${__dirname}", dir);
const data = mkdtempSync(join(tmpdir(), "ambit-extension-"));
const db = join(data, "ambit.db");
const proc = Bun.spawn([command, ...manifest.server.mcp_config.args], {
  stdin: "pipe",
  stdout: "pipe",
  stderr: "inherit",
  env: { ...process.env, AMBIT_DB: db },
});
const send = (message: object) =>
  proc.stdin.write(`${JSON.stringify(message)}\n`);
send({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "claude-desktop", version: "smoke" },
  },
});
send({ jsonrpc: "2.0", method: "notifications/initialized" });
send({
  jsonrpc: "2.0",
  id: 2,
  method: "tools/call",
  params: { name: "network_summary", arguments: {} },
});
await proc.stdin.end();
const answers = (await new Response(proc.stdout).text())
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line))
  .sort((a, b) => a.id - b.id);
const exit = await proc.exited;
rmSync(data, { recursive: true, force: true, maxRetries: 5 });
const name = answers[0]?.result?.serverInfo?.name;
const summary = answers[1]?.result?.content?.[0]?.text;
if (exit !== 0 || name !== "ambit" || !String(summary).includes("0 people")) {
  console.error({ exit, answers });
  throw new Error(`${target}: the extension did not answer as Ambit`);
}
console.log(`${target}: ${command} answered MCP as ${name}: "${summary}"`);
