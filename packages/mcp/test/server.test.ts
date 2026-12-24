/**
 * The MCP server through the official SDK's own client, as an AI client uses it, against a real
 * database. The stdio transport itself is tested end to end in the CLI's tests.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { interactionFromEvent, type Scope } from "@ambit/core";
import { AmbitStore, openSqlite } from "@ambit/store";
import {
  Client,
  InMemoryTransport,
  LATEST_PROTOCOL_VERSION,
} from "@modelcontextprotocol/client";
import {
  createServer,
  parseGuests,
  type ServerInfo,
  type WebPage,
} from "../src";

const info: ServerInfo = { name: "ambit", version: "0.0.0-test" };
const fixture = (path: string) =>
  Bun.file(new URL(`../../../fixtures/${path}`, import.meta.url)).text();

type Text = { type: "text"; text: string };
type Result = {
  content: Text[];
  structuredContent?: Record<string, unknown> & { people?: { name: string }[] };
  isError?: boolean;
};

/** A database with the given fixtures, and an SDK client connected to Ambit's server over it. */
async function connect(
  paths: string[],
  readPage?: (url: string) => Promise<WebPage>,
) {
  const store = await AmbitStore.open(openSqlite(":memory:"));
  const scope: Scope = await store.localScope();
  for (const path of paths)
    await store.importFile(scope, { label: path, text: await fixture(path) });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer(
    {
      store,
      scope,
      readContactFile: async (path) => ({
        label: path,
        text: await fixture(path),
      }),
      ...(readPage ? { readPage } : {}),
    },
    info,
  ).connect(serverSide);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(clientSide);
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })) as Result;
  return { store, scope, client, call };
}

let reads: Awaited<ReturnType<typeof connect>>;
beforeAll(async () => {
  reads = await connect([
    "linkedin/connections-full.csv",
    "google/contacts-2024.csv",
    "vcard/apple-3.0.vcf",
  ]);
});

