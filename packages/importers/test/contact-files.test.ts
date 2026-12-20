import { describe, expect, test } from "bun:test";
import { type ContactRecord, type PeopleIndex, planImport } from "@ambit/core";
import { importContactFile, UnrecognizedContactFileError } from "../src";

const fixture = (path: string) =>
  Bun.file(new URL(`../../../fixtures/${path}`, import.meta.url)).text();

describe("LinkedIn's Connections.csv", () => {
  test("an export with emails and companies", async () => {
    const result = importContactFile(
      await fixture("linkedin/connections-full.csv"),
    );
    expect(result.format).toBe("linkedin");
    expect(result.records[0]).toEqual({
      sourceRef: "row 5",
      displayName: "Sam Rivera",
      emails: ["sam@example.org"],
      phones: [],
      linkedinUrl: "https://www.linkedin.com/in/samrivera",
      roles: [{ company: "Example Robotics, Inc.", title: "VP Engineering" }],
      facts: [],
      note: null,
      knownSince: "03 Mar 2019",
    });
    expect(result.records[2]).toMatchObject({
      displayName: "Chris Lee",
      roles: [],
      emails: [],
    });
  });

  test("the reduced export LinkedIn sends after December 20, 2026", async () => {
    const result = importContactFile(
      await fixture("linkedin/connections-reduced.csv"),
    );
    expect(result.format).toBe("linkedin");
    expect(
      result.records.map((r) => [r.displayName, r.linkedinUrl, r.knownSince]),
    ).toEqual([
      ["Sam Rivera", "https://www.linkedin.com/in/samrivera", "03 Mar 2019"],
      ["Ada Park", "https://www.linkedin.com/in/ada-park-5150", "14 Jun 2022"],
    ]);
  });
});

describe("Google Contacts CSV", () => {
  test("the current export, with several values in one cell", async () => {
    const result = importContactFile(await fixture("google/contacts-2024.csv"));
    expect(result.format).toBe("google");
    expect(result.records[0]).toEqual({
      sourceRef: "row 2",
      displayName: "Sam Rivera",
      emails: ["sam@example.org", "sam.rivera@example.net"],
      phones: ["+1 415-555-0100"],
      linkedinUrl: "https://www.linkedin.com/in/samrivera",
      roles: [{ company: "Example Robotics, Inc.", title: "VP Engineering" }],
      facts: [
        { kind: "birthday", value: "--03-03" },
        { kind: "family", value: "spouse: Jordan Rivera" },
        { kind: "anniversary", value: "2012-09-15" },
        { kind: "location", value: "San Francisco, CA, United States" },
      ],
      note: "Met at the robotics meetup.\nLikes oat milk.",
      knownSince: null,
    });
    expect(result.records[1]?.facts).toContainEqual({
      kind: "family",
      value: "child: Mateo Núñez",
    });
  });

  test("the older export's headers", async () => {
    const result = importContactFile(
      await fixture("google/contacts-legacy.csv"),
    );
    expect(result.format).toBe("google");
    expect(result.records[0]).toMatchObject({
      displayName: "Ada Park",
      emails: ["ada@example.com"],
      phones: ["+1 650 555 0123"],
      roles: [{ company: "Example Labs", title: "Director, Research" }],
      facts: [{ kind: "birthday", value: "1990-07-21" }],
    });
  });
});

describe("Outlook CSV", () => {
  test("honorifics, office lines and faxes are left out; ambiguous dates are flagged", async () => {
    const result = importContactFile(await fixture("outlook/contacts.csv"));
    expect(result.format).toBe("outlook");
    expect(result.records[0]).toMatchObject({
      displayName: "Chris Lee",
      emails: ["chris.lee@example.net"],
      phones: ["+1 917 555 0177", "+1 212 555 0142"],
      linkedinUrl: "https://linkedin.com/in/chrislee",
      roles: [{ company: "Example Ventures", title: "Partner" }],
      facts: [
        { kind: "birthday", value: "3/4/1985" },
        { kind: "family", value: "spouse: Pat Lee" },
        { kind: "location", value: "New York, NY, United States" },
      ],
      note: "Prefers mornings.",
    });
    expect(result.warnings).toEqual([
      "1 birthday or anniversary date uses numbers that could be day-first or month-first (row 2), so it is not added.",
    ]);
  });
});

