import { describe, expect, test } from "bun:test";
import {
  type ContactRecord,
  companyKeysOf,
  emptyContact,
  nameKey,
  normalizeEmail,
  normalizeLinkedInUrl,
  normalizePhone,
  type PeopleIndex,
  planImport,
} from "../src";

/** A person as a store holds them: the raw values a store would keep and index. */
type Known = {
  id: string;
  name: string;
  emails?: string[];
  linkedin?: string;
  phones?: string[];
  companies?: string[];
};

/** An index over known people, keyed exactly as a store keys them. */
function indexOf(people: Known[]): PeopleIndex {
  const norm = people.map((p) => {
    const emails = (p.emails ?? []).flatMap((e) => normalizeEmail(e) ?? []);
    return {
      id: p.id,
      name: nameKey(p.name),
      emails,
      linkedin: p.linkedin ? normalizeLinkedInUrl(p.linkedin) : null,
      phones: (p.phones ?? []).flatMap((x) => normalizePhone(x) ?? []),
      companies: companyKeysOf(p.companies ?? [], emails),
    };
  });
  return {
    withIdentifier: (kind, value) =>
      norm
        .filter((p) => (kind === "email" ? p.emails.includes(value) : p.linkedin === value))
        .map((p) => p.id),
    withNameAt: (name, company) =>
      norm.filter((p) => p.name === name && p.companies.includes(company)).map((p) => p.id),
    withNameAndPhone: (name, phone) =>
      norm.filter((p) => p.name === name && p.phones.includes(phone)).map((p) => p.id),
  };
}

function contact(fields: Partial<ContactRecord>): ContactRecord {
  return { ...emptyContact("card 1"), ...fields };
}

