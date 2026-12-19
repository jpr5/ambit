import { beforeAll, describe, expect, test } from "bun:test";
import type { Scope } from "@ambit/core";
import { AmbitStore, openSqlite } from "@ambit/store";
import { handleLine, type ServerInfo } from "../src";

const info: ServerInfo = { name: "ambit", version: "0.0.0-test" };
const fixture = (path: string) =>
  Bun.file(new URL(`../../../fixtures/${path}`, import.meta.url)).text();

let ctx: { store: AmbitStore; scope: Scope };

beforeAll(async () => {
  const store = await AmbitStore.open(openSqlite(":memory:"));
  const scope = await store.localScope();
  for (const path of ["linkedin/connections-full.csv", "google/contacts-2024.csv", "vcard/apple-3.0.vcf"]) {
    await store.importFile(scope, { label: path, text: await fixture(path) });
  }
  ctx = { store, scope };
});

let nextId = 1;
async function call(method: string, params?: Record<string, unknown>) {
  const line = await handleLine(JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }), ctx, info);
  return JSON.parse(line ?? "null");
}

describe("the MCP handshake", () => {
  test("initialize agrees a protocol version and says what the server offers", async () => {
    const answer = await call("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(answer.result).toMatchObject({
      protocolVersion: "2025-06-18",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "ambit", version: "0.0.0-test" },
    });
    expect(answer.result.instructions).toContain("search_people");
  });

  test("an unknown protocol version gets the newest this server speaks", async () => {
    const answer = await call("initialize", { protocolVersion: "1999-01-01" });
    expect(answer.result.protocolVersion).toBe("2025-11-25");
  });

  test("notifications get no answer; ping gets an empty one", async () => {
    expect(await handleLine('{"jsonrpc":"2.0","method":"notifications/initialized"}', ctx, info)).toBeNull();
    expect((await call("ping")).result).toEqual({});
  });

  test("garbage and unknown methods get JSON-RPC errors", async () => {
    expect(JSON.parse((await handleLine("{nope", ctx, info)) ?? "")).toMatchObject({
      id: null,
      error: { code: -32700 },
    });
    expect((await call("resources/list")).error.code).toBe(-32601);
  });
});

describe("the tools", () => {
  test("every tool is listed, read-only, with a schema", async () => {
    const { result } = await call("tools/list");
    expect(result.tools.map((t: { name: string }) => t.name)).toEqual([
      "search_people",
      "get_person",
      "people_at_company",
      "network_summary",
    ]);
    for (const tool of result.tools) {
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(tool.inputSchema.type).toBe("object");
    }
  });

  test("search_people finds people and gives ids for get_person", async () => {
    const { result } = await call("tools/call", { name: "search_people", arguments: { query: "sam" } });
    expect(result.content[0].text).toMatch(
      /^Sam Rivera · VP Engineering at Example Robotics, Inc\. · sam@example\.org \[id [0-9a-f-]{36}\]$/,
    );
    expect(result.structuredContent.people).toHaveLength(1);
  });

  test("get_person by name tells the model everything, and where it came from", async () => {
    const { result } = await call("tools/call", { name: "get_person", arguments: { name: "Sam Rivera" } });
    const text: string = result.content[0].text;
    expect(text).toContain("Role: VP Engineering at Example Robotics, Inc.");
    expect(text).toContain("Email: sam@example.org, sam.rivera@example.net");
    expect(text).toContain("Birthday: 1985-03-03");
    expect(text).toContain("Family: spouse: Jordan Rivera");
    expect(text).toContain("Connected on LinkedIn: 03 Mar 2019");
    expect(text).toContain("Sources: linkedin/connections-full.csv (row 5); google/contacts-2024.csv (row 2); vcard/apple-3.0.vcf (card 1)");
  });

  test("a name that fits several people lists them instead of guessing", async () => {
    const { result } = await call("tools/call", { name: "get_person", arguments: { name: "example" } });
    expect(result.content[0].text).toStartWith('Several people match "example"');
  });

  test("people_at_company ignores legal suffixes", async () => {
    const { result } = await call("tools/call", {
      name: "people_at_company",
      arguments: { company: "Example Robotics Inc" },
    });
    expect(result.structuredContent.people.map((p: { name: string }) => p.name)).toEqual(["José Núñez", "Sam Rivera"]);
  });

  test("bad arguments are a protocol error; an unknown person is a tool error", async () => {
    expect((await call("tools/call", { name: "people_at_company", arguments: {} })).error).toMatchObject({
      code: -32602,
      message: '"company" is required',
    });
    expect((await call("tools/call", { name: "nope", arguments: {} })).error.code).toBe(-32602);
    const { result } = await call("tools/call", { name: "get_person", arguments: { person_id: "missing" } });
    expect(result.isError).toBe(true);
  });

  test("network_summary counts what is there", async () => {
    const { result } = await call("tools/call", { name: "network_summary", arguments: {} });
    expect(result.structuredContent).toMatchObject({ sources: 3 });
    expect(result.content[0].text).toMatch(/^\d+ people, \d+ compan(y|ies), \d+ facts?, from 3 imported sources\.$/);
  });
});
