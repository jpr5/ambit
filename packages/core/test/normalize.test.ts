import { describe, expect, test } from "bun:test";
import {
  companyKey,
  domainCompanyKey,
  domainFitsCompany,
  nameKey,
  normalizeEmail,
  normalizeLinkedInUrl,
  normalizePhone,
  workDomain,
} from "../src";

describe("normalizeEmail", () => {
  test.each([
    ["Sam@Example.org", "sam@example.org"],
    [" mailto:ada@example.com ", "ada@example.com"],
    ["not an email", null],
    ["sam@localhost", null],
    ["Sam Rivera <sam@example.org>", null],
  ])("%p → %p", (raw, expected) => {
    expect(normalizeEmail(raw)).toBe(expected);
  });
});

describe("workDomain", () => {
  test("personal mail says nothing about work", () => {
    expect(workDomain("sam@gmail.com")).toBeNull();
    expect(workDomain("sam@example.org")).toBe("example.org");
  });
});

describe("normalizeLinkedInUrl", () => {
  test.each([
    [
      "https://www.linkedin.com/in/samrivera/",
      "https://www.linkedin.com/in/samrivera",
    ],
    [
      "http://uk.linkedin.com/in/SamRivera?trk=profile",
      "https://www.linkedin.com/in/samrivera",
    ],
    [
      "linkedin.com/in/sam-rivera-12345",
      "https://www.linkedin.com/in/sam-rivera-12345",
    ],
    [
      "https://www.linkedin.com/in/jos%C3%A9-n%C3%BA%C3%B1ez",
      "https://www.linkedin.com/in/jos%C3%A9-n%C3%BA%C3%B1ez",
    ],
    ["https://www.linkedin.com/company/acme", null],
    ["https://example.com/in/samrivera", null],
    ["", null],
  ])("%p → %p", (raw, expected) => {
    expect(normalizeLinkedInUrl(raw)).toBe(expected);
  });
});

describe("normalizePhone", () => {
  test.each([
    ["+1 (415) 555-0100", "+14155550100"],
    ["tel:+44-20-7946-0958", "+442079460958"],
    ["415.555.0100", "4155550100"],
    ["ext 12", null],
  ])("%p → %p", (raw, expected) => {
    expect(normalizePhone(raw)).toBe(expected);
  });
});

describe("nameKey", () => {
  test("accents, case, punctuation, titles and suffixes do not matter", () => {
    expect(nameKey("Dr. José Núñez, Jr.")).toBe("jose nunez");
    expect(nameKey("  SAM   rivera ")).toBe("sam rivera");
    expect(nameKey("O'Brien-Smith, Ann")).toBe("o brien smith ann");
  });
});

describe("companyKey", () => {
  test("legal suffixes and punctuation do not matter", () => {
    expect(companyKey("Acme, Inc.")).toBe("acme");
    expect(companyKey("ACME Corporation")).toBe("acme");
    expect(companyKey("Société Générale S.A.")).toBe("societe generale s a");
    expect(companyKey("Inc")).toBe("inc");
  });
});

describe("domainFitsCompany", () => {
  test("a domain fits a company named the same, by a long prefix, or by its initials", () => {
    expect(
      domainFitsCompany(
        "examplepartners.com",
        companyKey("Example Partners LLC"),
      ),
    ).toBe(true);
    expect(
      domainFitsCompany("flyfish.example", companyKey("Flyfish Partners")),
    ).toBe(true);
    expect(
      domainFitsCompany("exlaw.example", companyKey("Example Xavier LLP")),
    ).toBe(true);
    expect(
      domainFitsCompany("jazz.example", companyKey("Student Outdoor Group")),
    ).toBe(false);
    expect(domainFitsCompany("acme.example", companyKey("Acme Robotics"))).toBe(
      false,
    );
    expect(domainFitsCompany("gmail.com", companyKey("Gmail"))).toBe(false);
  });
});

describe("domainCompanyKey", () => {
  test.each([
    ["acme.com", "acme"],
    ["mail.acme.co.uk", "acme"],
    ["eng.acme.io", "acme"],
    ["localhost", null],
  ])("%p → %p", (domain, expected) => {
    expect(domainCompanyKey(domain)).toBe(expected);
  });
});