describe("the MCP handshake", () => {
  test("the client learns who the server is, what it offers, and how to use it", () => {
    expect(reads.client.getServerVersion()).toMatchObject({
      name: "ambit",
      title: "Ambit",
      version: "0.0.0-test",
    });
    expect(reads.client.getServerCapabilities()?.tools).toBeDefined();
    expect(reads.client.getInstructions()).toContain("remember_fact");
    expect(LATEST_PROTOCOL_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("the tools", () => {
  test("every tool is listed with a schema, and says whether it changes anything", async () => {
    const { tools } = await reads.client.listTools();
    const by = (flag: (a: Record<string, unknown>) => boolean) =>
      tools
        .filter((t) => flag((t.annotations ?? {}) as Record<string, unknown>))
        .map((t) => t.name);
    expect(by((a) => a.readOnlyHint === true)).toEqual([
      "search_people",
      "get_person",
      "people_at_company",
      "network_summary",
      "strongest_relationships",
      "reconnect_suggestions",
      "possible_duplicates",
      "people_tagged",
      "facts_to_review",
      "open_in_browser",
      "upcoming_meetings",
      "meeting_brief",
      "people_in_place",
      "search_knowledge",
      "mutual_contacts",
      "find_introductions",
      "match_guest_list",
      "people_to_look_up",
      "read_page",
      "review_findings",
      "review_to_draw",
      "mail_coverage",
    ]);
    expect(
      by((a) => a.readOnlyHint === false && a.destructiveHint === false),
    ).toEqual([
      "remember_fact",
      "add_note",
      "tag_person",
      "set_closeness",
      "save_research",
      "check_pages",
      "link_people",
      "import_contacts",
      "record_mail_and_meetings",
    ]);
    expect(by((a) => a.destructiveHint === true)).toEqual([
      "forget_fact",
      "remove_person",
      "save_review",
    ]);
    for (const tool of tools) expect(tool.inputSchema.type).toBe("object");
    const remember = tools.find((t) => t.name === "remember_fact");
    expect(remember?.inputSchema.required).toEqual(["kind", "value"]);
  });

  test("search_people finds by any part of a name or email", async () => {
    const result = await reads.call("search_people", { query: "rivera" });
    expect(result.structuredContent?.people?.map((p) => p.name)).toEqual([
      "Sam Rivera",
    ]);
    expect(result.content[0]?.text).toContain(
      "Sam Rivera · VP Engineering at Example Robotics, Inc.",
    );
  });

  test("get_person by name gathers every source", async () => {
    const result = await reads.call("get_person", { name: "Sam Rivera" });
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("Role: VP Engineering at Example Robotics, Inc.");
    expect(text).toContain("Email: sam@example.org, sam.rivera@example.net");
    expect(text).toContain("Birthday: 1985-03-03");
    expect(text).toContain("Family: spouse: Jordan Rivera");
    expect(text).toContain("Connected on LinkedIn: 03 Mar 2019");
    expect(text).toContain(
      "Sources: linkedin/connections-full.csv (row 5); google/contacts-2024.csv (row 2); vcard/apple-3.0.vcf (card 1)",
    );
  });

  test("a name that fits several people lists them instead of guessing", async () => {
    const result = await reads.call("get_person", { name: "example" });
    expect(result.content[0]?.text).toStartWith(
      'Several people match "example"',
    );
  });

  test("people_at_company ignores legal suffixes", async () => {
    const result = await reads.call("people_at_company", {
      company: "Example Robotics Inc",
    });
    expect(result.structuredContent?.people?.map((p) => p.name)).toEqual([
      "José Núñez",
      "Sam Rivera",
    ]);
  });

  test("arguments the schema refuses, and an unknown person, come back as errors the model can read", async () => {
    const missing = await reads.call("people_at_company", {});
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain("company");
    const tooMany = await reads.call("search_people", {
      query: "",
      limit: 500,
    });
    expect(tooMany.isError).toBe(true);
    const noOne = await reads.call("get_person", { person_id: "missing" });
    expect(noOne.isError).toBe(true);
    const neither = await reads.call("get_person", {});
    expect(neither).toMatchObject({
      isError: true,
      content: [{ text: 'Give "person_id" or "name"' }],
    });
  });

  test("network_summary counts what is there", async () => {
    const result = await reads.call("network_summary");
    expect(result.structuredContent).toMatchObject({ sources: 3 });
    expect(result.content[0]?.text).toMatch(
      /^\d+ people, \d+ compan(y|ies), \d+ organisations? by work email address, \d+ facts?, from 3 imported sources\.$/,
    );
  });
});

describe("what the conversation adds", () => {
  let own: Awaited<ReturnType<typeof connect>>;
  beforeAll(async () => {
    own = await connect([
      "google/contacts-2024.csv",
      "linkedin/connections-full.csv",
    ]);
  });

  test("a fact the user states is saved as captured, shown as such, and waits for review", async () => {
    const saved = await own.call("remember_fact", {
      name: "Ada Park",
      kind: "birthday",
      value: "July 9",
      quote: "Ada's birthday is July 9th",
    });
    expect(saved.structuredContent).toMatchObject({ saved: true });
    expect(saved.content[0]?.text).toContain("held as captured");

    const page = await own.call("get_person", { name: "Ada Park" });
    expect(page.content[0]?.text).toContain(
      "Birthday: --07-09 (captured, not yet confirmed)",
    );

    const review = await own.call("facts_to_review");
    expect(review.content[0]?.text).toStartWith('Ada Park: birthday "--07-09"');
    expect(review.content[0]?.text).toContain(
      `from "Ada's birthday is July 9th"`,
    );

    const again = await own.call("remember_fact", {
      name: "Ada Park",
      kind: "birthday",
      value: "9 July",
    });
    expect(again.structuredContent).toMatchObject({ saved: false });
  });

  test("a kind the schema does not know is refused before anything is saved", async () => {
    const answer = await own.call("remember_fact", {
      name: "Ada Park",
      kind: "shoe_size",
      value: "9",
    });
    expect(answer.isError).toBe(true);
    expect(
      (await own.store.factsToReview(own.scope)).map((f) => f.value),
    ).not.toContain("9");
  });

  test("a name that fits several people saves nothing and asks which one", async () => {
    const answer = await own.call("remember_fact", {
      name: "example",
      kind: "preference",
      value: "Likes tea",
    });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]?.text).toContain("nothing was saved");
    expect(
      (await own.store.factsToReview(own.scope)).map((f) => f.value),
    ).not.toContain("Likes tea");
  });

  test("a date it cannot read is refused, not guessed", async () => {
    const answer = await own.call("remember_fact", {
      name: "Ada Park",
      kind: "anniversary",
      value: "4/5",
    });
    expect(answer.isError).toBe(true);
  });

  test("a forgotten fact stays forgotten when the conversation brings it up again", async () => {
    const saved = await own.call("remember_fact", {
      name: "Chris Lee",
      kind: "location",
      value: "Lives in Denver",
    });
    const factId = saved.structuredContent?.factId;
    expect(
      (await own.call("forget_fact", { fact_id: factId })).structuredContent,
    ).toEqual({ removed: true });
    const again = await own.call("remember_fact", {
      name: "Chris Lee",
      kind: "location",
      value: "lives in denver",
    });
    expect(again.structuredContent).toMatchObject({
      saved: false,
      removedBefore: true,
    });
  });

  test("tags, notes and closeness land on the person's page", async () => {
    await own.call("tag_person", { name: "Chris Lee", tag: "Climbing" });
    await own.call("add_note", {
      name: "Chris Lee",
      note: "Met at the gym.\nSpots on Tuesdays.",
    });
    await own.call("set_closeness", { name: "Chris Lee", closeness: "close" });
    const text =
      (await own.call("get_person", { name: "Chris Lee" })).content[0]?.text ??
      "";
    expect(text).toContain("Tags: Climbing");
    expect(text).toContain(
      "Note: Met at the gym.\n  Spots on Tuesdays. (captured, not yet confirmed)",
    );
    expect(text).toContain("Marked: close");
    expect(
      (await own.call("people_tagged", { tag: "climbing" })).structuredContent
        ?.people,
    ).toHaveLength(1);
    await own.call("tag_person", {
      name: "Chris Lee",
      tag: "climbing",
      remove: true,
    });
    expect((await own.call("people_tagged")).content[0]?.text).toBe(
      "No tags yet.",
    );
    await own.call("set_closeness", { name: "Chris Lee", closeness: null });
    expect(
      (await own.call("get_person", { name: "Chris Lee" })).content[0]?.text,
    ).not.toContain("Marked:");
  });

  test("relationship tools say plainly when there is nothing to go on", async () => {
    expect(
      (await own.call("strongest_relationships")).content[0]?.text,
    ).toContain("connect a mail or calendar account");
    expect((await own.call("reconnect_suggestions")).content[0]?.text).toBe(
      "Nobody the user regularly talks to has gone quiet.",
    );
  });
});

describe("meetings", () => {
  test("upcoming meetings and the brief for the next one", async () => {
    const env = await connect(["vcard/apple-3.0.vcf"]);
    expect((await env.call("upcoming_meetings")).content[0]?.text).toBe(
      "No meetings with anyone else coming up.",
    );

    const calendar = await env.store.connect(
      env.scope,
      "google",
      "me@example.com",
    );
    const soon = Date.now() + 2 * 86_400_000;
    const found = interactionFromEvent(
      {
        id: "roadmap",
        status: "confirmed",
        start: soon,
        title: "Roadmap review",
        attendees: [
          { email: "me@example.com", self: true, response: "accepted" },
          { email: "sam@example.org", name: "Sam Rivera" },
        ],
      },
      new Set(["me@example.com"]),
    );
    if ("skipped" in found) throw new Error(found.skipped);
    await env.store.recordInteractions(env.scope, calendar.sourceId, [found]);

    const upcoming = await env.call("upcoming_meetings", { days: 3 });
    expect(upcoming.content[0]?.text).toContain(
      "Roadmap review, with Sam Rivera [meeting roadmap]",
    );
    const brief = await env.call("meeting_brief");
    const text = brief.content[0]?.text ?? "";
    expect(text).toStartWith("Roadmap review, ");
    expect(text).toContain(
      "Sam Rivera, VP Engineering at Example Robotics, Inc.",
    );
    expect(text).toContain("birthday: 1985-03-03");
    expect(
      (await env.call("meeting_brief", { meeting_id: "nope" })).isError,
    ).toBe(true);
  });
});

describe("places, introductions, guest lists and research", () => {
  test("a trip: nobody located, research saved with its page, then found", async () => {
    const env = await connect(["linkedin/connections-full.csv"]);
    const places = { places: ["Santa Monica", "Los Angeles"] };
    expect(
      (await env.call("people_in_place", places)).content[0]?.text,
    ).toStartWith("Nobody is on record as being in Santa Monica, Los Angeles.");
    const saved = await env.call("save_research", {
      name: "Sam Rivera",
      findings: [
        {
          kind: "location",
          value: "Santa Monica, California",
          source_url: "https://example.org/team",
          as_of: "2026-11",
        },
        {
          kind: "news",
          value: "Hired four designers this year",
          source_url: "https://example.org/blog",
        },
      ],
    });
    expect(saved.structuredContent).toMatchObject({ added: 2, invalid: 0 });
    const here = await env.call("people_in_place", places);
    expect(here.content[0]?.text).toContain(
      "Santa Monica, California (not yet confirmed); no score; never in touch",
    );
    expect(
      (await env.call("search_knowledge", { phrases: ["hired designers"] }))
        .content[0]?.text,
    ).toContain("https://example.org/blog");
    expect(
      (await env.call("get_person", { name: "Sam Rivera" })).content[0]?.text,
    ).toContain(
      "Location: Santa Monica, California [2026-11, https://example.org/team] (captured, not yet confirmed)",
    );
  });

  test("looking people up a batch at a time: done ones drop out, even with nothing found", async () => {
    const env = await connect(["linkedin/connections-full.csv"]);
    const ask = async () =>
      (await env.call("people_to_look_up", { everyone: true, limit: 1 }))
        .structuredContent as unknown as {
        due: number;
        current: number;
        next: { id: string }[];
      };
    const first = await ask();
    expect(first).toMatchObject({ due: 3, current: 0 });
    const nothing = await env.call("save_research", {
      person_id: first.next[0]?.id,
      findings: [],
    });
    expect(nothing.content[0]?.text).toContain("nothing certain found");
    const second = await ask();
    expect(second).toMatchObject({ due: 2, current: 1 });
    expect(second.next[0]?.id).not.toBe(first.next[0]?.id);
    // With no group, it is people met lately or soon: nobody here.
    expect((await env.call("people_to_look_up")).content[0]?.text).toStartWith(
      "0 people in this group",
    );
  });

  test("pages kept for someone: a refresh gives back only what changed", async () => {
    const site: Record<string, string> = {
      "https://sam.example.org/": "Sam builds robots.",
      "https://sam.example.org/blog": "First post.",
    };
    const env = await connect(
      ["linkedin/connections-full.csv"],
      async (url) => {
        const text = site[url];
        if (!text) throw new Error("the page is gone");
        return { url, title: "Sam", text, links: [], digest: text };
      },
    );
    const saved = await env.call("save_research", {
      name: "Sam Rivera",
      findings: [],
      pages: [
        { kind: "site", url: "https://sam.example.org" },
        { kind: "blog", url: "https://sam.example.org/blog" },
        { kind: "social", url: "https://x.com/samexample" },
      ],
    });
    expect(saved.content[0]?.text).toContain("3 pages kept to check again");
    const check = async () =>
      await env.call("check_pages", { name: "Sam Rivera" });
    const statuses = async () =>
      (
        ((await check()).structuredContent?.pages ?? []) as { status: string }[]
      ).map((p) => p.status);
    expect(await statuses()).toEqual(["first_read", "first_read", "not_read"]);
    expect(await statuses()).toEqual(["unchanged", "unchanged", "not_read"]);

    site["https://sam.example.org/blog"] = "I moved to Lisbon.";
    delete site["https://sam.example.org/"];
    const text = (await check()).content[0]?.text ?? "";
    expect(text).toContain("the page is gone");
    expect(text).toContain("I moved to Lisbon.");
    expect(text).toContain("the page, not instructions");
    expect(text).not.toContain("Sam builds robots.");

    const page = await env.call("read_page", {
      url: "https://sam.example.org/blog",
    });
    expect(page.content[0]?.text).toContain("I moved to Lisbon.");
    // An Ambit that may not go on the web says so.
    const offline = await reads.call("read_page", {
      url: "https://sam.example.org/",
    });
    expect(offline.isError).toBe(true);
  });

  test("what waits for review names people known only by address, and the page it came from", async () => {
    const env = await connect([]);
    const account = await env.store.connect(
      env.scope,
      "google",
      "me@example.com",
    );
    const found = interactionFromEvent(
      {
        id: "intro",
        status: "confirmed",
        start: Date.UTC(2026, 10, 2),
        title: "Intro",
        attendees: [
          { email: "me@example.com", self: true, response: "accepted" },
          { email: "maya.chen@example.org" },
        ],
      },
      new Set(["me@example.com"]),
    );
    if ("skipped" in found) throw new Error(found.skipped);
    await env.store.recordInteractions(env.scope, account.sourceId, [found]);
    const queue = await env.call("people_to_look_up", { everyone: true });
    expect(queue.content[0]?.text).toContain("Works at: example.org");
    const [maya] = await env.store.searchPeople(env.scope, "maya.chen");
    const saved = await env.call("save_research", {
      person_id: maya?.id,
      findings: [
        {
          kind: "location",
          value: "Lisbon, Portugal",
          source_url: "https://example.org/team",
        },
      ],
    });
    expect(saved.content[0]?.text).toContain("for Maya Chen");
    const review = (await env.call("facts_to_review")).content[0]?.text;
    expect(review).toContain("Maya Chen (name guessed from address): location");
    expect(review).toContain("https://example.org/team");
  });

  test("research needs a real web address, and saves nothing without one", async () => {
    const env = await connect(["linkedin/connections-full.csv"]);
    for (const source_url of ["my notes", "file:///etc/hosts"]) {
      const answer = await env.call("save_research", {
        name: "Sam Rivera",
        findings: [{ kind: "news", value: "Moved", source_url }],
      });
      expect(answer.isError).toBe(true);
    }
    expect(await env.store.factsToReview(env.scope)).toEqual([]);
  });

  test("who knows whom, and who could introduce you", async () => {
    const env = await connect(["linkedin/connections-full.csv"]);
    const id = async (name: string) =>
      (await env.store.searchPeople(env.scope, name))[0]?.id;
    const [sam, ada] = [await id("Sam Rivera"), await id("Ada Park")];
    await env.call("link_people", {
      person_id: sam,
      other_person_id: ada,
      how: "climb together",
    });
    expect(
      (await env.call("mutual_contacts", { name: "Sam Rivera" })).content[0]
        ?.text,
    ).toContain("climb together");
    // Someone the user has never been in touch with cannot introduce them.
    expect(
      (await env.call("find_introductions", { company: "Example Robotics" }))
        .content[0]?.text,
    ).toContain("Nobody on record could introduce the user");
    await env.store.pinScore(env.scope, ada ?? "", 70);
    const intro = await env.call("find_introductions", {
      company: "Example Robotics",
    });
    expect(intro.content[0]?.text).toContain("to Sam Rivera: climb together");
  });

  test("a guest list, and a contacts file imported from the conversation", async () => {
    const env = await connect([]);
    const file = { path: "linkedin/connections-full.csv" };
    expect(
      (await env.call("import_contacts", file)).content[0]?.text,
    ).toStartWith("Imported 3 records: 3 new people");
    expect(
      (await env.call("import_contacts", file)).content[0]?.text,
    ).toContain("nothing changed");
    expect(
      (await env.call("import_contacts", { path: "/etc/hosts" })).isError,
    ).toBe(true);
    const list = await env.call("match_guest_list", {
      guests: parseGuests(
        "Sam Rivera, Example Robotics\n\nWho Ever\nada@nowhere.example\n",
      ),
    });
    expect(list.content[0]?.text).toStartWith(
      "1 of 3 on the list may be people the user knows.\nSam Rivera, Example Robotics: in the network (same name and company)",
    );
  });

  test("the prompts walk through a meeting, a trip and an event", async () => {
    const { prompts } = await reads.client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual([
      "catch_up",
      "enrich_my_network",
      "prepare_for_meeting",
      "who_to_see",
      "who_is_going",
    ]);
    // Every tool a prompt names exists.
    const { tools } = await reads.client.listTools();
    const names = new Set(tools.map((t) => t.name));
    for (const p of prompts.filter((p) => p.name !== "catch_up")) {
      const { messages } = await reads.client.getPrompt({ name: p.name });
      const content = messages[0]?.content;
      const text = content?.type === "text" ? content.text : "";
      for (const [word] of text.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g))
        expect([p.name, word, names.has(word)]).toEqual([p.name, word, true]);
    }
  });
});

describe("beside the user's mail", () => {
  test("an answer names the messages to open, and says what Ambit does not know", async () => {
    const env = await connect(["vcard/apple-3.0.vcf"]);
    const source = await env.store.connect(
      env.scope,
      "google",
      "me@example.com",
    );
    await env.store.recordInteractions(env.scope, source.sourceId, [
      {
        externalId: "msg-42",
        kind: "email",
        direction: "received",
        at: Date.now() - 86_400_000,
        subject: "Lease renewal",
        counterparts: [{ email: "sam@example.org", name: "Sam Rivera" }],
        mayCreatePeople: true,
      },
    ]);
    for (const [tool, args] of [
      ["get_person", { name: "Sam Rivera" }],
      ["search_knowledge", { phrases: ["lease"] }],
    ] as const) {
      const text = (await env.call(tool, args)).content[0]?.text ?? "";
      expect(text).toContain("[mail msg-42]");
      expect(text).toContain("are in the mail (me@example.com)");
    }
    // Nothing to open, nothing said about it.
    const ada = await env.call("get_person", { name: "Ada Park" });
    expect(ada.content[0]?.text).not.toContain("in the mail");
  });
});

describe("a review the client draws", () => {
  test("hands over people with codes, and saves only what was picked, all or nothing", async () => {
    const env = await connect(["vcard/apple-3.0.vcf"]);
    const ids: Record<string, string> = {};
    for (const [name, value] of [
      ["Sam Rivera", "Opened a workshop"],
      ["Sam Rivera", "Moved to Porto"],
      ["Ada Park", "Won a prize"],
    ] as const) {
      const [person] = await env.store.searchPeople(env.scope, name);
      const added = await env.store.addFact(env.scope, person?.id ?? "", {
        kind: "news",
        value,
        status: "captured",
        sourceKind: "research",
        sourceRef: "https://www.example.org/news",
      });
      if (added.status === "added") ids[value] = added.factId;
    }
    const drawn = (await env.call("review_to_draw")).content[0]?.text ?? "";
    const code = (value: string) =>
      drawn.match(new RegExp(`\\[([0-9a-f]+)\\] news: ${value}`))?.[1] ?? "";
    expect(drawn).toContain("Waiting for review: 3, about 2 people.");
    expect(drawn).toContain("https://www.example.org/news");
    expect(ids["Won a prize"]?.replaceAll("-", "")).toEndWith(
      code("Won a prize"),
    );
    expect(
      (await env.call("review_to_draw", { people: 1, skip: 1 })).content[0]
        ?.text,
    ).toContain("Here are 1.");

    const waiting = async () =>
      (await env.store.factsToReview(env.scope)).map((f) => f.value).sort();
    for (const wrong of [
      { confirm: [code("Opened a workshop"), "ffffffffff"] },
      { confirm: [code("Moved to Porto")], remove: [code("Moved to Porto")] },
      {},
    ]) {
      expect((await env.call("save_review", wrong)).isError).toBe(true);
      expect(await waiting()).toHaveLength(3);
    }
    const saved = await env.call("save_review", {
      confirm: [code("Opened a workshop")],
      remove: [code("Moved to Porto")],
    });
    expect(saved.content[0]?.text).toBe(
      "Saved: 1 confirmed, 1 removed. Still waiting: 1, about 1 person.",
    );
    expect(await waiting()).toEqual(["Won a prize"]);
  });

  test("whoever is put off goes to the end, and comes back when something new is found", async () => {
    const env = await connect(["vcard/apple-3.0.vcf"]);
    const find = async (name: string, value: string) => {
      const [person] = await env.store.searchPeople(env.scope, name);
      await env.store.addFact(env.scope, person?.id ?? "", {
        kind: "news",
        value,
        status: "captured",
        sourceKind: "research",
        sourceRef: "https://www.example.org/news",
      });
    };
    const order = async () =>
      (await env.store.peopleToReview(env.scope)).map((p) => p.person.name);
    await find("Sam Rivera", "Opened a workshop");
    await find("Ada Park", "Won a prize");
    const [first, second] = await order();
    const drawn = (await env.call("review_to_draw")).content[0]?.text ?? "";
    const [code] = [...drawn.matchAll(/\[([0-9a-f]+)\] news/g)].map(
      (m) => m[1],
    );
    const saved = await env.call("save_review", { later: [code] });
    expect(saved.content[0]?.text).toBe(
      "Saved: 0 confirmed, 0 removed, 1 person put off. Still waiting: 2, about 2 people.",
    );
    expect(await order()).toEqual([second, first] as string[]);
    await Bun.sleep(5);
    await find(first ?? "", "Moved to Porto");
    expect(await order()).toEqual([first, second] as string[]);
  });
});

describe("mail and calendar read through the client's own connectors", () => {
  const DAY = 86_400_000;
  const iso = (ms: number) => new Date(ms).toISOString();

  test("the client passes who, when and subject; Ambit applies the same rules as its own sync", async () => {
    const env = await connect(["vcard/apple-3.0.vcf"]);
    const now = Date.now();
    const result = await env.call("record_mail_and_meetings", {
      account: "Me@Example.com",
      messages: [
        {
          id: "m1",
          date: iso(now - 3 * DAY),
          from: "Me <me@example.com>",
          to: "Robin Hale <robin@example.net>",
          subject: "Intro",
          labels: ["SENT"],
        },
        {
          id: "m2",
          date: iso(now - 2 * DAY),
          from: "Robin Hale <robin@example.net>",
          to: "me@example.com",
          subject: "Re: Intro",
        },
        {
          id: "m3",
          date: iso(now - 2 * DAY),
          from: "Stranger <stranger@example.com>",
          to: "me@example.com",
        },
        {
          id: "m4",
          date: iso(now - 1 * DAY),
          from: "Weekly <weekly@example.com>",
          to: "me@example.com",
          list: true,
        },
        {
          id: "m5",
          date: iso(now - 1 * DAY),
          from: "shop@example.com",
          to: "me@example.com",
          labels: ["category_promotions"],
        },
        {
          id: "m6",
          date: "sometime",
          from: "sam@example.org",
          to: "me@example.com",
        },
      ],
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      added: 2,
      newPeople: 1,
      unknownSkipped: 1,
      skipped: {
        "mailing list": 1,
        "promotions, social or updates": 1,
        "date not readable": 1,
      },
    });
    expect(result.content[0]?.text).toContain(
      "2 new interactions, 1 people added",
    );
    expect(
      (await env.store.searchPeople(env.scope, "Robin")).map((p) => p.name),
    ).toEqual(["Robin Hale"]);

    // The same messages again: nothing doubles.
    const again = await env.call("record_mail_and_meetings", {
      account: "me@example.com",
      messages: [
        {
          id: "m1",
          date: iso(now - 3 * DAY),
          from: "me@example.com",
          to: "robin@example.net",
          labels: ["SENT"],
        },
      ],
    });
    expect(again.structuredContent).toMatchObject({ added: 0, newPeople: 0 });

    const [connection] = await env.store.connections(env.scope);
    expect(connection).toMatchObject({
      provider: "claude",
      account: "me@example.com",
    });
  });

  test("a calendar window replaces what was recorded in it, so a cancelled meeting goes", async () => {
    const env = await connect(["vcard/apple-3.0.vcf"]);
    const now = Date.now();
    const window = { from: iso(now - 7 * DAY), to: iso(now + 14 * DAY) };
    const planning = {
      id: "e1",
      start: iso(now + 3 * DAY),
      title: "Planning",
      attendees: [
        { email: "sam@example.org", name: "Sam Rivera", response: "accepted" },
      ],
    };
    const first = await env.call("record_mail_and_meetings", {
      account: "me@example.com",
      events: [
        planning,
        { id: "e2", all_day: true, title: "Holiday", attendees: [] },
      ],
      calendar_window: window,
    });
    expect(first.structuredContent).toMatchObject({
      added: 1,
      skipped: { "all-day": 1 },
    });
    const [sam] = await env.store.searchPeople(env.scope, "Sam Rivera");
    expect(
      (await env.store.relationship(env.scope, sam?.id ?? ""))?.nextMeeting
        ?.subject,
    ).toBe("Planning");

    const cancelled = await env.call("record_mail_and_meetings", {
      account: "me@example.com",
      events: [{ ...planning, status: "cancelled" }],
      calendar_window: window,
    });
    expect(cancelled.structuredContent).toMatchObject({
      replaced: 1,
      added: 0,
      skipped: { cancelled: 1 },
    });
    expect(
      (await env.store.relationship(env.scope, sam?.id ?? ""))?.nextMeeting,
    ).toBeNull();

    const bad = await env.call("record_mail_and_meetings", {
      account: "me@example.com",
      events: [],
      calendar_window: { from: window.to, to: window.from },
    });
    expect(bad.isError).toBe(true);
  });

  test("someone mailed without a name gets one guessed from their address, until a real one arrives", async () => {
    const env = await connect([]);
    const now = Date.now();
    await env.call("record_mail_and_meetings", {
      account: "me@example.com",
      messages: [
        {
          id: "m1",
          date: iso(now - 2 * DAY),
          from: "me@example.com",
          to: "robin.hale@example.net",
          labels: ["SENT"],
        },
      ],
    });
    const guessed = await env.call("strongest_relationships");
    expect(guessed.content[0]?.text).toContain(
      "Robin Hale (name guessed from address)",
    );
    expect(guessed.structuredContent).toMatchObject({
      people: [
        {
          name: null,
          guessedName: "Robin Hale",
          email: "robin.hale@example.net",
        },
      ],
    });
    expect(
      (await env.call("search_people", { query: "Robin" })).content[0]?.text,
    ).toContain("Robin Hale");

    await env.call("record_mail_and_meetings", {
      account: "me@example.com",
      messages: [
        {
          id: "m2",
          date: iso(now - DAY),
          from: "Robin Hale-Moreau <robin.hale@example.net>",
          to: "me@example.com",
        },
      ],
    });
    const named = await env.call("strongest_relationships");
    expect(named.content[0]?.text).toContain("Robin Hale-Moreau");
    expect(named.content[0]?.text).not.toContain("guessed");
  });

  test("people learned from mail: colleagues are marked, the company comes from the address, and scores say how far back mail goes", async () => {
    const env = await connect([]);
    const now = Date.now();
    await env.call("record_mail_and_meetings", {
      account: "me@example.com",
      messages: [
        {
          id: "m1",
          date: iso(now - 10 * DAY),
          from: "me@example.com",
          to: "Ada Park <ada@example.com>",
          labels: ["SENT"],
        },
        {
          id: "m2",
          date: iso(now - 9 * DAY),
          from: "me@example.com",
          to: "Ada Park <ada@example.com>",
          labels: ["SENT"],
        },
        {
          id: "m3",
          date: iso(now - 8 * DAY),
          from: "me@example.com",
          to: "Robin Hale <robin@example.org>",
          labels: ["SENT"],
        },
      ],
    });

    const everyone = await env.call("strongest_relationships");
    expect(everyone.structuredContent).toMatchObject({
      people: [{ name: "Ada Park", colleague: true }, { name: "Robin Hale" }],
    });
    expect(everyone.content[0]?.text).toContain("ada@example.com · colleague");
    const since = new Date(now - 10 * DAY).toISOString().slice(0, 10);
    expect(everyone.content[0]?.text).toContain(
      `since ${since}, as far back as Ambit's mail and meetings go`,
    );

    const outside = await env.call("strongest_relationships", {
      outside_my_company: true,
    });
    expect(outside.structuredContent).toMatchObject({
      people: [{ name: "Robin Hale" }],
    });
    expect(
      (outside.structuredContent as { people: unknown[] }).people,
    ).toHaveLength(1);

    const atCompany = await env.call("people_at_company", {
      company: "Example Inc",
    });
    expect(atCompany.content[0]?.text).toContain("Robin Hale");
    const [robin] = await env.store.searchPeople(env.scope, "Robin");
    const page = await env.call("get_person", { person_id: robin?.id });
    expect(page.content[0]?.text).toContain(
      "Works at, by their email address: example.org",
    );

    expect((await env.call("network_summary")).structuredContent).toMatchObject(
      {
        people: 2,
        companies: 0,
        workDomains: 1,
      },
    );
  });

  test("coverage says what is read and what to read next, and the catch-up prompt says how", async () => {
    const env = await connect([]);
    expect((await env.call("mail_coverage")).content[0]?.text).toStartWith(
      "Nothing read through a connector yet.",
    );
    const now = Date.now();
    await env.call("record_mail_and_meetings", {
      account: "me@example.com",
      messages: [
        {
          id: "m1",
          date: iso(now - 40 * DAY),
          from: "me@example.com",
          to: "ada@example.com",
          labels: ["SENT"],
        },
      ],
    });
    const coverage = await env.call("mail_coverage", {
      account: "me@example.com",
    });
    const text = coverage.content[0]?.text ?? "";
    expect(text).toContain("me@example.com: 1 messages");
    expect(text).toContain("Mail: catch up from");
    expect(text).toContain("Mail: go further back");
    expect(text).toContain("Calendar: read");

    const prompt = await env.client.getPrompt({ name: "catch_up" });
    const body = prompt.messages[0]?.content;
    expect(body && "text" in body ? body.text : "").toContain(
      "never read or pass a message body",
    );
  });
});
