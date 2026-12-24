/**
 * Mail and meetings, tied to people: who they add, how they score, who has gone quiet, and tags,
 * closeness and the review of captured facts. On a real database, through the same rules a sync uses.
 */
import { describe, expect, test } from "bun:test";
import {
  type FoundInteraction,
  interactionFromEvent,
  interactionFromMail,
} from "@ambit/core";
import { drivers, freshStore, importAll } from "./helpers";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 18);
const ME = new Set(["me@example.com"]);

function found(
  result: ReturnType<typeof interactionFromMail>,
): FoundInteraction {
  if ("skipped" in result) throw new Error(`skipped: ${result.skipped}`);
  return result;
}

const sent = (id: string, to: string, daysAgo: number) =>
  found(
    interactionFromMail(
      {
        id,
        at: NOW - daysAgo * DAY,
        headers: { From: "me@example.com", To: to, Subject: id },
      },
      ME,
    ),
  );

const received = (id: string, from: string, daysAgo: number) =>
  found(
    interactionFromMail(
      {
        id,
        at: NOW - daysAgo * DAY,
        headers: { From: from, To: "me@example.com" },
      },
      ME,
    ),
  );

describe.each(drivers)("on $name", (driver) => {
  test("a name that arrives after the address still finds the person it belongs to", async () => {
    const { store, scope } = await freshStore(driver);
    await store.importFile(scope, {
      label: "role.vcf",
      text: "BEGIN:VCARD\nVERSION:3.0\nFN:Dana Reed\nORG:Example\nTITLE:Head of Design\nEND:VCARD\n",
    });
    const mail = await store.connect(scope, "google", "me@example.com");
    await store.recordInteractions(scope, mail.sourceId, [
      sent("m1", "dana@example.com", 10),
    ]);
    expect((await store.stats(scope)).people).toBe(2);
    await store.recordInteractions(scope, mail.sourceId, [
      received("m2", "Dana Reed <dana@example.com>", 9),
    ]);
    const dana = await store.searchPeople(scope, "Dana Reed");
    expect(dana).toHaveLength(1);
    const view = await store.getPerson(scope, dana[0]?.id ?? "");
    expect(view?.roles).toEqual([
      { company: "Example", title: "Head of Design" },
    ]);
    const [merge] = await store.listMerges(scope);

    // Split by hand, they stay apart however much mail follows.
    await store.split(scope, merge?.id ?? "");
    await store.recordInteractions(scope, mail.sourceId, [
      received("m3", "Dana Reed <dana@example.com>", 8),
    ]);
    expect(await store.searchPeople(scope, "Dana Reed")).toHaveLength(2);
    await store.close();
  });

  test("mail you sent adds people; mail from strangers does not; mail from people you know counts", async () => {
    const { store, scope } = await freshStore(driver);
    await importAll(store, scope);
    const gmail = await store.connect(scope, "google", "Me@Example.com");
    expect(gmail).toMatchObject({
      provider: "google",
      account: "me@example.com",
      status: "connected",
    });

    const report = await store.recordInteractions(scope, gmail.sourceId, [
      sent("m1", "Robin Hale <robin@example.net>", 10),
      received("m2", "Stranger <stranger@example.com>", 9),
      received("m3", "Sam <SAM@example.org>", 8),
    ]);
    expect(report).toEqual({ added: 2, newPeople: 1, unknownSkipped: 1 });

    const names = (await store.searchPeople(scope, "")).map((p) => p.name);
    expect(names).toContain("Robin Hale");
    expect(names).not.toContain("Stranger");

    // The same messages again, as a resumed sync would send them: nothing doubles.
    expect(
      await store.recordInteractions(scope, gmail.sourceId, [
        sent("m1", "robin@example.net", 10),
        received("m3", "sam@example.org", 8),
      ]),
    ).toEqual({ added: 0, newPeople: 0, unknownSkipped: 0 });

    const [sam] = await store.searchPeople(scope, "Sam Rivera");
    const page = await store.getPerson(scope, sam?.id ?? "");
    // The account is one source on Sam's page however many messages it holds.
    expect(
      page?.appearances.filter((a) => a.source === "me@example.com"),
    ).toHaveLength(1);
    expect(page?.relationship.computed.window).toMatchObject({
      emailsReceived: 1,
    });
  });

  test("colleagues share your mailbox's work domain, work domains are counted, and scores say where history starts", async () => {
    const { store, scope } = await freshStore(driver);
    const gmail = await store.connect(scope, "google", "me@example.com");
    await store.recordInteractions(scope, gmail.sourceId, [
      sent("c1", "Ada Park <ada@example.com>", 12),
      sent("c2", "Ada Park <ada@eu.example.com>", 11),
      sent("c3", "Robin Hale <robin@example.org>", 10),
    ]);
    const all = await store.strongest(scope, 10, NOW);
    expect(all.map((p) => [p.name, p.colleague ?? false])).toEqual([
      ["Ada Park", true],
      ["Robin Hale", false],
    ]);
    expect(all[0]?.explanation).toContain(
      `since ${new Date(NOW - 12 * DAY).toISOString().slice(0, 10)}`,
    );
    const outside = await store.strongest(scope, 10, NOW, {
      outsideMyCompany: true,
    });
    expect(outside.map((p) => p.name)).toEqual(["Robin Hale"]);
    expect(await store.stats(scope)).toMatchObject({ workDomains: 1 });
    const [ada] = await store.searchPeople(scope, "Ada Park");
    expect((await store.getPerson(scope, ada?.id ?? ""))?.colleague).toBe(true);
  });

  test("a score rests on recent two-way contact, explains itself, and a pin overrides it", async () => {
    const { store, scope } = await freshStore(driver);
    const gmail = await store.connect(scope, "google", "me@example.com");
    const often = Array.from({ length: 12 }, (_, i) => [
      sent(`a${i}`, "Ada Park <ada@example.com>", 5 + i * 14),
      received(`b${i}`, "ada@example.com", 4 + i * 14),
    ]).flat();
    await store.recordInteractions(scope, gmail.sourceId, [
      ...often,
      sent("c1", "Chris Lee <chris@example.net>", 300),
    ]);

    const top = await store.strongest(scope, 10, NOW);
    expect(top.map((p) => p.name)).toEqual(["Ada Park", "Chris Lee"]);
    expect(top[0]?.score).toBeGreaterThan(top[1]?.score ?? 100);
    expect(top[0]?.explanation).toContain("you wrote 12, they wrote 12");

    const chris = top[1]?.id ?? "";
    await store.pinScore(scope, chris, 95);
    const pinned = await store.relationship(scope, chris, NOW);
    expect(pinned).toMatchObject({ score: 95, pinned: true });
    expect(pinned?.explanation).toStartWith("Pinned at 95.");
    expect((await store.strongest(scope, 10, NOW)).map((p) => p.name)).toEqual([
      "Chris Lee",
      "Ada Park",
    ]);

    await store.pinScore(scope, chris, null);
    expect(await store.relationship(scope, chris, NOW)).toMatchObject({
      pinned: false,
    });
    await expect(store.pinScore(scope, chris, 101)).rejects.toThrow("0 to 100");
  });

  test("people who have gone quiet are suggested, unless you said not to", async () => {
    const { store, scope } = await freshStore(driver);
    const gmail = await store.connect(scope, "google", "me@example.com");
    // Every two weeks for a year, then nothing for the last four months.
    const regular = (who: string, prefix: string) =>
      Array.from({ length: 20 }, (_, i) =>
        sent(`${prefix}${i}`, who, 120 + i * 14),
      );
    await store.recordInteractions(scope, gmail.sourceId, [
      ...regular("Ada Park <ada@example.com>", "a"),
      ...regular("Chris Lee <chris@example.net>", "c"),
      ...Array.from({ length: 20 }, (_, i) =>
        sent(`s${i}`, "Sam Rivera <sam@example.org>", 2 + i * 14),
      ),
    ]);

    const suggested = await store.reconnectSuggestions(scope, 10, NOW);
    expect(suggested.map((p) => p.name).sort()).toEqual([
      "Ada Park",
      "Chris Lee",
    ]);
    expect(suggested[0]?.why).toContain("days");

    const chris = suggested.find((p) => p.name === "Chris Lee")?.id ?? "";
    await store.setCloseness(scope, chris, "do_not_suggest");
    expect(
      (await store.reconnectSuggestions(scope, 10, NOW)).map((p) => p.name),
    ).toEqual(["Ada Park"]);
    expect(await store.relationship(scope, chris, NOW)).toMatchObject({
      closeness: "do_not_suggest",
    });
  });

  test("a meeting counts for everyone who came, and a future one is the next meeting", async () => {
    const { store, scope } = await freshStore(driver);
    const calendar = await store.connect(scope, "google", "me@example.com");
    const meeting = (id: string, daysFromNow: number) => {
      const result = interactionFromEvent(
        {
          id,
          status: "confirmed",
          start: NOW + daysFromNow * DAY,
          title: `Meeting ${id}`,
          attendees: [
            { email: "me@example.com", self: true, response: "accepted" },
            {
              email: "jose@example.org",
              name: "José Núñez",
              response: "accepted",
            },
          ],
        },
        ME,
      );
      if ("skipped" in result) throw new Error(result.skipped);
      return result;
    };
    await store.recordInteractions(scope, calendar.sourceId, [
      meeting("past", -3),
      meeting("soon", 2),
    ]);
    const [jose] = await store.searchPeople(scope, "José");
    const relationship = await store.relationship(scope, jose?.id ?? "", NOW);
    expect(relationship?.computed.window).toMatchObject({ meetings: 1 });
    expect(relationship?.nextMeeting).toEqual({
      at: NOW + 2 * DAY,
      subject: "Meeting soon",
    });
  });

  test("interactions and tags follow a merge, and go back with a split", async () => {
    const { store, scope } = await freshStore(driver);
    const gmail = await store.connect(scope, "google", "me@example.com");
    await store.recordInteractions(scope, gmail.sourceId, [
      sent("w", "Sam Rivera <sam@example.org>", 3),
      sent("h", "Sam R <sam.rivera@example.net>", 4),
    ]);
    const [work, home] = await Promise.all([
      store.searchPeople(scope, "sam@example.org"),
      store.searchPeople(scope, "sam.rivera@example.net"),
    ]);
    const workId = work[0]?.id ?? "";
    const homeId = home[0]?.id ?? "";
    expect(workId).not.toBe(homeId);
    await store.tag(scope, homeId, "Climbing");

    const merge = await store.merge(scope, workId, homeId);
    const merged = await store.getPerson(scope, homeId);
    expect(merged?.id).toBe(workId);
    expect(merged?.tags).toEqual(["Climbing"]);
    expect(merged?.relationship.computed.window).toMatchObject({
      emailsSent: 2,
    });

    await store.split(scope, merge);
    expect(
      (await store.getPerson(scope, workId))?.relationship.computed.window,
    ).toMatchObject({ emailsSent: 1 });
    expect((await store.getPerson(scope, workId))?.tags).toEqual([]);
    expect((await store.getPerson(scope, homeId))?.tags).toEqual(["Climbing"]);
  });

  test("tags ignore case and spacing, list who carries them, and come off", async () => {
    const { store, scope } = await freshStore(driver);
    await importAll(store, scope);
    const [sam] = await store.searchPeople(scope, "Sam Rivera");
    const [ada] = await store.searchPeople(scope, "Ada Park");
    expect(await store.tag(scope, sam?.id ?? "", "Investor")).toEqual({
      tag: "Investor",
      added: true,
    });
    expect(await store.tag(scope, ada?.id ?? "", "  investor ")).toEqual({
      tag: "Investor",
      added: true,
    });
    expect(await store.tag(scope, ada?.id ?? "", "INVESTOR")).toEqual({
      tag: "Investor",
      added: false,
    });
    expect(await store.tags(scope)).toEqual([{ name: "Investor", people: 2 }]);
    expect(
      (await store.peopleTagged(scope, "investor")).map((p) => p.name),
    ).toEqual(["Ada Park", "Sam Rivera"]);
    expect(await store.untag(scope, sam?.id ?? "", "investor")).toBe(true);
    expect(await store.untag(scope, sam?.id ?? "", "investor")).toBe(false);
    expect(await store.tags(scope)).toEqual([{ name: "Investor", people: 1 }]);
    await expect(store.tag(scope, sam?.id ?? "", "   ")).rejects.toThrow(
      "needs a name",
    );
  });

  test("captured facts wait for review, newest first, and leave the list once confirmed or removed", async () => {
    const { store, scope } = await freshStore(driver);
    await importAll(store, scope);
    const [sam] = await store.searchPeople(scope, "Sam Rivera");
    const [ada] = await store.searchPeople(scope, "Ada Park");
    const first = await store.addFact(scope, sam?.id ?? "", {
      kind: "preference",
      value: "Takes coffee black",
      status: "captured",
      sourceKind: "conversation",
      quote: "Sam only drinks it black",
    });
    const second = await store.addFact(scope, ada?.id ?? "", {
      kind: "location",
      value: "Moving to Lisbon",
      status: "captured",
      sourceKind: "conversation",
    });
    const review = await store.factsToReview(scope);
    expect(review.map((r) => [r.personName, r.value, r.quote])).toEqual([
      ["Ada Park", "Moving to Lisbon", null],
      ["Sam Rivera", "Takes coffee black", "Sam only drinks it black"],
    ]);
    if (first.status !== "added" || second.status !== "added")
      throw new Error("facts not added");
    // Undoing a removal puts the fact back as it was: still waiting for review, not confirmed.
    await store.removeFact(scope, first.factId);
    expect((await store.factsToReview(scope)).map((r) => r.value)).toEqual([
      "Moving to Lisbon",
    ]);
    expect(await store.restoreFact(scope, first.factId)).toBe(true);
    expect((await store.factsToReview(scope)).map((r) => r.value)).toEqual([
      "Moving to Lisbon",
      "Takes coffee black",
    ]);
    expect(await store.restoreFact(scope, first.factId)).toBe(false);

    await store.confirmFact(scope, first.factId);
    await store.removeFact(scope, second.factId);
    expect(await store.factsToReview(scope)).toEqual([]);
  });

  test("disconnecting with forget removes what the account brought, and keeps the people", async () => {
    const { store, scope } = await freshStore(driver);
    const gmail = await store.connect(scope, "google", "me@example.com");
    await store.recordInteractions(scope, gmail.sourceId, [
      sent("m1", "Robin Hale <robin@example.net>", 3),
    ]);
    expect(await store.disconnect(scope, gmail.id, { forget: true })).toEqual({
      forgotten: 1,
    });
    const [robin] = await store.searchPeople(scope, "Robin");
    expect(robin?.name).toBe("Robin Hale");
    expect((await store.relationship(scope, robin?.id ?? "", NOW))?.score).toBe(
      0,
    );
    expect((await store.connections(scope))[0]).toMatchObject({
      status: "disconnected",
      state: {},
    });

    // Connecting again picks the same account and source back up.
    const again = await store.connect(scope, "google", "me@example.com");
    expect(again).toMatchObject({
      id: gmail.id,
      sourceId: gmail.sourceId,
      status: "connected",
    });
  });

  test("a sync's position is kept between runs", async () => {
    const { store, scope } = await freshStore(driver);
    const gmail = await store.connect(scope, "google", "me@example.com");
    await store.updateConnection(scope, gmail.id, {
      state: { historyId: "4242" },
      lastSyncedAt: NOW,
      lastError: null,
    });
    expect((await store.connections(scope))[0]).toMatchObject({
      state: { historyId: "4242" },
      lastSyncedAt: NOW,
    });
  });
  test("a brief for the next meeting says who is coming, what you know, and what you last talked about", async () => {
    const { store, scope } = await freshStore(driver);
    await importAll(store, scope);
    const calendar = await store.connect(scope, "google", "me@example.com");
    const event = (
      id: string,
      title: string,
      daysFromNow: number,
      others: { email: string; name?: string }[],
    ) => {
      const result = interactionFromEvent(
        {
          id,
          status: "confirmed",
          start: NOW + daysFromNow * DAY,
          title,
          attendees: [
            { email: "me@example.com", self: true, response: "accepted" },
            ...others,
          ],
        },
        ME,
      );
      if ("skipped" in result) throw new Error(result.skipped);
      return result;
    };
    await store.recordInteractions(scope, calendar.sourceId, [
      sent("q3", "Sam Rivera <sam@example.org>", 4),
      event("kickoff", "Kickoff", -10, [{ email: "sam@example.org" }]),
      event("roadmap", "Roadmap review", 2, [
        { email: "sam@example.org" },
        { email: "Ada@Example.com", name: "Ada Park" },
        { email: "new.face@example.net", name: "New Face" },
      ]),
      event("lunch", "Lunch", 5, [{ email: "ada@example.com" }]),
      event("offsite", "Offsite", 20, [{ email: "ada@example.com" }]),
    ]);

    const week = await store.upcomingMeetings(scope, { now: NOW });
    expect(
      week.map((m) => [m.id, m.subject, m.people.map((p) => p.name)]),
    ).toEqual([
      ["roadmap", "Roadmap review", ["Ada Park", "New Face", "Sam Rivera"]],
      ["lunch", "Lunch", ["Ada Park"]],
    ]);

    const brief = await store.meetingBrief(scope, undefined, { now: NOW });
    expect(brief).toMatchObject({
      id: "roadmap",
      subject: "Roadmap review",
      at: NOW + 2 * DAY,
    });
    const sam = brief?.attendees.find((a) => a.person.name === "Sam Rivera");
    expect(sam?.person.roles[0]).toMatchObject({
      company: "Example Robotics, Inc.",
    });
    expect(sam?.person.facts.map((f) => f.kind)).toContain("birthday");
    expect(sam?.lastContact).toBe(NOW - 4 * DAY);
    expect(sam?.recent.map((r) => [r.kind, r.subject])).toEqual([
      ["email", "q3"],
      ["meeting", "Kickoff"],
    ]);
    const newFace = brief?.attendees.find((a) => a.person.name === "New Face");
    expect(newFace).toMatchObject({ lastContact: null, recent: [] });

    expect(
      (await store.meetingBrief(scope, "lunch", { now: NOW }))?.attendees.map(
        (a) => a.person.name,
      ),
    ).toEqual(["Ada Park"]);
    expect(await store.meetingBrief(scope, "nope", { now: NOW })).toBeNull();
  });

  test("the latest conversations with someone, each once, with the message to open", async () => {
    const { store, scope } = await freshStore(driver);
    const mail = await store.connect(scope, "google", "me@example.com");
    const subject = (m: FoundInteraction, text: string) => ({
      ...m,
      subject: text,
    });
    await store.recordInteractions(scope, mail.sourceId, [
      subject(sent("m1", "sam@example.org", 9), "Lease renewal"),
      subject(received("m2", "sam@example.org", 8), "Re: Lease renewal"),
      subject(received("m3", "sam@example.org", 7), "RE: Re: Lease  renewal"),
      subject(sent("m4", "sam@example.org", 5), "Parking"),
      subject(received("m5", "sam@example.org", 30), "Old keys"),
    ]);
    const id = (await store.searchPeople(scope, "sam@"))[0]?.id ?? "";
    const account = "me@example.com";
    expect(
      await store.recentContact(scope, id, { now: NOW, limit: 2 }),
    ).toMatchObject([
      { subject: "Parking", mail: { id: "m4", account } },
      { subject: "RE: Re: Lease  renewal", mail: { id: "m3", account } },
    ]);
    const [found] = await store.searchKnowledge(scope, ["lease"], 5, NOW);
    expect(found?.matches).toMatchObject([
      { what: "email subject", mail: { id: "m3", account } },
    ]);
    await store.close();
  });
});
