/**
 * The ambit command, run as a person runs it: a separate process, a real database file.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultDatabasePath } from "../src/paths";

const MAIN = fileURLToPath(new URL("../src/bin.ts", import.meta.url));
const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs)
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ambit-cli-"));
  tempDirs.push(dir);
  return dir;
}

function freshDb(): string {
  return join(tempDir(), "ambit.db");
}

async function ambit(db: string, ...args: string[]) {
  const proc = Bun.spawn(["bun", MAIN, "--db", db, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, code };
}

describe("ambit", () => {
  test("remove shows who first, then removes them for good, backups too", async () => {
    const db = freshDb();
    const file = `${FIXTURES}linkedin/connections-full.csv`;
    await ambit(db, "import", file);
    await ambit(db, "backup");
    const [sam] = JSON.parse(
      (await ambit(db, "people", "Sam Rivera", "--json")).stdout,
    ) as { id: string }[];
    const id = sam?.id ?? "";
    const asked = await ambit(db, "remove", id);
    expect(asked.code).toBe(1);
    expect(asked.stdout).toContain("Sam Rivera");
    expect(asked.stdout).toContain("Nothing removed yet.");
    expect((await ambit(db, "remove", id, "nobody", "--yes")).code).toBe(2);
    expect((await ambit(db, "person", id)).code).toBe(0);
    const done = await ambit(db, "remove", id, "--yes", "--backups");
    expect(done.stdout).toContain("Removed 1 person.");
    expect(done.stdout).toContain("Also removed from 1 of 1 backups.");
    expect((await ambit(db, "people", "Sam Rivera")).stdout).not.toContain(id);
    expect((await ambit(db, "requests")).stdout).toContain("Nobody is here");
    expect((await ambit(db, "let-back", "nobody@example.com")).code).toBe(1);
  }, 30_000);

  test("in, find, link, mutual, intro, guests and export --tag", async () => {
    const db = freshDb();
    await ambit(db, "import", `${FIXTURES}linkedin/connections-full.csv`);
    const id = async (name: string) =>
      (
        JSON.parse((await ambit(db, "people", name, "--json")).stdout) as {
          id: string;
        }[]
      )[0]?.id ?? "";
    const [sam, ada] = [await id("Sam Rivera"), await id("Ada Park")];
    expect((await ambit(db, "in", "Santa Monica, LA")).stdout).toContain(
      "Nobody is on record as being in Santa Monica, LA.",
    );
    expect((await ambit(db, "find", "engineering")).stdout).toContain(
      "role: VP Engineering",
    );
    const linked = await ambit(db, "link", sam, ada, "climb", "together");
    expect(linked.code).toBe(0);
    expect((await ambit(db, "mutual", "Sam Rivera")).stdout).toContain(
      "climb together",
    );
    await ambit(db, "pin", ada, "60");
    expect((await ambit(db, "intro", "Example Robotics")).stdout).toContain(
      "to Sam Rivera: climb together",
    );
    const undo = linked.stdout.trim().split(" ").at(-1) ?? "";
    expect((await ambit(db, "unlink", undo)).code).toBe(0);
    expect((await ambit(db, "mutual", sam)).stdout).toContain(
      "Nothing on record",
    );

    expect((await ambit(db, "lookups", "--everyone")).stdout).toStartWith(
      "3 people in this group: 0 up to date, 3 to look up.",
    );
    expect((await ambit(db, "lookups", "--met", "soon")).code).toBe(2);

    const list = join(tempDir(), "guests.txt");
    await Bun.write(list, "Ada Park\nSomeone Else, Elsewhere\n");
    expect((await ambit(db, "guests", list)).stdout).toContain(
      "You may know 1 of the 2 on the list.",
    );
    await ambit(db, "tag", sam, "robots");
    const csv = await ambit(db, "export", "--format", "csv", "--tag", "robots");
    expect(csv.stdout).toContain("Sam Rivera");
    expect(csv.stdout).not.toContain("Ada Park");
  }, 30_000);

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
    expect(imported.stdout).toContain(
      "connections-full.csv (linkedin, 3 records): 3 new, 0 matched people you already had.",
    );
    expect(imported.stdout).toContain(
      "apple-3.0.vcf (vcard, 3 records): 1 new, 2 matched people you already had.",
    );

    const again = await ambit(db, "import", `${FIXTURES}vcard/apple-3.0.vcf`);
    expect(again.stdout).toContain("already imported");

    const people = await ambit(db, "people", "--json");
    expect(
      JSON.parse(people.stdout).map((p: { name: string }) => p.name),
    ).toEqual([
      "Ada Park",
      "Chris Lee",
      "Front Desk",
      "José Núñez",
      "Sam Rivera",
    ]);

    const sam = await ambit(db, "person", "sam rivera");
    expect(sam.code).toBe(0);
    expect(sam.stdout).toContain(
      "Role: VP Engineering at Example Robotics, Inc.",
    );
    expect(sam.stdout).toContain(
      "Note: Met at the robotics meetup.\n  Likes oat milk.",
    );

    const at = await ambit(db, "at", "Example", "Robotics");
    expect(
      at.stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split(" · ")[0]),
    ).toEqual(["José Núñez", "Sam Rivera"]);
  });

  test("merge by hand, see why, split again", async () => {
    const db = freshDb();
    await ambit(db, "import", `${FIXTURES}vcard/apple-3.0.vcf`);
    const people = JSON.parse((await ambit(db, "people", "--json")).stdout) as {
      id: string;
      name: string;
    }[];
    const sam = people.find((p) => p.name === "Sam Rivera");
    const desk = people.find((p) => p.name === "Front Desk");
    if (!sam || !desk) throw new Error("expected both");
    const merged = await ambit(db, "merge", sam.id, desk.id);
    expect(merged.stdout).toMatch(
      /^Merged\. Undo with: ambit split [0-9a-f-]{36}\n$/,
    );
    const listed = await ambit(db, "merges");
    expect(listed.stdout).toContain(
      "Front Desk into Sam Rivera: merged by hand",
    );
    const mergeId = merged.stdout.trim().split(" ").at(-1) ?? "";
    expect((await ambit(db, "split", mergeId)).code).toBe(0);
    expect((await ambit(db, "merges")).stdout).toBe("No merges.\n");
  });

  test("export, back up and restore", async () => {
    const db = freshDb();
    await ambit(db, "import", `${FIXTURES}vcard/apple-3.0.vcf`);
    const out = join(tempDir(), "everyone.vcf");
    expect(
      (await ambit(db, "export", "--format", "vcard", "--out", out)).code,
    ).toBe(0);
    expect(await Bun.file(out).text()).toContain("FN:Sam Rivera\r\n");
    expect((await ambit(db, "export", "--format", "pdf")).code).toBe(2);

    const backup = await ambit(db, "backup");
    expect(backup.stdout).toMatch(/^Saved .*ambit-\d{4}-\d{2}-\d{2}\.db\.\n$/);
    const backupPath = backup.stdout
      .slice("Saved ".length)
      .trim()
      .replace(/\.$/, "");
    await ambit(db, "import", `${FIXTURES}outlook/contacts.csv`);
    expect(
      JSON.parse((await ambit(db, "people", "--json")).stdout),
    ).toHaveLength(4);
    expect((await ambit(db, "restore", backupPath)).code).toBe(0);
    expect(
      JSON.parse((await ambit(db, "people", "--json")).stdout),
    ).toHaveLength(3);
    expect(existsSync(`${db}.before-restore`)).toBe(true);
  });

  test("mistakes say what to do, with exit code 2", async () => {
    const db = freshDb();
    const unknown = await ambit(db, "frobnicate");
    expect(unknown).toMatchObject({
      code: 2,
      stderr: 'ambit: Unknown command "frobnicate". See: ambit --help\n',
    });
    const notContacts = join(tempDir(), "notes.csv");
    await Bun.write(notContacts, "name,phone\nSam,555\n");
    const refused = await ambit(db, "import", notContacts);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain("not a contact export Ambit can read");
  });

  test("an AI client opens the review page, served while the client runs", async () => {
    const db = freshDb();
    await ambit(db, "import", `${FIXTURES}vcard/apple-3.0.vcf`);
    const proc = Bun.spawn(["bun", MAIN, "--db", db, "mcp"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, AMBIT_BROWSER: "none" },
    });
    const send = (message: object) =>
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const reader = proc.stdout.getReader();
    let buffer = "";
    const answer = async (id: number) => {
      for (;;) {
        const lines = buffer.split("\n");
        const line = lines.find((l) => l.includes(`"id":${id}`));
        if (line && lines.at(-1) !== line)
          return JSON.parse(line).result.content[0].text as string;
        const { value, done } = await reader.read();
        if (done) throw new Error("ambit mcp stopped");
        buffer += new TextDecoder().decode(value);
      }
    };
    const call = (id: number, name: string, args: object) => {
      send({ id, method: "tools/call", params: { name, arguments: args } });
      return answer(id);
    };
    send({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    });
    send({ method: "notifications/initialized" });
    await call(2, "remember_fact", {
      name: "Sam Rivera",
      kind: "preference",
      value: "Takes coffee black",
    });
    const said = await call(3, "open_in_browser", { page: "review" });
    expect(said).toContain("Waiting there: 1, about 1 person.");
    const link = new URL(said.match(/http:\S+/)?.[0] ?? "");
    expect(link.hostname).toBe("127.0.0.1");
    expect(link.pathname).toBe("/review");
    expect((await fetch(link)).headers.get("content-type")).toContain("html");
    const token = new URLSearchParams(link.hash.slice(1)).get("token") ?? "";
    const review = await fetch(new URL("/api/review", link), {
      headers: { "x-ambit-token": token },
    });
    expect(await review.json()).toMatchObject([
      {
        person: { name: "Sam Rivera" },
        items: [{ value: "Takes coffee black" }],
      },
    ]);
    // The same view again, at another page; a person needs an id that exists.
    const again = await call(4, "open_in_browser", { page: "people" });
    expect(again).toContain(`${link.origin}/#token=${token}`);
    expect(
      await call(5, "open_in_browser", { page: "person", person_id: "nobody" }),
    ).toContain("No person with id nobody");
    await proc.stdin.end();
    expect(await proc.exited).toBe(0);
    await expect(fetch(link)).rejects.toThrow();
  }, 30_000);

  test("ambit mcp speaks MCP over stdio to a client", async () => {
    const db = freshDb();
    await ambit(db, "import", `${FIXTURES}vcard/apple-3.0.vcf`);
    const proc = Bun.spawn(["bun", MAIN, "--db", db, "mcp"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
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
        clientInfo: { name: "test", version: "1" },
      },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    send({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "get_person", arguments: { name: "ada" } },
    });
    send({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "remember_fact",
        arguments: {
          name: "Sam Rivera",
          kind: "preference",
          value: "Takes coffee black",
          quote: "Sam drinks it black",
        },
      },
    });
    await proc.stdin.end();
    // Answers may come in any order, as JSON-RPC allows; a client matches them by id.
    const lines = (await new Response(proc.stdout).text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .sort((a, b) => a.id - b.id);
    expect(await proc.exited).toBe(0);
    expect(lines.map((l) => l.id)).toEqual([1, 2, 3, 4]);
    expect(lines[0].result.serverInfo.name).toBe("ambit");
    expect(
      lines[1].result.tools.map((t: { name: string }) => t.name),
    ).toContain("remember_fact");
    expect(lines[2].result.content[0].text).toContain("Ada Park");
    expect(lines[3].result.structuredContent).toMatchObject({ saved: true });

    // What the conversation captured waits for review on the command line, and each step undoes.
    const facts = await ambit(db, "facts", "--json");
    const [captured] = JSON.parse(facts.stdout);
    expect(captured).toMatchObject({
      personName: "Sam Rivera",
      value: "Takes coffee black",
      quote: "Sam drinks it black",
    });
    expect((await ambit(db, "remove-fact", captured.factId)).stdout).toContain(
      "restore-fact",
    );
    expect((await ambit(db, "person", "Sam Rivera")).stdout).not.toContain(
      "coffee",
    );
    expect((await ambit(db, "restore-fact", captured.factId)).code).toBe(0);
    expect((await ambit(db, "confirm-fact", captured.factId)).stdout).toBe(
      "Confirmed.\n",
    );
    expect((await ambit(db, "facts")).stdout).toBe("Nothing to review.\n");
    expect((await ambit(db, "person", "Sam Rivera")).stdout).toContain(
      "Preference: Takes coffee black\n",
    );
    expect((await ambit(db, "confirm-fact", "no-such-fact")).code).toBe(2);
  });

  test("tags, closeness and pins, by name", async () => {
    const db = freshDb();
    await ambit(db, "import", `${FIXTURES}vcard/apple-3.0.vcf`);
    expect((await ambit(db, "tag", "Sam Rivera", "Investor")).stdout).toBe(
      'Tagged Sam Rivera "Investor".\n',
    );
    expect((await ambit(db, "tags")).stdout).toBe("Investor (1)\n");
    expect((await ambit(db, "tags", "investor")).stdout).toStartWith(
      "Sam Rivera",
    );
    expect((await ambit(db, "closeness", "Sam Rivera", "never")).stdout).toBe(
      "Marked Sam Rivera never to suggest.\n",
    );
    expect((await ambit(db, "pin", "Sam Rivera", "80")).stdout).toBe(
      "Pinned at 80.\n",
    );
    const page = (await ambit(db, "person", "Sam Rivera")).stdout;
    expect(page).toContain("Tags: Investor");
    expect(page).toContain("Relationship: 80/100. Pinned at 80.");
    expect(page).toContain("Marked: do not suggest");
    expect(
      JSON.parse((await ambit(db, "top", "--json")).stdout)[0],
    ).toMatchObject({ name: "Sam Rivera", score: 80 });
    expect((await ambit(db, "pin", "Sam Rivera", "200")).code).toBe(2);
    expect((await ambit(db, "untag", "Sam Rivera", "investor")).stdout).toBe(
      'Took "investor" off.\n',
    );
  });

  test("meetings and briefs say plainly when no calendar is connected", async () => {
    const db = freshDb();
    expect((await ambit(db, "meetings")).stdout).toBe(
      "No meetings with anyone else in the next 7 days.\n",
    );
    expect((await ambit(db, "brief")).stdout).toBe(
      "No meetings with anyone else in the next 30 days.\n",
    );
    expect((await ambit(db, "brief", "nope")).code).toBe(2);
    expect((await ambit(db, "meetings", "99")).code).toBe(2);
  });

  test("connecting Google needs the person's own OAuth client, and says how to get one", async () => {
    const db = freshDb();
    const bare = await ambit(db, "connect", "google");
    expect(bare.code).toBe(2);
    expect(bare.stderr).toContain("--client-file");
    const wrong = join(tempDir(), "client.json");
    await Bun.write(wrong, JSON.stringify({ something: "else" }));
    const refused = await ambit(
      db,
      "connect",
      "google",
      "--client-file",
      wrong,
    );
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain('"Desktop app"');
    expect((await ambit(db, "connections")).stdout).toBe(
      "Nothing connected. Start with: ambit connect google, or ambit connect microsoft\n",
    );
    expect((await ambit(db, "sync")).code).toBe(2);
    const microsoft = await ambit(db, "connect", "microsoft");
    expect(microsoft.code).toBe(2);
    expect(microsoft.stderr).toContain("Entra app");
    expect((await ambit(db, "connect", "yahoo")).code).toBe(2);
  });
});

describe("where the database lives", () => {
  test("AMBIT_DB wins; otherwise each system's app data folder", () => {
    expect(
      defaultDatabasePath({ AMBIT_DB: "/x/a.db" }, "linux", "/home/me"),
    ).toBe("/x/a.db");
    expect(defaultDatabasePath({}, "darwin", "/Users/me")).toBe(
      join("/Users/me", "Library", "Application Support", "Ambit", "ambit.db"),
    );
    expect(defaultDatabasePath({}, "linux", "/home/me")).toBe(
      join("/home/me", ".local", "share", "ambit", "ambit.db"),
    );
    expect(
      defaultDatabasePath({ XDG_DATA_HOME: "/data" }, "linux", "/home/me"),
    ).toBe(join("/data", "ambit", "ambit.db"));
    expect(
      defaultDatabasePath(
        { APPDATA: "C:/Users/me/AppData/Roaming" },
        "win32",
        "C:/Users/me",
      ),
    ).toBe(join("C:/Users/me/AppData/Roaming", "Ambit", "ambit.db"));
  });
});
