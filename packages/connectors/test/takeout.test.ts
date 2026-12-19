/**
 * A Google Takeout export, in its real folder layout, read into a real database: headers only from
 * the mbox, every occurrence of a repeating meeting from the .ics, and the same rules as a live sync.
 */
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { AmbitStore, openSqlite } from "@ambit/store";
import { importTakeout } from "../src";

const NOW = Date.UTC(2026, 11, 18);
const EXPORT = fileURLToPath(
  new URL("../../../fixtures/takeout", import.meta.url),
);

async function setUp() {
  const store = await AmbitStore.open(openSqlite(":memory:"), {
    now: () => NOW,
  });
  return { store, scope: await store.localScope() };
}

test("a Takeout export becomes people and their mail and meetings, and reading it again adds nothing", async () => {
  const { store, scope } = await setUp();
  const report = await importTakeout(store, scope, EXPORT, { now: NOW });
  expect(report).toMatchObject({
    account: "me@example.com", // from the primary calendar's file name
    mailFiles: 1,
    calendarFiles: 2,
    messages: 7,
    added: 9,
    newPeople: 4,
    unknownSkipped: 1,
  });
  expect(report.skipped).toEqual({
    "outside the year": 1,
    "chat message": 1,
    "promotions, social, updates, forums, spam or trash": 1,
    cancelled: 1,
    "all-day": 1,
    "not on your own calendar": 1,
  });

  // The reply comes before the mail that introduced Robin in the file, and still counts for him.
  const [robin] = await store.searchPeople(scope, "Robin Hale");
  expect(
    (await store.relationship(scope, robin?.id ?? ""))?.computed.window,
  ).toMatchObject({ emailsSent: 2, emailsReceived: 1 });
  // An encoded, folded To header; a shared mailbox copied in is nobody.
  expect((await store.searchPeople(scope, "Ana")).map((p) => p.name)).toEqual([
    "Ana Limá",
  ]);
  expect(await store.searchPeople(scope, "privacy")).toEqual([]);
  expect(await store.searchPeople(scope, "Kim")).toEqual([]);

  // Weekly 1:1s: six weeks, one skipped and one cancelled, so two held and two ahead.
  const [sam] = await store.searchPeople(scope, "Sam Rivera");
  const samWith = await store.relationship(scope, sam?.id ?? "");
  expect(samWith?.computed.window.meetings).toBe(2);
  expect(samWith?.nextMeeting).toEqual({
    at: Date.UTC(2026, 11, 18, 17),
    subject: "1:1 with Sam",
  });

  // Ada shares the account's work domain.
  const [ada] = await store.searchPeople(scope, "Ada Park");
  expect((await store.getPerson(scope, ada?.id ?? ""))?.colleague).toBe(true);

  const [connection] = await store.connections(scope);
  expect(connection).toMatchObject({
    provider: "takeout",
    account: "me@example.com",
  });

  const again = await importTakeout(store, scope, EXPORT, { now: NOW });
  expect(again).toMatchObject({ added: 0, newPeople: 0 });
});

test("an export with no mail or calendar files says what to do", async () => {
  const { store, scope } = await setUp();
  const empty = fileURLToPath(
    new URL("../../../fixtures/vcard", import.meta.url),
  );
  await expect(importTakeout(store, scope, empty)).rejects.toThrow(
    "Unzip the Takeout export",
  );
});
