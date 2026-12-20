/**
 * The store, through the real path: contact files in, questions answered, on a real database.
 *
 * Runs on SQLite always, and on Postgres when AMBIT_TEST_POSTGRES_URL names an empty database the
 * tests may wipe (CI starts one; see .github/workflows/ci.yml).
 */
import { describe, expect, test } from "bun:test";
import { importContactFile } from "@ambit/importers";
import { AmbitStore, exportPeople } from "../src";
import {
  drivers,
  fixture,
  freshStore,
  importAll,
  steppingClock,
} from "./helpers";

describe.each(drivers)("on $name", (driver) => {
  test("every fixture imports into six people, each once", async () => {
    const { store, scope } = await freshStore(driver);
    await importAll(store, scope);
    const people = await store.searchPeople(scope, "");
    expect(people.map((p) => p.name)).toEqual([
      "Ada Park",
      "Chris Lee",
      "Front Desk",
      "José Núñez",
      "Sam Rivera",
      "Unfinished Card",
    ]);
    expect(await store.stats(scope)).toMatchObject({ people: 6, sources: 7 });
    await store.close();
  });

  test("importing the same file again changes nothing, and says when it was imported", async () => {
    const { store, scope } = await freshStore(driver);
    const text = await fixture("vcard/apple-3.0.vcf");
    const first = await store.importFile(scope, {
      label: "contacts.vcf",
      text,
    });
    expect(first).toMatchObject({
      status: "imported",
      format: "vcard",
      created: 3,
    });
    const again = await store.importFile(scope, { label: "renamed.vcf", text });
    expect(again).toMatchObject({
      status: "already_imported",
      label: "contacts.vcf",
    });
    expect((await store.stats(scope)).people).toBe(3);
    await store.close();
  });

  test("a person's page gathers every source, without repeats", async () => {
    const { store, scope } = await freshStore(driver);
    await importAll(store, scope);
    const [sam] = await store.searchPeople(scope, "sam rivera");
    const view = sam && (await store.getPerson(scope, sam.id));
    expect(view?.identifiers.map((i) => [i.kind, i.value])).toEqual([
      ["linkedin", "https://www.linkedin.com/in/samrivera"],
      ["email", "sam@example.org"],
      ["email", "sam.rivera@example.net"],
      ["phone", "+14155550100"],
    ]);
    expect(view?.roles).toEqual([
      { company: "Example Robotics, Inc.", title: "VP Engineering" },
    ]);
    const facts = view?.facts.map((f) => [f.kind, f.value]);
    // The birthday arrived as --03-03 from Google, then 1985-03-03 from the vCard: one fact, with the year.
    expect(facts).toContainEqual(["birthday", "1985-03-03"]);
    expect(facts?.filter(([kind]) => kind === "birthday")).toHaveLength(1);
    expect(facts).toContainEqual(["family", "spouse: Jordan Rivera"]);
    expect(
      view?.appearances.map((a) => [
        a.source,
        a.ref,
        a.matchedBy?.by ?? null,
        a.knownSince,
      ]),
    ).toEqual([
      ["linkedin/connections-reduced.csv", "row 5", null, "03 Mar 2019"],
      ["linkedin/connections-full.csv", "row 5", "linkedin", "03 Mar 2019"],
      ["google/contacts-2024.csv", "row 2", "email", null],
      ["vcard/apple-3.0.vcf", "card 1", "email", null],
    ]);
    await store.close();
  });

  test("a company one source names with no title is not listed again beside the title another gives", async () => {
    const { store, scope } = await freshStore(driver);
    await importAll(store, scope);
    const [ada] = await store.searchPeople(scope, "Ada Park");
    expect((await store.getPerson(scope, ada?.id ?? ""))?.roles).toEqual([
      { company: "Example Labs", title: "Director, Research" },
    ]);
  });

  test("search finds people by part of a name, an email, a company, or a profile", async () => {
    const { store, scope } = await freshStore(driver);
    await importAll(store, scope);
    const names = async (q: string) =>
      (await store.searchPeople(scope, q)).map((p) => p.name);
    expect(await names("riv")).toEqual(["Sam Rivera"]);
    expect(await names("NUNEZ")).toEqual(["José Núñez"]);
    expect(await names("chris.lee@")).toEqual(["Chris Lee"]);
    expect(await names("example robotics")).toEqual([
      "José Núñez",
      "Sam Rivera",
    ]);
    expect(await names("ada-park-5150")).toEqual(["Ada Park"]);
    expect(await names("100%")).toEqual([]);
    const [sam] = await store.searchPeople(scope, "sam");
    expect(sam).toMatchObject({
      headline: "VP Engineering at Example Robotics, Inc.",
      email: "sam@example.org",
    });
    await store.close();
  });

  test("people at a company, by role or by a work email at its domain", async () => {
    const { store, scope } = await freshStore(driver);
    await importAll(store, scope);
    expect(
      (await store.peopleAt(scope, "Example Robotics Inc")).map((p) => p.name),
    ).toEqual(["José Núñez", "Sam Rivera"]);
    // ada@example.com: "example" from the domain, though no role says so.
    expect(
      (await store.peopleAt(scope, "example")).map((p) => p.name),
    ).toContain("Ada Park");
    expect(await store.peopleAt(scope, "gmail")).toEqual([]);
    await store.close();
  });

  test("a company name of several words is the company its domain runs together", async () => {
    const { store, scope } = await freshStore(driver);
    const card = (line: string) =>
      `BEGIN:VCARD\nVERSION:3.0\nFN:Dana Reed\n${line}\nEND:VCARD\n`;
    await store.importFile(scope, {
      label: "role.vcf",
      text: card("ORG:Ex Ample\\, Inc."),
    });
    expect(
      await store.importFile(scope, {
        label: "mail.vcf",
        text: card("EMAIL:dana@example.com"),
      }),
    ).toMatchObject({ created: 0 });
    expect(await store.searchPeople(scope, "Dana Reed")).toHaveLength(1);

    await store.importFile(scope, {
      label: "colleague.vcf",
      text: "BEGIN:VCARD\nVERSION:3.0\nFN:Lee Moss\nEMAIL:lee@example.com\nEND:VCARD\n",
    });
    for (const company of ["Ex Ample", "example"])
      expect((await store.peopleAt(scope, company)).map((p) => p.name)).toEqual(
        ["Dana Reed", "Lee Moss"],
      );
    await store.close();
  });

  test("a firm whose domain is not its name is learned from someone known both ways", async () => {
    const { store, scope } = await freshStore(driver);
    await store.importFile(scope, {
      label: "connections.vcf",
      text: "BEGIN:VCARD\nVERSION:3.0\nFN:Dana Reed\nORG:Example Xavier LLP\nTITLE:Partner\nEND:VCARD\n",
    });
    const mail = await store.connect(scope, "google", "me@example.com");
    const sent = (id: string, to: string) => ({
      externalId: id,
      kind: "email" as const,
      direction: "sent" as const,
      at: Date.UTC(2026, 11, 1),
      subject: id,
      counterparts: [
        {
          email: to.split(" <")[1]?.slice(0, -1) ?? to,
          name: to.split(" <")[0] ?? null,
        },
      ],
      mayCreatePeople: true,
    });
    await store.recordInteractions(scope, mail.sourceId, [
      sent("m1", "Dana Reed <dana@exlaw.example>"),
      sent("m2", "Lee Moss <lee@exlaw.example>"),
    ]);
    expect(await store.searchPeople(scope, "Dana Reed")).toHaveLength(1);
    expect(
      (await store.peopleAt(scope, "Example Xavier")).map((p) => p.name),
    ).toEqual(["Dana Reed", "Lee Moss"]);
    await store.close();
  });

  test("a first name alone is matched by the full name its address spells, at a firm that fits", async () => {
    const { store, scope } = await freshStore(driver);
    await store.importFile(scope, {
      label: "connections.vcf",
      text: "BEGIN:VCARD\nVERSION:3.0\nFN:Dana Reed\nORG:Example Xavier LLP\nEND:VCARD\n",
    });
    const mail = await store.connect(scope, "google", "me@example.com");
    const sent = (id: string, email: string, name: string | null) => ({
      externalId: id,
      kind: "email" as const,
      direction: "sent" as const,
      at: Date.UTC(2026, 11, 1),
      subject: id,
      counterparts: [{ email, name }],
      mayCreatePeople: true,
    });
    await store.recordInteractions(scope, mail.sourceId, [
      sent("m1", "dana.reed@exlaw.example", "Dana"),
      sent("m2", "lee.moss@exlaw.example", null),
    ]);
    const dana = await store.searchPeople(scope, "dana");
    expect(dana.map((p) => p.name)).toEqual(["Dana Reed"]);
    // An address that spells a name at a domain that does not fit stays apart.
    await store.recordInteractions(scope, mail.sourceId, [
      sent("m3", "dana.reed@other.example", null),
    ]);
    expect(await store.searchPeople(scope, "dana.reed@other")).toHaveLength(1);
    expect(await store.searchPeople(scope, "Dana Reed")).toHaveLength(1);
    await store.close();
  });

  test("a nickname at the same company is suggested, never merged, and can be marked as two people", async () => {
    const { store, scope } = await freshStore(driver);
    await store.importFile(scope, {
      label: "connections.vcf",
      text: "BEGIN:VCARD\nVERSION:3.0\nFN:Joseph Hale\nORG:Cloudco\nTITLE:Account Executive\nEND:VCARD\n",
    });
    await store.importFile(scope, {
      label: "mail.vcf",
      text: "BEGIN:VCARD\nVERSION:3.0\nFN:Joe Hale\nEMAIL:joe@cloudco.example\nEND:VCARD\n",
    });
    const [joe] = await store.searchPeople(scope, "joe hale");
    const page = await store.getPerson(scope, joe?.id ?? "");
    expect(page?.possiblySame).toEqual([
      {
        person: expect.objectContaining({ name: "Joseph Hale" }),
        why: "Joe and Joseph are the same first name, both at cloudco",
      },
    ]);
    const pairs = await store.possibleDuplicates(scope);
    expect(pairs).toHaveLength(1);
    await store.markNotSame(
      scope,
      joe?.id ?? "",
      page?.possiblySame[0]?.person.id ?? "",
    );
    expect(await store.possibleDuplicates(scope)).toEqual([]);
    expect((await store.getPerson(scope, joe?.id ?? ""))?.possiblySame).toEqual(
      [],
    );
    expect(await store.searchPeople(scope, "hale")).toHaveLength(2);
    await store.close();
  });

  test("matching again joins people an older version left apart, and never undoes a split", async () => {
    const db = await driver.open();
    const store = await AmbitStore.open(db, { now: steppingClock() });
    const scope = await store.localScope();
    await store.importFile(scope, {
      label: "a.vcf",
      text: "BEGIN:VCARD\nVERSION:3.0\nFN:Dana Reed\nORG:Example Xavier\nEND:VCARD\n",
    });
    await store.importFile(scope, {
      label: "b.vcf",
      text: "BEGIN:VCARD\nVERSION:3.0\nFN:Dana Reedx\nEMAIL:dana@exlaw.example\nEND:VCARD\n",
    });
    // What an older version left: two people with one name, never matched.
    await db.run(
      "UPDATE people SET display_name = 'Dana Reed', name_key = 'dana reed' WHERE name_key = 'dana reedx'",
    );
    expect(await store.searchPeople(scope, "Dana Reed")).toHaveLength(2);
    expect(await store.rematch(scope)).toEqual({ merged: 1 });
    expect(await store.searchPeople(scope, "Dana Reed")).toHaveLength(1);
    expect(await store.rematch(scope)).toEqual({ merged: 0 });
    const [merge] = await store.listMerges(scope);
    await store.split(scope, merge?.id ?? "");
    expect(await store.rematch(scope)).toEqual({ merged: 0 });
    await store.close();
  });

  test("a record that proves two people are one merges them, and the merge can be split", async () => {
    const { store, scope } = await freshStore(driver);
    const work =
      "BEGIN:VCARD\nVERSION:3.0\nFN:Sam Rivera\nEMAIL:sam@example.org\nORG:Example Robotics\nEND:VCARD\n";
    const home =
      "BEGIN:VCARD\nVERSION:3.0\nFN:Sam R\nEMAIL:sam.rivera@example.net\nBDAY:--03-03\nEND:VCARD\n";
    const both =
      "BEGIN:VCARD\nVERSION:3.0\nFN:Sam Rivera\nEMAIL:sam@example.org\nEMAIL:sam.rivera@example.net\nEND:VCARD\n";
    await store.importFile(scope, { label: "work.vcf", text: work });
    await store.importFile(scope, { label: "home.vcf", text: home });
    expect((await store.stats(scope)).people).toBe(2);

    const report = await store.importFile(scope, {
      label: "both.vcf",
      text: both,
    });
    expect(report).toMatchObject({ status: "imported", updated: 1, merged: 1 });
    const [merge] = await store.listMerges(scope);
    expect(merge).toMatchObject({
      merged: "Sam R",
      reason: { by: "email", value: "sam.rivera@example.net" },
    });
    const [sam] = await store.searchPeople(scope, "");
    const merged = sam && (await store.getPerson(scope, sam.id));
    expect(merged?.identifiers.map((i) => i.value).sort()).toEqual([
      "sam.rivera@example.net",
      "sam@example.org",
    ]);
    expect(merged?.facts.map((f) => f.kind)).toEqual(["birthday"]);

    if (!merge) throw new Error("expected a merge");
    await store.split(scope, merge.id);
    const after = await store.searchPeople(scope, "");
    expect(after.map((p) => p.name).sort()).toEqual(["Sam R", "Sam Rivera"]);
    const samR = after.find((p) => p.name === "Sam R");
    const restored = samR && (await store.getPerson(scope, samR.id));
    expect(restored?.identifiers.map((i) => i.value)).toEqual([
      "sam.rivera@example.net",
    ]);
    expect(restored?.facts.map((f) => f.value)).toEqual(["--03-03"]);
    expect(await store.listMerges(scope)).toEqual([]);
    await store.close();
  });

  test("merging by hand, and splitting a merge that had an earlier merge inside it", async () => {
    const { store, scope } = await freshStore(driver);
    const card = (name: string, email: string) =>
      `BEGIN:VCARD\nVERSION:3.0\nFN:${name}\nEMAIL:${email}\nEND:VCARD\n`;
    await store.importFile(scope, {
      label: "three.vcf",
      text:
        card("A One", "a@example.com") +
        card("B Two", "b@example.com") +
        card("C Three", "c@example.com"),
    });
    const id = async (q: string) =>
      (await store.searchPeople(scope, q))[0]?.id ?? "";
    const [a, b, c] = [
      await id("a one"),
      await id("b two"),
      await id("c three"),
    ];
    await store.merge(scope, b, c); // C into B
    const outer = await store.merge(scope, a, b); // B (holding C) into A
    expect(
      (await store.getPerson(scope, a))?.identifiers.map((i) => i.value).sort(),
    ).toEqual(["a@example.com", "b@example.com", "c@example.com"]);
    // An ID that was merged away leads to the person it is now part of.
    expect((await store.getPerson(scope, c))?.id).toBe(a);

    await store.split(scope, outer);
    expect(
      (await store.getPerson(scope, a))?.identifiers.map((i) => i.value),
    ).toEqual(["a@example.com"]);
    expect(
      (await store.getPerson(scope, b))?.identifiers.map((i) => i.value).sort(),
    ).toEqual(["b@example.com", "c@example.com"]);
    await expect(store.merge(scope, a, a)).rejects.toThrow(
      "cannot be merged into themselves",
    );
    await store.close();
  });

  test("a removed fact stays removed, whatever adds it again", async () => {
    const { store, scope } = await freshStore(driver);
    const text =
      "BEGIN:VCARD\nVERSION:3.0\nFN:Ada Park\nEMAIL:ada@example.com\nEND:VCARD\n";
    await store.importFile(scope, { label: "ada.vcf", text });
    const [ada] = await store.searchPeople(scope, "ada");
    if (!ada) throw new Error("expected Ada");

    const added = await store.addFact(scope, ada.id, {
      kind: "birthday",
      value: "July 21",
      status: "captured",
      sourceKind: "conversation",
      sourceRef: "chat 42",
      quote: "Ada's birthday is July 21",
    });
    expect(added.status).toBe("added");
    expect((await store.getPerson(scope, ada.id))?.facts).toMatchObject([
      {
        kind: "birthday",
        value: "--07-21",
        status: "captured",
        source: { kind: "conversation", ref: "chat 42" },
      },
    ]);
    if (added.status !== "added") throw new Error("expected added");

    expect(await store.removeFact(scope, added.factId)).toBe(true);
    expect((await store.getPerson(scope, ada.id))?.facts).toEqual([]);
    const again = await store.addFact(scope, ada.id, {
      kind: "birthday",
      value: "1990-07-21",
      sourceKind: "conversation",
    });
    expect(again.status).toBe("removed_before");
    await store.importFile(scope, {
      label: "ada-with-birthday.vcf",
      text: text.replace("END:VCARD", "BDAY:1990-07-21\nEND:VCARD"),
    });
    expect((await store.getPerson(scope, ada.id))?.facts).toEqual([]);

    // Restoring undoes the removal: the fact is back as it was, captured and waiting for review.
    expect(await store.restoreFact(scope, added.factId)).toBe(true);
    expect(
      (await store.getPerson(scope, ada.id))?.facts.map((f) => f.status),
    ).toEqual(["captured"]);
    expect(
      (
        await store.addFact(scope, ada.id, {
          kind: "birthday",
          value: "someday",
          sourceKind: "manual",
        })
      ).status,
    ).toBe("invalid");
    await store.close();
  });

  test("two people's networks in one database never mix", async () => {
    const { store } = await freshStore(driver);
    const alice = await store.createScope("acme", "alice");
    const bob = await store.createScope("acme", "bob");
    const text = await fixture("vcard/apple-3.0.vcf");
    await store.importFile(alice, { label: "alice.vcf", text });
    // Bob's copy of the same file is his own import, not "already imported".
    expect(
      (await store.importFile(bob, { label: "bob.vcf", text })).status,
    ).toBe("imported");
    const alicePeople = await store.searchPeople(alice, "");
    const bobPeople = await store.searchPeople(bob, "");
    expect(alicePeople.map((p) => p.name)).toEqual(
      bobPeople.map((p) => p.name),
    );
    expect(alicePeople.map((p) => p.id)).not.toContain(bobPeople[0]?.id);
    const bobsSam = bobPeople.find((p) => p.name === "Sam Rivera");
    expect(bobsSam && (await store.getPerson(alice, bobsSam.id))).toBeNull();
    expect(
      bobsSam &&
        (await store
          .addFact(alice, bobsSam.id, {
            kind: "note",
            value: "x",
            sourceKind: "manual",
          })
          .catch((e: Error) => e.message)),
    ).toBe(`No person ${bobsSam?.id}`);
    await store.close();
  });

  test("an export reads back in: vCard to vCard, and CSV as a table", async () => {
    const { store, scope } = await freshStore(driver);
    await importAll(store, scope);
    const people = await store.allPeople(scope);
    const vcard = exportPeople(people, "vcard");
    const back = importContactFile(vcard);
    expect(back.format).toBe("vcard");
    expect(back.records.map((r) => r.displayName)).toEqual(
      people.map((p) => p.name),
    );
    const sam = back.records.find((r) => r.displayName === "Sam Rivera");
    expect(sam?.emails.sort()).toEqual([
      "sam.rivera@example.net",
      "sam@example.org",
    ]);
    expect(sam?.facts).toContainEqual({ kind: "birthday", value: "19850303" });
    const csv = exportPeople(people, "csv");
    expect(csv.split("\r\n")[0]).toBe(
      "Name,Emails,Phones,LinkedIn,Company,Title,Birthday,Location,Notes,Ambit ID",
    );
    const json = JSON.parse(exportPeople(people, "json"));
    expect(json).toMatchObject({ format: "ambit-export", version: 1 });
    expect(json.people).toHaveLength(6);
    await store.close();
  });
});
