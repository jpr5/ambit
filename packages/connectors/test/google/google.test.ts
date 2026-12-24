/**
 * Connecting Google and syncing it, end to end: a real sign-in through the loopback server, real
 * HTTP to a fake Google that answers and refuses like the real one, and a real database.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { AmbitStore, openSqlite } from "@ambit/store";
import {
  connectGoogle,
  disconnectGoogle,
  SignInError,
  memorySecrets,
  syncConnection,
} from "../../src";
import { fakeGoogle } from "./fake-google";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 18, 12);
const ago = (days: number) => NOW - days * DAY;
const iso = (ms: number) => new Date(ms).toISOString();

let google: ReturnType<typeof fakeGoogle>;
beforeEach(() => {
  google = fakeGoogle();
});
afterEach(() => google.stop());

/** The person's browser: follows Google's redirect back to Ambit's loopback server. */
const browser = async (url: string) => {
  await fetch(url);
};

async function setUp() {
  let t = NOW;
  const store = await AmbitStore.open(openSqlite(":memory:"), {
    now: () => t++,
  });
  const scope = await store.localScope();
  const secrets = memorySecrets();
  return { store, scope, secrets };
}

async function connected() {
  const env = await setUp();
  const connection = await connectGoogle(
    env.store,
    env.scope,
    env.secrets,
    google.client,
    {
      endpoints: google.endpoints,
      open: browser,
    },
  );
  return { ...env, connection };
}

function mailbox() {
  google.addMessage({
    id: "sent-1",
    at: ago(3),
    labels: ["SENT"],
    headers: {
      From: "Me <me@example.com>",
      To: "Robin Hale <robin@example.net>",
      Subject: "Intro",
    },
  });
  google.addMessage({
    id: "in-1",
    at: ago(2),
    headers: {
      From: "Robin Hale <robin@example.net>",
      To: "me@example.com",
      Subject: "Re: Intro",
    },
  });
  google.addMessage({
    id: "in-2",
    at: ago(5),
    headers: {
      From: "Unknown Person <unknown@example.org>",
      To: "me@example.com",
    },
  });
  google.addMessage({
    id: "news",
    at: ago(1),
    headers: {
      From: "Weekly <weekly@example.com>",
      To: "me@example.com",
      "List-Unsubscribe": "<mailto:u@example.com>",
    },
  });
  google.addMessage({
    id: "promo",
    at: ago(4),
    labels: ["INBOX", "CATEGORY_PROMOTIONS"],
    headers: { From: "shop@example.com", To: "me@example.com" },
  });
  google.addMessage({
    id: "old",
    at: ago(400),
    labels: ["SENT"],
    headers: { From: "me@example.com", To: "Long Ago <longago@example.net>" },
  });
  google.addEvent({
    id: "past",
    summary: "Coffee",
    start: { dateTime: iso(ago(6)) },
    attendees: [
      { email: "me@example.com", self: true, responseStatus: "accepted" },
      {
        email: "sam@example.org",
        displayName: "Sam Rivera",
        responseStatus: "accepted",
      },
      {
        email: "room@resource.example.com",
        resource: true,
        responseStatus: "accepted",
      },
    ],
  });
  google.addEvent({
    id: "soon",
    summary: "Planning",
    start: { dateTime: iso(NOW + 3 * DAY) },
    attendees: [
      { email: "me@example.com", self: true, responseStatus: "accepted" },
      { email: "sam@example.org", responseStatus: "needsAction" },
    ],
  });
  google.addEvent({
    id: "holiday",
    summary: "Holiday",
    start: { date: "2026-12-10" },
  });
  google.addEvent({
    id: "off",
    status: "cancelled",
    start: { dateTime: iso(ago(8)) },
    attendees: [
      { email: "me@example.com", self: true },
      { email: "sam@example.org" },
    ],
  });
}