test("a vCard file is recognised by its contents", async () => {
  expect(importContactFile(await fixture("vcard/apple-3.0.vcf")).format).toBe(
    "vcard",
  );
});

test("anything else is refused with what Ambit can read", () => {
  expect(() => importContactFile("name,phone\nSam,555\n")).toThrow(
    UnrecognizedContactFileError,
  );
});

/**
 * Importing the same people from four sources, in the order someone might, lands each person once.
 * The people book here applies plans the way the store does: a create adds a person, an update adds
 * the record's identifiers and companies to the person it names.
 */
describe("the same people across every source", () => {
  type Person = {
    id: string;
    name: string;
    emails: Set<string>;
    linkedin: Set<string>;
    phones: Set<string>;
    companies: Set<string>;
  };
  const people: Person[] = [];
  const index: PeopleIndex = {
    withIdentifier: async (kind, value) =>
      people
        .filter((p) => (kind === "email" ? p.emails : p.linkedin).has(value))
        .map((p) => p.id),
    withName: async (name) =>
      people
        .filter((p) => p.name === name)
        .map((p) => ({ id: p.id, companies: [...p.companies], domains: [] })),
    hasName: async (id) => people.some((p) => p.id === id && p.name !== ""),
    withNameAndPhone: async (name, phone) =>
      people
        .filter((p) => p.name === name && p.phones.has(phone))
        .map((p) => p.id),
  };
  const apply = async (record: ContactRecord) => {
    const plan = await planImport(index, record);
    if (plan.action === "skip") return plan;
    let person =
      plan.action === "update"
        ? people.find((p) => p.id === plan.personId)
        : undefined;
    if (!person) {
      person = {
        id: `p${people.length + 1}`,
        name: plan.keys.nameKey ?? "",
        emails: new Set(),
        linkedin: new Set(),
        phones: new Set(),
        companies: new Set(),
      };
      people.push(person);
    }
    for (const id of plan.keys.identifiers) {
      const into = {
        email: person.emails,
        linkedin: person.linkedin,
        phone: person.phones,
      }[id.kind];
      into.add(id.value);
    }
    for (const key of plan.keys.companyKeys) person.companies.add(key);
    return plan;
  };

  test("each person is one person, whichever file they came from", async () => {
    for (const path of [
      "linkedin/connections-reduced.csv",
      "linkedin/connections-full.csv",
      "google/contacts-2024.csv",
      "google/contacts-legacy.csv",
      "vcard/apple-3.0.vcf",
      "vcard/contacts-4.0.vcf",
      "outlook/contacts.csv",
    ]) {
      for (const record of importContactFile(await fixture(path)).records)
        await apply(record);
    }
    const names = people.map((p) => p.name).sort();
    expect(names).toEqual([
      "ada park",
      "chris lee",
      "front desk",
      "jose nunez",
      "sam rivera",
      "unfinished card",
    ]);
    const sam = people.find((p) => p.name === "sam rivera");
    expect([...(sam?.emails ?? [])].sort()).toEqual([
      "sam.rivera@example.net",
      "sam@example.org",
    ]);
    expect([...(sam?.linkedin ?? [])]).toEqual([
      "https://www.linkedin.com/in/samrivera",
    ]);
    // Ada: a LinkedIn profile from LinkedIn, matched by name and company to her Google entry's email.
    const ada = people.find((p) => p.name === "ada park");
    expect([...(ada?.linkedin ?? [])]).toEqual([
      "https://www.linkedin.com/in/ada-park-5150",
    ]);
    expect([...(ada?.emails ?? [])]).toEqual(["ada@example.com"]);
    // Chris: only a LinkedIn profile on LinkedIn, then Outlook's address book adds his email.
    const chris = people.find((p) => p.name === "chris lee");
    expect([...(chris?.emails ?? [])]).toEqual(["chris.lee@example.net"]);
  });
});
