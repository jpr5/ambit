/**
 * Removing people for good, and those who are here only because they asked to be deleted.
 */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FoundInteraction, interactionFromMail } from "@ambit/core";
import {
  AmbitStore,
  backupDatabase,
  openSqlite,
  removeFromBackups,
} from "../src";
import { drivers, freshStore } from "./helpers";

const NOW = Date.UTC(2026, 11, 18);
const ME = new Set(["me@example.com"]);

const sent = (id: string, to: string, subject: string): FoundInteraction => {
  const result = interactionFromMail(
    {
      id,
      at: NOW,
      headers: { From: "me@example.com", To: to, Subject: subject },
    },
    ME,
  );
  if ("skipped" in result) throw new Error(result.skipped);
  return result;
};
/** As versions before 0.4.1 recorded it: any mail the user sent could add people. */
const before = (found: FoundInteraction) => ({
  ...found,
  mayCreatePeople: true,
});

const card = (name: string, email: string, org = "") =>
  `BEGIN:VCARD\nVERSION:3.0\nFN:${name}\nEMAIL:${email}\n${org ? `ORG:${org}\nTITLE:Lead\n` : ""}END:VCARD\n`;

const TABLES =
  "people identifiers roles facts appearances interactions person_tags lookups person_pages merges not_same person_links companies events".split(
    " ",
  );

describe.each(drivers)("on $name", (driver) => {
  test("removing someone deletes every trace, merged entries too, and leaves everyone else", async () => {
    const db = await driver.open();
    const store = await AmbitStore.open(db);
    const scope = await store.localScope();
    await store.importFile(scope, {
      label: "all.vcf",
      text:
        card("Robin Hale", "robin@example.net", "Hale Works") +
        card("Rob Hale", "rob.hale@example.org") +
        card("Ada Park", "ada@example.com", "Example Robotics"),
    });
    const id = async (q: string) =>
      (await store.searchPeople(scope, q))[0]?.id ?? "";
    const [robin, rob, ada] = [
      await id("robin@example.net"),
      await id("rob.hale@example.org"),
      await id("ada@example.com"),
    ];
    const mail = await store.connect(scope, "google", "me@example.com");
    const both = sent("m1", "robin@example.net, ada@example.com", "Dinner");
    await store.recordInteractions(scope, mail.sourceId, [both]);
    await store.addFact(scope, robin, {
      kind: "note",
      value: "Robin sails",
      status: "confirmed",
      sourceKind: "manual",
    });
    await store.tag(scope, robin, "sailing");
    await store.linkPeople(scope, robin, ada, {
      how: "sail together",
      sourceKind: "manual",
    });
    await store.markLookedUp(scope, robin, 0);
    await store.markNotSame(scope, robin, ada);
    await store.merge(scope, robin, rob);

    // By the merged entry's id, as an old link might name them.
    expect(await store.removePerson(scope, rob)).toMatchObject({
      interactions: 1,
      keptOut: 2,
    });

    for (const table of TABLES) {
      const text = JSON.stringify(await db.all(`SELECT * FROM ${table}`));
      for (const trace of [robin, rob, "robin", "Robin", "Hale", "rob.hale"])
        expect([table, trace, text.includes(trace)]).toEqual([
          table,
          trace,
          false,
        ]);
    }
    expect(await store.getPerson(scope, robin)).toBeNull();
    const left = await store.getPerson(scope, ada);
    expect(left?.roles).toEqual([
      { company: "Example Robotics", title: "Lead" },
    ]);
    expect(await db.all("SELECT person_id, subject FROM interactions")).toEqual(
      [{ person_id: ada, subject: "Dinner" }],
    );
    expect(left?.knows).toEqual([]);

    // No later sync or import adds them again, until the user says so.
    expect(
      await store.recordInteractions(scope, mail.sourceId, [
        both,
        sent("m2", "Rob <rob.hale@example.org>", "Hello again"),
      ]),
    ).toEqual({ added: 0, newPeople: 0, unknownSkipped: 2 });
    const again = await store.importFile(scope, {
      label: "again.vcf",
      text: card("Robin Hale", "robin@example.net"),
    });
    expect(again).toMatchObject({ created: 0, skipped: 1 });
    expect("warnings" in again && again.warnings.join()).toContain(
      "1 person you removed was left out",
    );
    expect(await store.letBack(scope, "Robin@Example.net")).toBe(true);
    expect(await store.letBack(scope, "robin@example.net")).toBe(false);
    expect(
      await store.recordInteractions(scope, mail.sourceId, [
        sent("m3", "robin@example.net", "Hello"),
      ]),
    ).toMatchObject({ newPeople: 1 });
    expect(await store.removePerson(scope, "nobody")).toBeNull();
    await store.close();
  });

  test("answering a request does not add anyone, but counts for someone already known", async () => {
    const { store, scope } = await freshStore(driver);
    const mail = await store.connect(scope, "google", "me@example.com");
    const subject = "Re: [privacy] Delete my account";
    await store.recordInteractions(scope, mail.sourceId, [
      sent("a", "robin@example.net", subject),
      sent("b", "ada@example.com", "Lunch?"),
      sent("c", "ada@example.com", subject),
    ]);
    const people = await store.searchPeople(scope, "");
    expect(people.map((p) => p.email)).toEqual(["ada@example.com"]);
    expect(await store.onlyFromRequests(scope)).toEqual([]);
    await store.close();
  });

  test("those an older version added are listed, and never offered for looking up", async () => {
    const { store, scope } = await freshStore(driver);
    const mail = await store.connect(scope, "google", "me@example.com");
    const subject = "Re: [privacy] Delete my account";
    await store.recordInteractions(
      scope,
      mail.sourceId,
      [
        sent("a", "Robin Hale <robin@example.net>", subject),
        sent("b", "Ada Park <ada@example.org>", subject),
        sent("c", "Ada Park <ada@example.org>", "Lunch?"),
        sent("d", "Lee Moss <lee@example.org>", subject),
      ].map(before),
    );
    const lee = (await store.searchPeople(scope, "Lee Moss"))[0]?.id ?? "";
    await store.tag(scope, lee, "friend");
    expect(await store.onlyFromRequests(scope)).toMatchObject([
      { person: { name: "Robin Hale" }, subjects: [subject] },
    ]);
    const queue = await store.lookupQueue(scope, { everyone: true });
    expect(queue.next.map((p) => p.name).sort()).toEqual([
      "Ada Park",
      "Lee Moss",
    ]);
    await store.close();
  });
});

