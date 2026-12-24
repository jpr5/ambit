/**
 * The questions a network is for, on a real database: who is where, who knows whom, who could
 * introduce you, who on a list you know, and who could help. Everyone here is invented.
 */
import { describe, expect, test } from "bun:test";
import {
  type FoundInteraction,
  interactionFromEvent,
  interactionFromMail,
} from "@ambit/core";
import { type Driver, drivers, freshStore } from "./helpers";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 18);
const ME = new Set(["me@example.com"]);

const CONTACTS = `First Name,Last Name,URL,Email Address,Company,Position,Connected On
Maya,Chen,https://www.linkedin.com/in/mayachen,maya@example.org,Harbor Labs,Product Lead,01 Mar 2020
Devin,Patel,https://www.linkedin.com/in/devinpatel,,Relay Studio,Founder,02 Mar 2021
Lena,Ortiz,https://www.linkedin.com/in/lenaortiz,lena@example.net,Fieldwork,Design Director,03 Mar 2022
Sam,Lee,https://www.linkedin.com/in/samlee,,Rover Example,Engineer,04 Mar 2022
Joseph,Young,https://www.linkedin.com/in/josephyoung,,Northwind,Account Executive,05 Mar 2022
`;

function kept(
  result: ReturnType<typeof interactionFromMail>,
): FoundInteraction {
  if ("skipped" in result) throw new Error(`skipped: ${result.skipped}`);
  return result;
}
const sent = (id: string, to: string, daysAgo: number, subject = id) =>
  kept(
    interactionFromMail(
      {
        id,
        at: NOW - daysAgo * DAY,
        headers: { From: "me@example.com", To: to, Subject: subject },
      },
      ME,
    ),
  );
const met = (id: string, who: string[], daysAgo: number, title = id) =>
  kept(
    interactionFromEvent(
      {
        id,
        status: "confirmed",
        start: NOW - daysAgo * DAY,
        title,
        attendees: [
          { email: "me@example.com", self: true, response: "accepted" },
          ...who.map((email) => ({ email })),
        ],
      },
      ME,
    ),
  );

/** Five contacts, and mail and meetings with some of them. */
async function network(driver: Driver) {
  const { store, scope } = await freshStore(driver);
  await store.importFile(scope, { label: "Connections.csv", text: CONTACTS });
  const mail = await store.connect(scope, "google", "me@example.com");
  await store.recordInteractions(scope, mail.sourceId, [
    ...Array.from({ length: 12 }, (_, i) =>
      sent(`maya${i}`, "maya@example.org", 3 + i * 9, "Pricing for the pilot"),
    ),
    sent("lena1", "lena@example.net", 40),
    met("planning", ["maya@example.org", "greg@pioneer.example"], 30),
  ]);
  const id = async (name: string) => {
    const [person] = await store.searchPeople(scope, name);
    if (!person) throw new Error(`no ${name}`);
    return person.id;
  };
  return { store, scope, mail, id };
}

