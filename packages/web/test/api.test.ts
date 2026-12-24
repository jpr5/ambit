/**
 * The local view's API on a real database: who it refuses, and the review, tags, closeness and
 * merge actions the page uses.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import type { Scope } from "@ambit/core";
import { AmbitStore, openSqlite } from "@ambit/store";
import { createApi } from "../src";

const fixture = (path: string) =>
  Bun.file(new URL(`../../../fixtures/${path}`, import.meta.url)).text();
const HOST = "127.0.0.1:4321";
const TOKEN = "test-token";

let store: AmbitStore;
let scope: Scope;
let api: ReturnType<typeof createApi>;

beforeEach(async () => {
  store = await AmbitStore.open(openSqlite(":memory:"));
  scope = await store.localScope();
  for (const path of [
    "google/contacts-2024.csv",
    "linkedin/connections-full.csv",
    "vcard/apple-3.0.vcf",
  ]) {
    await store.importFile(scope, { label: path, text: await fixture(path) });
  }
  api = createApi({ store, scope, token: TOKEN, hosts: () => [HOST] });
});

async function call(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const response = await api.request(`http://${HOST}/api${path}`, {
    method,
    headers: {
      host: HOST,
      "x-ambit-token": TOKEN,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    status: response.status,
    json: (await response.json()) as unknown,
  };
}

describe("who the API answers", () => {
  test("only with the launch's token, only at its own address, and writes only as JSON", async () => {
    expect(
      (await call("GET", "/summary", undefined, { "x-ambit-token": "guess" }))
        .status,
    ).toBe(401);
    // A page on another site that points a name of its own at 127.0.0.1 still sends its own Host.
    expect(
      (
        await call("GET", "/summary", undefined, {
          host: "evil.example.com:4321",
        })
      ).status,
    ).toBe(403);
    const form = await api.request(`http://${HOST}/api/facts/x/remove`, {
      method: "POST",
      headers: {
        host: HOST,
        "x-ambit-token": TOKEN,
        "content-type": "text/plain",
      },
      body: "{}",
    });
    expect(form.status).toBe(415);
    expect((await call("GET", "/summary")).status).toBe(200);
  });
});

describe("what the page does", () => {
  test("search and a person's page", async () => {
    const people = await call("GET", "/people?q=rivera");
    expect((people.json as { name: string }[]).map((p) => p.name)).toEqual([
      "Sam Rivera",
    ]);
    const id = (people.json as { id: string }[])[0]?.id ?? "";
    const page = await call("GET", `/people/${id}`);
    expect(page.json).toMatchObject({ name: "Sam Rivera", tags: [] });
    expect((await call("GET", "/people/nobody")).status).toBe(404);
  });

  test("reviewing a captured fact: remove, undo, confirm", async () => {
    const [ada] = await store.searchPeople(scope, "Ada Park");
    const added = await store.addFact(scope, ada?.id ?? "", {
      kind: "preference",
      value: "Takes tea, no milk",
      status: "captured",
      sourceKind: "conversation",
      quote: "Ada only drinks tea",
    });
    if (added.status !== "added") throw new Error(added.status);
    expect((await call("GET", "/summary")).json).toMatchObject({ toReview: 1 });
    expect((await call("GET", "/review")).json).toMatchObject([
      {
        person: { name: "Ada Park" },
        items: [{ quote: "Ada only drinks tea" }],
      },
    ]);

    expect(
      (await call("POST", `/facts/${added.factId}/remove`, {})).status,
    ).toBe(200);
    expect((await call("GET", "/review")).json).toEqual([]);
    expect(
      (await call("POST", `/facts/${added.factId}/restore`, {})).status,
    ).toBe(200);
    expect(
      (await call("POST", `/facts/${added.factId}/confirm`, {})).status,
    ).toBe(200);
    expect((await call("GET", "/summary")).json).toMatchObject({ toReview: 0 });
    expect((await call("POST", "/facts/nothing/confirm", {})).status).toBe(404);
  });

  test("everything found about one person is confirmed or removed together, and undone", async () => {
    const ids: string[] = [];
    const [ada] = await store.searchPeople(scope, "Ada Park");
    for (const value of ["Lisbon", "Porto"]) {
      const added = await store.addFact(scope, ada?.id ?? "", {
        kind: "location",
        value,
        status: "captured",
        sourceKind: "research",
        sourceRef: "https://www.example.org/ada",
      });
      if (added.status !== "added") throw new Error(added.status);
      ids.push(added.factId);
    }
    const waiting = async () =>
      ((await call("GET", "/summary")).json as { toReview: number }).toReview;
    for (const [action, undo] of [
      ["confirm", "reopen"],
      ["remove", "restore"],
    ]) {
      expect((await call("POST", `/review/${action}`, { ids })).json).toEqual({
        done: 2,
      });
      expect(await waiting()).toBe(0);
      expect((await call("POST", `/review/${undo}`, { ids })).json).toEqual({
        done: 2,
      });
      expect(await waiting()).toBe(2);
    }
    expect((await call("POST", "/review/confirm", { ids: [] })).status).toBe(
      400,
    );
    expect((await call("POST", "/review/shred", { ids })).status).toBe(404);
    expect(
      (await call("POST", "/people/nobody/review-later", { later: true }))
        .status,
    ).toBe(404);
    expect((await call("POST", "/people/nobody/review-later", {})).status).toBe(
      400,
    );
    // An imported detail was never up for review, so it cannot be put back there.
    const [sam] = await store.searchPeople(scope, "Sam Rivera");
    const imported = (await store.getPerson(scope, sam?.id ?? ""))?.facts.find(
      (f) => f.source.kind === "import",
    );
    expect(
      (await call("POST", "/review/reopen", { ids: [imported?.id] })).json,
    ).toEqual({ done: 0 });
  });

  test("tags and closeness", async () => {
    const [sam] = await store.searchPeople(scope, "Sam Rivera");
    const id = sam?.id ?? "";
    expect(
      (await call("POST", `/people/${id}/tags`, { tag: "Investor" })).json,
    ).toEqual({ tag: "Investor", added: true });
    expect(
      (await call("POST", `/people/${id}/tags`, { tag: " " })).status,
    ).toBe(400);
    expect(
      (
        await call("POST", `/people/${id}/closeness`, {
          closeness: "do_not_suggest",
        })
      ).status,
    ).toBe(200);
    expect(
      (await call("POST", `/people/${id}/closeness`, { closeness: "bestie" }))
        .status,
    ).toBe(400);
    expect((await call("GET", `/people/${id}`)).json).toMatchObject({
      tags: ["Investor"],
      relationship: { closeness: "do_not_suggest" },
    });
    expect(
      (await call("POST", `/people/${id}/untag`, { tag: "investor" })).json,
    ).toEqual({ removed: true });
  });

  test("splitting a merge", async () => {
    const [ada] = await store.searchPeople(scope, "Ada Park");
    const [chris] = await store.searchPeople(scope, "Chris Lee");
    await store.merge(scope, ada?.id ?? "", chris?.id ?? "");
    const merges = await call("GET", "/merges");
    expect(merges.json).toMatchObject([
      {
        kept: { name: "Ada Park" },
        merged: "Chris Lee",
        reason: { by: "by_hand" },
      },
    ]);
    const before = (await store.stats(scope)).people;
    const first = (merges.json as { id: string }[])[0];
    expect((await call("POST", `/merges/${first?.id}/split`, {})).status).toBe(
      200,
    );
    expect((await store.stats(scope)).people).toBe(before + 1);
    expect((await call("GET", "/merges")).json).toEqual([]);
  });
});