describe("planImport", () => {
  test("a record with nothing to go on is skipped", () => {
    expect(planImport(indexOf([]), contact({}))).toEqual({
      action: "skip",
      why: "nothing_to_identify",
    });
  });

  test("a new person when nobody matches", () => {
    const plan = planImport(
      indexOf([{ id: "p1", name: "Ada Park", emails: ["ada@example.com"] }]),
      contact({ displayName: "Sam Rivera", emails: ["Sam@Example.org"] }),
    );
    expect(plan.action).toBe("create");
    if (plan.action !== "create") return;
    expect(plan.keys.identifiers).toEqual([{ kind: "email", value: "sam@example.org" }]);
    expect(plan.lookalikes).toEqual([]);
  });

  test("the same email is the same person, whatever the case", () => {
    const plan = planImport(
      indexOf([{ id: "p1", name: "Sam Rivera", emails: ["sam@example.org"] }]),
      contact({ displayName: "Samuel Rivera", emails: ["  SAM@example.org "] }),
    );
    expect(plan).toMatchObject({
      action: "update",
      personId: "p1",
      matchedBy: { by: "email", value: "sam@example.org" },
      merges: [],
    });
  });

  test("the same LinkedIn profile is the same person, however the address is written", () => {
    const plan = planImport(
      indexOf([{ id: "p1", name: "Sam Rivera", linkedin: "https://www.linkedin.com/in/samrivera/" }]),
      contact({ displayName: "Sam Rivera", linkedinUrl: "uk.linkedin.com/in/SamRivera?trk=x" }),
    );
    expect(plan).toMatchObject({
      action: "update",
      personId: "p1",
      matchedBy: { by: "linkedin", value: "https://www.linkedin.com/in/samrivera" },
    });
  });

  test("a record holding two known people's identifiers merges them, keeping the reason", () => {
    const plan = planImport(
      indexOf([
        { id: "work", name: "Sam Rivera", emails: ["sam@example.org"] },
        { id: "home", name: "Sam R", emails: ["sam.rivera@gmail.com"] },
      ]),
      contact({ displayName: "Sam Rivera", emails: ["sam@example.org", "sam.rivera@gmail.com"] }),
    );
    expect(plan).toMatchObject({
      action: "update",
      personId: "work",
      merges: [{ personId: "home", matchedBy: { by: "email", value: "sam.rivera@gmail.com" } }],
    });
  });

  test("the person holding more of the record's identifiers is kept", () => {
    const plan = planImport(
      indexOf([
        { id: "thin", name: "Sam", emails: ["sam@example.org"] },
        {
          id: "full",
          name: "Sam Rivera",
          emails: ["s.rivera@example.net"],
          linkedin: "linkedin.com/in/samrivera",
        },
      ]),
      contact({
        displayName: "Sam Rivera",
        emails: ["sam@example.org", "s.rivera@example.net"],
        linkedinUrl: "https://linkedin.com/in/samrivera",
      }),
    );
    expect(plan).toMatchObject({ action: "update", personId: "full", merges: [{ personId: "thin" }] });
  });

  test("the same name at the same company is the same person", () => {
    const plan = planImport(
      indexOf([{ id: "p1", name: "Dr. José Núñez", companies: ["Acme, Inc."] }]),
      contact({ displayName: "jose nunez", roles: [{ company: "ACME", title: "CTO" }] }),
    );
    expect(plan).toMatchObject({
      action: "update",
      personId: "p1",
      matchedBy: { by: "name_and_company", name: "jose nunez", company: "acme" },
    });
  });

  test("a work email's domain counts as the company, a personal one does not", () => {
    const known = indexOf([{ id: "p1", name: "Ada Park", emails: ["ada@acme.co.uk"] }]);
    expect(planImport(known, contact({ displayName: "Ada Park", roles: [{ company: "Acme Ltd", title: null }] }))).toMatchObject({
      action: "update",
      personId: "p1",
    });
    const personal = indexOf([{ id: "p1", name: "Ada Park", emails: ["ada.park@gmail.com"] }]);
    expect(planImport(personal, contact({ displayName: "Ada Park", roles: [{ company: "Gmail", title: null }] })).action).toBe(
      "create",
    );
  });

  test("two people fitting equally make a new person and are named, never guessed between", () => {
    const plan = planImport(
      indexOf([
        { id: "a", name: "Chris Lee", companies: ["Acme"] },
        { id: "b", name: "Chris Lee", companies: ["Acme"] },
      ]),
      contact({ displayName: "Chris Lee", roles: [{ company: "Acme", title: null }] }),
    );
    expect(plan).toMatchObject({ action: "create", lookalikes: ["a", "b"] });
  });

  test("the same name alone is never enough", () => {
    const plan = planImport(indexOf([{ id: "p1", name: "Chris Lee" }]), contact({ displayName: "Chris Lee" }));
    expect(plan).toMatchObject({ action: "create", lookalikes: [] });
  });

  test("the same name and phone number is the same person", () => {
    const plan = planImport(
      indexOf([{ id: "p1", name: "Chris Lee", phones: ["+1 (415) 555-0100"] }]),
      contact({ displayName: "Chris Lee", phones: ["+1 415 555 0100"] }),
    );
    expect(plan).toMatchObject({
      action: "update",
      personId: "p1",
      matchedBy: { by: "name_and_phone", phone: "+14155550100" },
    });
  });

  test("a phone number alone never matches: offices share them", () => {
    const plan = planImport(
      indexOf([{ id: "p1", name: "Front Desk", phones: ["+1 415 555 0100"] }]),
      contact({ displayName: "Chris Lee", phones: ["+1 415 555 0100"] }),
    );
    expect(plan.action).toBe("create");
  });

  test("importing the same record twice lands on the same person", () => {
    const record = contact({ displayName: "Sam Rivera", emails: ["sam@example.org"] });
    const first = planImport(indexOf([]), record);
    expect(first.action).toBe("create");
    const again = planImport(indexOf([{ id: "p1", name: "Sam Rivera", emails: ["sam@example.org"] }]), record);
    expect(again).toMatchObject({ action: "update", personId: "p1", merges: [] });
  });
});