describe.each(drivers)("on $name", (driver) => {
  test("people in a place: their latest location, and who has none", async () => {
    const { store, scope, id } = await network(driver);
    const at = (person: string, value: string, asOf?: string) =>
      store.addFact(scope, person, {
        kind: "location",
        value,
        status: "captured",
        sourceKind: "research",
        sourceRef: "https://example.org/about",
        ...(asOf ? { asOf } : {}),
      });
    await at(await id("Devin Patel"), "Santa Monica, California", "2026-10");
    // Lena moved away: the dated move beats where she was, whichever was saved first.
    await at(await id("Lena Ortiz"), "Denver, Colorado", "2026-11");
    await at(await id("Lena Ortiz"), "Los Angeles", "2023");
    await at(await id("Joseph Young"), "Atlanta, Georgia");

    const found = await store.peopleIn(
      scope,
      ["LA", "Los Angeles", "Santa Monica"],
      { now: NOW },
    );
    expect(found.people.map((p) => [p.name, p.location, p.confirmed])).toEqual([
      ["Devin Patel", "Santa Monica, California", false],
    ]);
    expect(found.located).toBe(3);
    expect(found.notLocated[0]?.name).toBe("Maya Chen");
    expect(found.notLocated.map((p) => p.name)).not.toContain("Lena Ortiz");
    await store.close();
  });

  test("research keeps its page and date, waits for review, and stays removed", async () => {
    const { store, scope, id } = await network(driver);
    const devin = await id("Devin Patel");
    const news = {
      kind: "news" as const,
      value: "Hired four designers this year",
      status: "captured" as const,
      sourceKind: "research" as const,
      sourceRef: "https://example.org/relay",
      asOf: "2026-11",
    };
    const added = await store.addFact(scope, devin, news);
    expect(added.status).toBe("added");
    expect((await store.getPerson(scope, devin))?.facts[0]).toMatchObject({
      status: "captured",
      asOf: "2026-11",
      source: { kind: "research", ref: "https://example.org/relay" },
    });
    expect((await store.factsToReview(scope))[0]?.asOf).toBe("2026-11");
    if (added.status === "added") await store.removeFact(scope, added.factId);
    expect((await store.addFact(scope, devin, news)).status).toBe(
      "removed_before",
    );
    expect(
      (await store.addFact(scope, devin, { ...news, value: "x", asOf: "soon" }))
        .status,
    ).toBe("invalid");
    await store.close();
  });

  test("a link between two people follows a merge, comes back on a split, and stays taken back", async () => {
    const { store, scope, id } = await network(driver);
    const [maya, devin, lena] = [
      await id("Maya Chen"),
      await id("Devin Patel"),
      await id("Lena Ortiz"),
    ];
    const said = {
      how: "worked together",
      sourceKind: "conversation" as const,
    };
    const { linkId } = await store.linkPeople(scope, maya, devin, said);
    expect((await store.linkPeople(scope, devin, maya, said)).status).toBe(
      "exists",
    );
    expect(
      (await store.getPerson(scope, devin))?.knows.map((k) => k.person.name),
    ).toEqual(["Maya Chen"]);

    const merge = await store.merge(scope, lena, devin);
    expect(
      (await store.getPerson(scope, lena))?.knows.map((k) => k.person.name),
    ).toEqual(["Maya Chen"]);
    expect((await store.linkPeople(scope, lena, maya, said)).status).toBe(
      "exists",
    );
    await store.split(scope, merge);
    expect((await store.getPerson(scope, lena))?.knows).toEqual([]);
    expect((await store.getPerson(scope, devin))?.knows).toHaveLength(1);

    expect(await store.unlinkPeople(scope, linkId)).toBe(true);
    expect((await store.getPerson(scope, maya))?.knows).toEqual([]);
    expect((await store.linkPeople(scope, maya, devin, said)).status).toBe(
      "removed_before",
    );
    // By hand, the user can change their mind.
    expect(
      (
        await store.linkPeople(scope, maya, devin, {
          how: "old friends",
          sourceKind: "manual",
        })
      ).status,
    ).toBe("added");
    expect((await store.getPerson(scope, maya))?.knows[0]?.how).toBe(
      "old friends",
    );
    expect(store.linkPeople(scope, maya, maya, said)).rejects.toThrow(
      "two different people",
    );
    await store.close();
  });

  test("mutual contacts come from links and from small meetings, with why", async () => {
    const { store, scope, id } = await network(driver);
    const greg = await id("greg@pioneer.example");
    await store.linkPeople(scope, greg, await id("Devin Patel"), {
      how: "met at a founder dinner",
      sourceKind: "research",
      sourceRef: "https://example.org/dinner",
    });
    const mutual = await store.mutualContacts(scope, greg, 20, NOW);
    expect(mutual.map((m) => [m.person.name, m.why])).toEqual([
      ["Devin Patel", "met at a founder dinner (https://example.org/dinner)"],
      ["Maya Chen", "on 1 meeting together with you, last 2026-11-18"],
    ]);
    await store.close();
  });

  test("introductions: who is there already, and who could introduce you", async () => {
    const { store, scope, id } = await network(driver);
    const [maya, sam] = [await id("Maya Chen"), await id("Sam Lee")];
    await store.linkPeople(scope, maya, sam, {
      how: "worked together",
      sourceKind: "conversation",
    });
    await store.addFact(scope, await id("Joseph Young"), {
      kind: "affiliation",
      value: "On the board of Rover Example",
      sourceKind: "research",
      sourceRef: "https://example.org/board",
    });
    const found = await store.introductions(
      scope,
      { company: "Rover Example, Inc." },
      10,
      NOW,
    );
    expect(found.direct.map((p) => [p.name, p.why]).sort()).toEqual([
      ["Joseph Young", "On the board of Rover Example"],
      ["Sam Lee", null],
    ]);
    expect(found.through.map((t) => [t.person.name, t.to.name, t.why])).toEqual(
      [["Maya Chen", "Sam Lee", "worked together"]],
    );
    const toSam = await store.introductions(scope, { personId: sam }, 10, NOW);
    expect(toSam.through.map((t) => t.person.name)).toEqual(["Maya Chen"]);
    await store.close();
  });

  test("who could help: facts, titles, tags and subjects, best match first", async () => {
    const { store, scope, id } = await network(driver);
    await store.addFact(scope, await id("Devin Patel"), {
      kind: "news",
      value: "Hired four designers, the first a design lead",
      sourceKind: "research",
      sourceRef: "https://example.org/relay",
      asOf: "2026",
    });
    const names = async (...phrases: string[]) =>
      (await store.searchKnowledge(scope, phrases, 20, NOW)).map(
        (f) => f.person.name,
      );
    expect(await names("design lead", "hired designers", "design")).toEqual([
      "Devin Patel",
      "Lena Ortiz",
    ]);
    const [pricing] = await store.searchKnowledge(scope, ["pricing"], 20, NOW);
    expect(pricing?.person.name).toBe("Maya Chen");
    // Twelve mails with one subject are one reason, not twelve.
    expect(pricing?.matches).toHaveLength(1);
    await store.tag(scope, await id("Sam Lee"), "Climbing");
    expect(await names("climbing")).toEqual(["Sam Lee"]);
    expect(await names("astronaut")).toEqual([]);
    await store.close();
  });

  test("a guest list: known, to check, and strangers", async () => {
    const { store, scope } = await network(driver);
    const guests = await store.matchGuests(
      scope,
      [
        { email: "Maya@Example.org" },
        { name: "Joe Young" },
        { name: "Sam Lee", company: "Rover Example" },
        { name: "Devin Patel", company: "Other Works" },
        { name: "Nobody Known" },
        { name: "Lena" },
      ],
      NOW,
    );
    expect(guests.map((g) => [g.status, g.people[0]?.name])).toEqual([
      ["known", "Maya Chen"],
      ["check", "Joseph Young"],
      ["known", "Sam Lee"],
      ["check", "Devin Patel"],
      ["not_found", undefined],
      ["not_found", undefined],
    ]);
    expect(guests[0]?.people[0]?.score).toBeGreaterThan(0);
    expect(guests[0]?.people[0]?.lastContact).toBe(NOW - 3 * DAY);
    await store.close();
  });

  test("who to look up: the group asked for, soonest meeting first, and again when stale", async () => {
    const { store, scope, mail, id } = await network(driver);
    await store.recordInteractions(scope, mail.sourceId, [
      met("soon", ["lena@example.net"], -20),
      met("far", ["ada.reed@example.net"], -100),
    ]);
    const names = async (
      group: Parameters<typeof store.lookupQueue>[1],
      now = NOW,
    ) =>
      (await store.lookupQueue(scope, group, { now })).next.map(
        (p) => p.name ?? p.email,
      );
    expect(await names({ meetingMonths: 3 })).toEqual(["Lena Ortiz"]);
    expect(await names({ meetingMonths: 4 })).toEqual([
      "Lena Ortiz",
      "ada.reed@example.net",
    ]);
    // Greg is only an address, greg@: there is no full name to look up.
    const lately = await store.lookupQueue(
      scope,
      { metMonths: 3, emailedMonths: 12 },
      { now: NOW },
    );
    expect(lately).toMatchObject({ inGroup: 2, leftOut: 1, due: 2 });
    expect(lately.next.map((p) => p.name)).toEqual(["Lena Ortiz", "Maya Chen"]);
    expect(await names({ company: "Relay Studio" })).toEqual(["Devin Patel"]);

    const lena = await id("Lena Ortiz");
    const devin = await id("Devin Patel");
    await store.markLookedUp(scope, lena, 0);
    expect(await names({ meetingMonths: 3 })).toEqual([]);
    // Looked up under another entry counts once the two are one.
    const merge = await store.merge(scope, devin, lena);
    expect(await names({ company: "Relay Studio" })).toEqual([]);
    await store.split(scope, merge);
    expect(await names({ company: "Relay Studio" })).toEqual(["Devin Patel"]);
    expect(await names({ company: "Fieldwork" }, NOW + 91 * DAY)).toEqual([
      "Lena Ortiz",
    ]);

    await store.setCloseness(scope, devin, "do_not_suggest");
    expect(await names({ company: "Relay Studio" })).toEqual([]);
    await store.close();
  });

  test("pages kept for a person: once each, through a merge and a split, and gone when removed", async () => {
    const { store, scope, id } = await network(driver);
    const lena = await id("Lena Ortiz");
    const devin = await id("Devin Patel");
    const site = { kind: "site" as const, url: "https://lena.example.net/" };
    const urls = async (person: string) =>
      (await store.getPerson(scope, person))?.pages.map((p) => p.url);
    expect(await store.savePages(scope, lena, [site, site])).toBe(1);
    expect(await store.savePages(scope, devin, [site])).toBe(1);
    const [page] = (await store.getPerson(scope, lena))?.pages ?? [];
    await store.pageRead(scope, page?.id ?? "", "abc");
    const merge = await store.merge(scope, devin, lena);
    expect((await store.getPerson(scope, devin))?.pages).toMatchObject([
      { url: site.url, digest: "abc" },
    ]);
    await store.split(scope, merge);
    expect(await urls(lena)).toEqual([site.url]);

    expect(await store.removePage(scope, page?.id ?? "")).toBe(true);
    expect(await store.removePage(scope, page?.id ?? "")).toBe(false);
    expect(await store.savePages(scope, lena, [site])).toBe(0);
    expect(await urls(lena)).toEqual([]);
    expect(await urls(devin)).toEqual([site.url]);
    await store.close();
  });

  test("a brief says who else knows each person, without those in the room", async () => {
    const { store, scope, mail, id } = await network(driver);
    await store.linkPeople(
      scope,
      await id("greg@pioneer.example"),
      await id("Devin Patel"),
      { how: "met at a founder dinner", sourceKind: "conversation" },
    );
    await store.recordInteractions(scope, mail.sourceId, [
      met("next", ["maya@example.org", "greg@pioneer.example"], -1),
    ]);
    const brief = await store.meetingBrief(scope, undefined, { now: NOW });
    const greg = brief?.attendees.find((a) =>
      a.person.identifiers.some((i) => i.value === "greg@pioneer.example"),
    );
    expect(greg?.mutual.map((m) => m.person.name)).toEqual(["Devin Patel"]);
    await store.close();
  });
});