describe.each(drivers)("subjects on $name", (driver) => {
  test("a removed person's address and full name leave the subjects of other people's mail", async () => {
    const db = await driver.open();
    const store = await AmbitStore.open(db);
    const scope = await store.localScope();
    const mail = await store.connect(scope, "google", "me@example.com");
    const ada = "Ada Park <ada@example.org>";
    await store.importFile(scope, {
      label: "lee.vcf",
      text: "BEGIN:VCARD\nVERSION:3.0\nFN:Lee Moss\nORG:Hale Works\nTITLE:Lead\nEND:VCARD\n",
    });
    await store.recordInteractions(scope, mail.sourceId, [
      sent("a", "Robin Hale <robin@example.net>", "Hello"),
      sent("b", ada, "Fwd: Delete me: Robin@example.net, says ROBIN HALE"),
      sent("c", ada, "Robin Halewood and x.robin@example.net"),
      sent("d", "Lee Moss <lee@example.org>", "Hi"),
      sent("f", ada, "Lunch with Lee Moss"),
    ]);
    const id = async (q: string) =>
      (await store.searchPeople(scope, q))[0]?.id ?? "";
    await store.removePerson(scope, await id("robin@example.net"));
    expect(await store.searchPeople(scope, "Lee Moss")).toHaveLength(2);
    // Another Lee Moss is still here, so the name stays.
    await store.removePerson(scope, await id("lee@example.org"));
    // A later message that quotes the address does not bring it back.
    await store.recordInteractions(scope, mail.sourceId, [
      sent("g", ada, "Re: Delete me: robin@example.net"),
    ]);
    expect(
      (
        await db.all<{ subject: string }>(
          "SELECT subject FROM interactions WHERE external_id IN ('b', 'c', 'f', 'g') ORDER BY external_id",
        )
      ).map((r) => r.subject),
    ).toEqual([
      "Fwd: Delete me: [removed], says [removed]",
      "Robin Halewood and x.robin@example.net",
      "Lunch with Lee Moss",
      "Re: Delete me: [removed]",
    ]);
    await store.close();
  });
});

test("removed people leave the backups, and the files themselves", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ambit-removal-"));
  try {
    const path = join(dir, "ambit.db");
    const store = await AmbitStore.open(openSqlite(path));
    const scope = await store.localScope();
    await store.importFile(scope, {
      label: "two.vcf",
      text:
        card("Robin Hale", "robin@example.net") +
        card("Ada Park", "ada@example.com"),
    });
    const robin = (await store.searchPeople(scope, "Robin"))[0]?.id ?? "";
    const { path: backup } = backupDatabase(path);
    expect(readFileSync(backup).includes("robin@example.net")).toBe(true);

    expect(await removeFromBackups(path, [robin])).toBe(1);
    expect(await removeFromBackups(path, [robin])).toBe(0);
    await store.removePerson(scope, robin);
    await store.compact();
    await store.close();
    expect(readdirSync(join(dir, "backups"))).toHaveLength(1);
    for (const file of [path, backup])
      expect(readFileSync(file).includes("robin@example.net")).toBe(false);
    const db = new Database(backup, { readonly: true });
    expect(db.query("SELECT display_name FROM people").all()).toEqual([
      { display_name: "Ada Park" },
    ]);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
