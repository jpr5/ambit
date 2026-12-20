import { describe, expect, test } from "bun:test";
import { factKey, type PeopleIndex, planImport } from "@ambit/core";
import { parseVCards, splitEscaped } from "../src";

const fixture = (name: string) =>
  Bun.file(new URL(`../../../fixtures/vcard/${name}`, import.meta.url)).text();

const nobodyKnown: PeopleIndex = {
  withIdentifier: async () => [],
  withNameAt: async () => [],
  hasName: async () => false,
  withNameAndPhone: async () => [],
};

describe("an Apple Contacts export (vCard 3.0)", async () => {
  const { records, warnings } = parseVCards(await fixture("apple-3.0.vcf"));

  test("every card is read, with nothing to warn about", () => {
    expect(records.map((r) => r.sourceRef)).toEqual([
      "card 1",
      "card 2",
      "card 3",
    ]);
    expect(warnings).toEqual([]);
  });

  test("a full card keeps everything Ambit uses", () => {
    expect(records[0]).toEqual({
      sourceRef: "card 1",
      displayName: "Sam Rivera",
      emails: ["sam@example.org", "sam.rivera@example.net"],
      phones: ["+1 (415) 555-0100"],
      linkedinUrl: "https://www.linkedin.com/in/samrivera/",
      roles: [{ company: "Example Robotics, Inc.", title: "VP Engineering" }],
      facts: [
        { kind: "family", value: "spouse: Jordan Rivera" },
        { kind: "birthday", value: "1985-03-03" },
        { kind: "location", value: "San Francisco, CA, United States" },
      ],
      note: "Met at the robotics meetup.\nLikes oat milk; hates mornings.",
      knownSince: null,
    });
  });

  test("a card with no FN is named from N, without the title", () => {
    expect(records[1]?.displayName).toBe("Ada Park");
  });

  test("each card becomes a new person when nobody is known yet", async () => {
    const plans = await Promise.all(
      records.map((record) => planImport(nobodyKnown, record)),
    );
    expect(plans.map((plan) => plan.action)).toEqual([
      "create",
      "create",
      "create",
    ]);
    const first = plans[0];
    if (first?.action !== "create") throw new Error("expected a create");
    expect(first.keys.identifiers).toEqual([
      { kind: "email", value: "sam@example.org" },
      { kind: "email", value: "sam.rivera@example.net" },
      { kind: "linkedin", value: "https://www.linkedin.com/in/samrivera" },
      { kind: "phone", value: "+14155550100" },
    ]);
    expect(first.keys.companyKeys).toEqual(["example robotics", "example"]);
  });
});

describe("a vCard 4.0 file", async () => {
  const { records, warnings } = parseVCards(await fixture("contacts-4.0.vcf"));

  test("URI values, partial dates and RELATED are read", () => {
    expect(records[0]).toMatchObject({
      displayName: "José Núñez",
      phones: ["+44-20-7946-0958"],
      linkedinUrl: "https://uk.linkedin.com/in/jose-nunez?trk=public",
      roles: [{ company: "Example Robotics", title: "Head of Sales" }],
      facts: [
        { kind: "birthday", value: "--0412" },
        { kind: "anniversary", value: "20100619" },
        { kind: "family", value: "child: Lucía Núñez" },
        { kind: "location", value: "Madrid, Spain" },
      ],
    });
    expect(factKey("birthday", "--0412")).toBe("birthday:--04-12");
  });

  test("a card cut off at the end of the file is still read, with a warning", () => {
    expect(records[1]).toMatchObject({
      displayName: "Unfinished Card",
      emails: ["unfinished@example.com"],
    });
    expect(warnings).toEqual([
      "card 2: the file ended before END:VCARD; read what was there",
    ]);
  });
});

test("escaped separators stay inside their component", () => {
  expect(splitEscaped("Rivera\\; Jr.;Sam;;;", ";")).toEqual([
    "Rivera; Jr.",
    "Sam",
    "",
    "",
    "",
  ]);
  expect(splitEscaped("a\\,b\\nc\\\\d", ",")).toEqual(["a,b\nc\\d"]);
});

test("Windows line endings and a byte-order mark are handled", () => {
  const text =
    "\uFEFFBEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ada\r\n  Park\r\nEND:VCARD\r\n";
  expect(parseVCards(text).records[0]?.displayName).toBe("Ada Park");
});