describe("connecting", () => {
  test("signs in through the browser and keeps the tokens out of the database", async () => {
    const { store, scope, secrets, connection } = await connected();
    expect(connection).toMatchObject({
      provider: "google",
      account: "me@example.com",
      status: "connected",
    });
    expect(connection.settings).toMatchObject({ clientId: "desktop-client" });
    const saved = secrets.all();
    expect(Object.keys(saved).sort()).toEqual([
      "google:me@example.com:client-secret",
      "google:me@example.com:refresh-token",
    ]);
    const rows = JSON.stringify(await store.connections(scope));
    for (const value of Object.values(saved)) expect(rows).not.toContain(value);
  });

  test("a refused consent screen connects nothing", async () => {
    const { store, scope, secrets } = await setUp();
    google.denyNextSignIn();
    await expect(
      connectGoogle(store, scope, secrets, google.client, {
        endpoints: google.endpoints,
        open: browser,
      }),
    ).rejects.toBeInstanceOf(SignInError);
    expect(await store.connections(scope)).toEqual([]);
    expect(secrets.all()).toEqual({});
  });
});

describe("syncing", () => {
  test("reads a year of headers and the calendar, by the rules, and adds only people you wrote to or met", async () => {
    const { store, scope, secrets, connection } = await connected();
    await store.importFile(scope, {
      label: "contacts.vcf",
      text: "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Sam Rivera\r\nEMAIL:sam@example.org\r\nEND:VCARD\r\n",
    });
    mailbox();
    const report = await syncConnection(store, scope, secrets, connection, {
      endpoints: google.endpoints,
      now: () => NOW,
    });

    expect(report.complete).toBe(true);
    expect(report.mail).toEqual({
      messages: 5,
      skipped: 2,
      added: 2,
      newPeople: 1,
      unknownSkipped: 1,
    });
    expect(report.meetings).toMatchObject({
      events: 4,
      skipped: 2,
      added: 2,
      newPeople: 0,
    });

    const names = (await store.searchPeople(scope, "")).map((p) => p.name);
    expect(names).toEqual(["Robin Hale", "Sam Rivera"]);

    const [robin] = await store.searchPeople(scope, "Robin");
    expect(
      (await store.relationship(scope, robin?.id ?? "", NOW))?.computed.window,
    ).toMatchObject({
      emailsSent: 1,
      emailsReceived: 1,
    });
    const [sam] = await store.searchPeople(scope, "Sam Rivera");
    const samNow = await store.relationship(scope, sam?.id ?? "", NOW);
    expect(samNow?.computed.window).toMatchObject({ meetings: 1 });
    expect(samNow?.nextMeeting).toEqual({
      at: NOW + 3 * DAY,
      subject: "Planning",
    });

    // Only what the metadata scope allows was asked for.
    const gmailCalls = google.requests.filter((r) =>
      r.path.startsWith("/gmail/"),
    );
    expect(gmailCalls.some((r) => r.params.has("q"))).toBe(false);
    const gets = gmailCalls.filter((r) => r.path.includes("/messages/"));
    expect(new Set(gets.map((r) => r.params.get("format")))).toEqual(
      new Set(["metadata"]),
    );

    expect((await store.connections(scope))[0]).toMatchObject({
      lastSyncedAt: NOW,
      lastError: null,
    });
  });

  test("a first sync stopped part way carries on where it stopped, and counts nothing twice", async () => {
    const { store, scope, secrets, connection } = await connected();
    mailbox();
    const first = await syncConnection(store, scope, secrets, connection, {
      endpoints: google.endpoints,
      now: () => NOW,
      maxMessages: 2,
    });
    expect(first.complete).toBe(false);
    const [resumed] = await store.connections(scope);
    // Sent mail is done; the pass over everything is next.
    expect(resumed?.state).toMatchObject({
      gmail: { historyId: null, full: { phase: "all", pageToken: null } },
    });

    const second = await syncConnection(
      store,
      scope,
      secrets,
      resumed ?? connection,
      {
        endpoints: google.endpoints,
        now: () => NOW,
      },
    );
    expect(second.complete).toBe(true);
    expect(first.mail.added + second.mail.added).toBe(2);
    expect(first.mail.messages + second.mail.messages).toBe(5);
  });

  test("later syncs read only new mail, and read the year again when Google's history has expired", async () => {
    const { store, scope, secrets, connection } = await connected();
    mailbox();
    await syncConnection(store, scope, secrets, connection, {
      endpoints: google.endpoints,
      now: () => NOW,
    });

    google.addMessage({
      id: "sent-2",
      at: NOW,
      labels: ["SENT"],
      headers: { From: "me@example.com", To: "Ada Park <ada@example.com>" },
    });
    let [current] = await store.connections(scope);
    const later = await syncConnection(
      store,
      scope,
      secrets,
      current ?? connection,
      {
        endpoints: google.endpoints,
        now: () => NOW,
      },
    );
    expect(later.mail).toMatchObject({ messages: 1, added: 1, newPeople: 1 });

    google.forgetHistory();
    [current] = await store.connections(scope);
    const again = await syncConnection(
      store,
      scope,
      secrets,
      current ?? connection,
      {
        endpoints: google.endpoints,
        now: () => NOW,
      },
    );
    expect(again.mail).toMatchObject({ added: 0, newPeople: 0 });
  });

  test("a cancelled upcoming meeting is gone after the next sync", async () => {
    const { store, scope, secrets, connection } = await connected();
    mailbox();
    await syncConnection(store, scope, secrets, connection, {
      endpoints: google.endpoints,
      now: () => NOW,
    });
    google.cancelEvent("soon");
    const [current] = await store.connections(scope);
    await syncConnection(store, scope, secrets, current ?? connection, {
      endpoints: google.endpoints,
      now: () => NOW + 1000,
    });
    const [sam] = await store.searchPeople(scope, "sam@example.org");
    expect(
      (await store.relationship(scope, sam?.id ?? "", NOW))?.nextMeeting,
    ).toBeNull();
  });

  test("an expired access token is renewed, and a rate limit is waited out", async () => {
    const { store, scope, secrets, connection } = await connected();
    mailbox();
    google.expireAccessTokens();
    google.rateLimit("/gmail/v1/users/me/messages", 2);
    const waits: number[] = [];
    const report = await syncConnection(store, scope, secrets, connection, {
      endpoints: google.endpoints,
      now: () => NOW,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(report.complete).toBe(true);
    expect(waits).toHaveLength(2);
    expect(waits.every((ms) => ms >= 1000)).toBe(true);
  });

  test("a per-minute quota is waited out for more than a minute, not given up on", async () => {
    const { store, scope, secrets, connection } = await connected();
    mailbox();
    google.overQuota("/gmail/v1/users/me/messages", 7);
    const waits: number[] = [];
    const report = await syncConnection(store, scope, secrets, connection, {
      endpoints: google.endpoints,
      now: () => NOW,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(report.complete).toBe(true);
    expect(waits.reduce((a, b) => a + b, 0)).toBeGreaterThan(60_000);
    expect(Math.max(...waits)).toBeLessThan(61_000);
  });

  test("a sync takes over an export's year of mail and reads only what is newer", async () => {
    const { store, scope, secrets, connection } = await connected();
    mailbox();
    google.addMessage({
      id: "covered",
      at: ago(200),
      labels: ["SENT"],
      headers: { From: "me@example.com", To: "Robin Hale <robin@example.net>" },
    });
    const takeout = await store.connect(scope, "takeout", "me@example.com");
    const mail = (id: string, days: number) => ({
      externalId: id,
      kind: "email" as const,
      direction: "sent" as const,
      at: ago(days),
      subject: "Intro",
      counterparts: [{ email: "robin@example.net", name: "Robin Hale" }],
      mayCreatePeople: true,
    });
    await store.recordInteractions(scope, takeout.sourceId, [
      mail("first", 360),
      mail("covered", 200),
      mail("last", 4),
      { ...mail("met", 9), kind: "meeting", direction: "both" },
    ]);
    const report = await syncConnection(store, scope, secrets, connection, {
      endpoints: google.endpoints,
      now: () => NOW,
    });
    expect(report.complete).toBe(true);
    // Newer than the export, or within a day of its end; the rest was not fetched.
    const live = await store.interactionCoverage(scope, connection.sourceId);
    expect(live.email).toMatchObject({ count: 5, earliest: ago(360) });
    expect(report.mail.messages).toBeLessThan(6);
    // Its meetings are the calendar's to say, and nothing is left behind to count twice.
    const left = await store.interactionCoverage(scope, takeout.sourceId);
    expect([left.email.count, left.meeting.count]).toEqual([0, 0]);
    const [robin] = await store.searchPeople(scope, "Robin");
    expect(
      (await store.relationship(scope, robin?.id ?? "", NOW))?.explanation,
    ).toContain("you wrote 4, they wrote 1");
  });

  test("an export that starts late is not taken for the whole year", async () => {
    const { store, scope, secrets, connection } = await connected();
    mailbox();
    google.addMessage({
      id: "older",
      at: ago(200),
      labels: ["SENT"],
      headers: { From: "me@example.com", To: "Dana Reed <dana@example.net>" },
    });
    const takeout = await store.connect(scope, "takeout", "me@example.com");
    await store.recordInteractions(scope, takeout.sourceId, [
      {
        externalId: "sent-1",
        kind: "email",
        direction: "sent",
        at: ago(3),
        subject: "Intro",
        counterparts: [{ email: "robin@example.net", name: "Robin Hale" }],
        mayCreatePeople: true,
      },
    ]);
    await syncConnection(store, scope, secrets, connection, {
      endpoints: google.endpoints,
      now: () => NOW,
    });
    expect(await store.searchPeople(scope, "Dana Reed")).toHaveLength(1);
  });

  test("a revoked sign-in marks the account to connect again, and says so", async () => {
    const { store, scope, secrets, connection } = await connected();
    google.revokeAll();
    await expect(
      syncConnection(store, scope, secrets, connection, {
        endpoints: google.endpoints,
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: "invalid_grant" });
    expect((await store.connections(scope))[0]).toMatchObject({
      status: "error",
      lastError: "Google sign-in expired or was revoked: connect again",
    });
  });

  test("a finished sync takes over from an export of the same account, so nothing counts twice", async () => {
    const { store, scope, secrets, connection } = await connected();
    mailbox();
    const takeout = await store.connect(scope, "takeout", "me@example.com");
    const other = await store.connect(scope, "takeout", "else@example.org");
    const mail = (id: string) => ({
      externalId: id,
      kind: "email" as const,
      direction: "sent" as const,
      at: ago(3),
      subject: "Intro",
      counterparts: [{ email: "robin@example.net", name: "Robin Hale" }],
      mayCreatePeople: true,
    });
    await store.recordInteractions(scope, takeout.sourceId, [mail("sent-1")]);
    await store.recordInteractions(scope, other.sourceId, [mail("other-1")]);

    // A sync that stopped part way leaves the export in place: it still holds what is not read yet.
    await syncConnection(store, scope, secrets, connection, {
      endpoints: google.endpoints,
      now: () => NOW,
      maxMessages: 1,
    });
    expect(
      (await store.interactionCoverage(scope, takeout.sourceId)).email.count,
    ).toBe(1);

    const [again] = (await store.connections(scope)).filter(
      (c) => c.id === connection.id,
    );
    await syncConnection(store, scope, secrets, again ?? connection, {
      endpoints: google.endpoints,
      now: () => NOW,
    });
    expect(
      (await store.interactionCoverage(scope, takeout.sourceId)).email.count,
    ).toBe(0);
    // Another account's export is not touched.
    expect(
      (await store.interactionCoverage(scope, other.sourceId)).email.count,
    ).toBe(1);
    const [robin] = await store.searchPeople(scope, "Robin");
    expect(
      (await store.relationship(scope, robin?.id ?? "", NOW))?.explanation,
    ).toContain("you wrote 2,");
    expect(await store.liveConnection(scope, "me@example.com")).not.toBeNull();
    expect(await store.liveConnection(scope, "else@example.org")).toBeNull();
  });

  test("disconnecting revokes the sign-in, removes it from the keychain, and can forget the mail", async () => {
    const { store, scope, secrets, connection } = await connected();
    mailbox();
    await syncConnection(store, scope, secrets, connection, {
      endpoints: google.endpoints,
      now: () => NOW,
    });
    expect(
      await disconnectGoogle(store, scope, secrets, connection, {
        forget: true,
      }),
    ).toEqual({ forgotten: 4 });
    expect(secrets.all()).toEqual({});
    expect(google.requests.some((r) => r.path === "/revoke")).toBe(true);
    // Robin, added by mail you sent, stays; what the mail said about them goes.
    const [robin] = await store.searchPeople(scope, "Robin");
    expect((await store.relationship(scope, robin?.id ?? "", NOW))?.score).toBe(
      0,
    );
  });
});
