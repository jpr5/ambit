/**
 * The ambit command, run as a person runs it: a separate process, a real database file.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultDatabasePath } from "../src/paths";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));

function freshDb(): string {
  return join(mkdtempSync(join(tmpdir(), "ambit-cli-")), "ambit.db");
}

async function ambit(db: string, ...args: string[]) {
  const proc = Bun.spawn(["bun", MAIN, "--db", db, ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, code };
}

describe("ambit", () => {
  test("import, then ask: people, person, at", async () => {
    const db = freshDb();
    const imported = await ambit(
      db,
      "import",
      `${FIXTURES}linkedin/connections-full.csv`,
      `${FIXTURES}google/contacts-2024.csv`,
      `${FIXTURES}vcard/apple-3.0.vcf`,
    );
    expect(imported.code).toBe(0);
    expect(imported.stdout).toContain("connections-full.csv (linkedin, 3 records): 3 new, 0 matched people you already had.");
    expect(imported.stdout).toContain("apple-3.0.vcf (vcard, 3 records): 1 new, 2 matched people you already had.");

    const again = await ambit(db, "import", `${FIXTURES}vcard/apple-3.0.vcf`);
    expect(again.stdout).toContain("already imported");

    const people = await ambit(db, "people", "--json");
    expect(JSON.parse(people.stdout).map((p: { name: string }) => p.name)).toEqual([
      "Ada Park",
      "Chris Lee",
      "Front Desk",
      "José Núñez",
      "Sam Rivera",
    ]);

    const sam = await ambit(db, "person", "sam rivera");
    expect(sam.code).toBe(0);
    expect(sam.stdout).toContain("Role: VP Engineering at Example Robotics, Inc.");
    expect(sam.stdout).toContain("Note: Met at the robotics meetup.\n  Likes oat milk.");

    const at = await ambit(db, "at", "Example", "Robotics");
    expect(at.stdout.split("\n").filter(Boolean).map((line) => line.split(" · ")[0])).toEqual([
      "José Núñez",
      "Sam Rivera",
    ]);
  });

  test("merge by hand, see why, split again", async () => {
    const db = freshDb();
    await ambit(db, "import", `${FIXTURES}vcard/apple-3.0.vcf`);
    const people = JSON.parse((await ambit(db, "people", "--json")).stdout) as { id: string; name: string }[];
    const sam = people.find((p) => p.name === "Sam Rivera");
    const desk = people.find((p) => p.name === "Front Desk");
    if (!sam || !desk) throw new Error("expected both");
    const merged = await ambit(db, "merge", sam.id, desk.id);
    expect(merged.stdout).toMatch(/^Merged\. Undo with: ambit split [0-9a-f-]{36}\n$/);
    const listed = await ambit(db, "merges");
    expect(listed.stdout).toContain("Front Desk into Sam Rivera: merged by hand");
    const mergeId = merged.stdout.trim().split(" ").at(-1) ?? "";
    expect((await ambit(db, "split", mergeId)).code).toBe(0);
    expect((await ambit(db, "merges")).stdout).toBe("No merges.\n");
  });

  test("export, back up and restore", async () => {
    const db = freshDb();
    await ambit(db, "import", `${FIXTURES}vcard/apple-3.0.vcf`);
    const out = join(mkdtempSync(join(tmpdir(), "ambit-export-")), "everyone.vcf");
    expect((await ambit(db, "export", "--format", "vcard", "--out", out)).code).toBe(0);
    expect(await Bun.file(out).text()).toContain("FN:Sam Rivera\r\n");
    expect((await ambit(db, "export", "--format", "pdf")).code).toBe(2);

    const backup = await ambit(db, "backup");
    expect(backup.stdout).toMatch(/^Saved .*ambit-\d{4}-\d{2}-\d{2}\.db\.\n$/);
    const backupPath = backup.stdout.slice("Saved ".length).trim().replace(/\.$/, "");
    await ambit(db, "import", `${FIXTURES}outlook/contacts.csv`);
    expect(JSON.parse((await ambit(db, "people", "--json")).stdout)).toHaveLength(4);
    expect((await ambit(db, "restore", backupPath)).code).toBe(0);
    expect(JSON.parse((await ambit(db, "people", "--json")).stdout)).toHaveLength(3);
    expect(existsSync(`${db}.before-restore`)).toBe(true);
  });

  test("mistakes say what to do, with exit code 2", async () => {
    const db = freshDb();
    const unknown = await ambit(db, "frobnicate");
    expect(unknown).toMatchObject({ code: 2, stderr: 'ambit: Unknown command "frobnicate". See: ambit --help\n' });
    const notContacts = join(mkdtempSync(join(tmpdir(), "ambit-bad-")), "notes.csv");
    await Bun.write(notContacts, "name,phone\nSam,555\n");
    const refused = await ambit(db, "import", notContacts);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain("not a contact export Ambit can read");
  });

  test("ambit mcp speaks MCP over stdio to a client", async () => {
    const db = freshDb();
    await ambit(db, "import", `${FIXTURES}vcard/apple-3.0.vcf`);
    const proc = Bun.spawn(["bun", MAIN, "--db", db, "mcp"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const send = (message: object) => proc.stdin.write(`${JSON.stringify(message)}\n`);
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_person", arguments: { name: "ada" } } });
    await proc.stdin.end();
    const lines = (await new Response(proc.stdout).text()).trim().split("\n").map((l) => JSON.parse(l));
    expect(await proc.exited).toBe(0);
    expect(lines.map((l) => l.id)).toEqual([1, 2, 3]);
    expect(lines[0].result.serverInfo.name).toBe("ambit");
    expect(lines[1].result.tools).toHaveLength(4);
    expect(lines[2].result.content[0].text).toContain("Ada Park");
  });
});

describe("where the database lives", () => {
  test("AMBIT_DB wins; otherwise each system's app data folder", () => {
    expect(defaultDatabasePath({ AMBIT_DB: "/x/a.db" }, "linux", "/home/me")).toBe("/x/a.db");
    expect(defaultDatabasePath({}, "darwin", "/Users/me")).toBe(
      join("/Users/me", "Library", "Application Support", "Ambit", "ambit.db"),
    );
    expect(defaultDatabasePath({}, "linux", "/home/me")).toBe(join("/home/me", ".local", "share", "ambit", "ambit.db"));
    expect(defaultDatabasePath({ XDG_DATA_HOME: "/data" }, "linux", "/home/me")).toBe(join("/data", "ambit", "ambit.db"));
    expect(defaultDatabasePath({ APPDATA: "C:/Users/me/AppData/Roaming" }, "win32", "C:/Users/me")).toBe(
      join("C:/Users/me/AppData/Roaming", "Ambit", "ambit.db"),
    );
  });
});
