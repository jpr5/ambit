/**
 * Connecting Microsoft 365 and syncing it, end to end: a real sign-in through the loopback server
 * (redirected to localhost), real HTTP to a fake Microsoft that answers and refuses like the real
 * one, and a real database.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { AmbitStore, openSqlite } from "@ambit/store";
import {
  connectMicrosoft,
  disconnectAccount,
  memorySecrets,
  SignInError,
  syncAccount,
} from "../../src";
import { fakeMicrosoft } from "./fake-microsoft";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 18, 12);
const ago = (days: number) => NOW - days * DAY;
/** A UTC time as Graph writes it, without the zone marker. */
const graphTime = (ms: number) => new Date(ms).toISOString().slice(0, 19);

let ms: ReturnType<typeof fakeMicrosoft>;
beforeEach(() => {
  ms = fakeMicrosoft();
});
afterEach(() => ms.stop());

const browser = async (url: string) => {
  await fetch(url);
};

async function connected() {
  let t = NOW;
  const store = await AmbitStore.open(openSqlite(":memory:"), {
    now: () => t++,
  });
  const scope = await store.localScope();
  await store.importFile(scope, {
    label: "contacts.vcf",
    text: "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Sam Rivera\r\nEMAIL:sam@example.org\r\nEND:VCARD\r\n",
  });
  const secrets = memorySecrets();
  const connection = await connectMicrosoft(store, scope, secrets, ms.client, {
    endpoints: ms.endpoints,
    open: browser,
  });
  const sync = (more: Parameters<typeof syncAccount>[4] = {}) =>
    store.connections(scope).then(([c]) =>
      syncAccount(store, scope, secrets, c ?? connection, {
        now: () => NOW,
        ...more,
      }),
    );
  return { store, scope, secrets, connection, sync };
}

function mailbox() {
  ms.addMail({
    id: "s1",
    folder: "sentitems",
    at: ago(3),
    from: "me@example.com",
    to: ["robin@example.net"],
    subject: "Intro",
  });
  ms.addMail({
    id: "i1",
    folder: "inbox",
    at: ago(2),
    from: "robin@example.net",
    fromName: "Robin Hale",
    to: ["me@example.com"],
  });
  ms.addMail({
    id: "i2",
    folder: "inbox",
    at: ago(5),
    from: "stranger@example.com",
    to: ["me@example.com"],
  });
  ms.addMail({
    id: "i3",
    folder: "inbox",
    at: ago(1),
    from: "noreply@example.com",
    to: ["me@example.com"],
  });
  ms.addMail({
    id: "s0",
    folder: "sentitems",
    at: ago(400),
    from: "me@example.com",
    to: ["longago@example.net"],
  });
  ms.addEvent({
    id: "past",
    subject: "Coffee",
    start: graphTime(ago(6)),
    attendees: [
      { address: "sam@example.org", name: "Sam Rivera", response: "accepted" },
      { address: "room-4@example.com", name: "Room 4", type: "resource" },
    ],
  });
  ms.addEvent({
    id: "soon",
    subject: "Planning",
    start: graphTime(NOW + 3 * DAY),
    attendees: [{ address: "sam@example.org" }],
  });
  ms.addEvent({
    id: "off",
    subject: "Off",
    start: graphTime(ago(8)),
    isCancelled: true,
    attendees: [{ address: "sam@example.org" }],
  });
  ms.addEvent({
    id: "holiday",
    subject: "Holiday",
    start: graphTime(ago(9)),
    isAllDay: true,
  });
  ms.addEvent({
    id: "declined",
    start: graphTime(ago(4)),
    myResponse: "declined",
    attendees: [{ address: "sam@example.org" }],
  });
}

describe("connecting", () => {
  test("signs in as a public client with PKCE, through localhost, and keeps the token in the keychain", async () => {
    const { store, scope, secrets, connection } = await connected();
    expect(connection).toMatchObject({
      provider: "microsoft",
      account: "me@example.com",
      status: "connected",
    });
    expect(connection.settings).toMatchObject({
      clientId: "entra-app",
      tenant: "common",
    });
    expect(Object.keys(secrets.all())).toEqual([
      "microsoft:me@example.com:refresh-token",
    ]);
    const rows = JSON.stringify(await store.connections(scope));
    for (const value of Object.values(secrets.all()))
      expect(rows).not.toContain(value);
    const authorize = ms.requests.find((r) => r.path.endsWith("/authorize"));
    expect(authorize?.params.get("scope")).toBe(
      "offline_access User.Read Mail.ReadBasic Calendars.Read",
    );
  });

  test("an app Microsoft does not know never comes back, and the sign-in gives up with a reason", async () => {
    // (Sending a client secret, which Microsoft refuses from a public client, is checked by the fake
    // on every sign-in above: Ambit's never sends one.)
    const store = await AmbitStore.open(openSqlite(":memory:"));
    const scope = await store.localScope();
    await expect(
      connectMicrosoft(
        store,
        scope,
        memorySecrets(),
        { clientId: "someone-else" },
        { endpoints: ms.endpoints, open: browser, timeoutMs: 1000 },
      ),
    ).rejects.toBeInstanceOf(SignInError);
  });
});

describe("syncing", () => {
  test("reads the calendar, then a year of sent mail and the inbox, by the same rules as Gmail", async () => {
    const { store, scope, sync } = await connected();
    mailbox();
    const report = await sync();
    expect(report.complete).toBe(true);
    expect(report.mail).toEqual({
      messages: 4,
      skipped: 1,
      added: 2,
      newPeople: 1,
      unknownSkipped: 1,
    });
    expect(report.meetings).toMatchObject({
      events: 5,
      skipped: 3,
      added: 2,
      newPeople: 0,
    });
    expect((await store.searchPeople(scope, "")).map((p) => p.name)).toEqual([
      "Robin Hale",
      "Sam Rivera",
    ]);

    const [sam] = await store.searchPeople(scope, "Sam Rivera");
    const relationship = await store.relationship(scope, sam?.id ?? "", NOW);
    expect(relationship?.computed.window).toMatchObject({ meetings: 1 });
    expect(relationship?.nextMeeting).toEqual({
      at: NOW + 3 * DAY,
      subject: "Planning",
    });

    const graph = ms.requests.filter((r) => r.path.startsWith("/v1.0/"));
    expect(graph.some((r) => /body/i.test(r.params.get("$select") ?? ""))).toBe(
      false,
    );
    const calendar = graph.find((r) => r.path.endsWith("/calendarView"));
    expect(calendar?.headers.get("prefer")).toBe('outlook.timezone="UTC"');
  });

  test("a first read stopped part way carries on, then later syncs read only what is new", async () => {
    const { store, scope, sync } = await connected();
    mailbox();
    const first = await sync({ maxMessages: 1 });
    expect(first.complete).toBe(false);
    const second = await sync();
    expect(second.complete).toBe(true);
    expect(first.mail.added + second.mail.added).toBe(2);

    ms.addMail({
      id: "s2",
      folder: "sentitems",
      at: NOW,
      from: "me@example.com",
      to: ["Ada Park <ada@example.com>"],
    });
    const later = await sync();
    expect(later.mail).toMatchObject({ messages: 1, added: 1, newPeople: 1 });
    const delta = ms.requests.filter((r) => r.path.endsWith("/delta"));
    expect(delta.length).toBeGreaterThan(0);
    expect((await store.searchPeople(scope, "ada@example.com")).length).toBe(1);
  });

  test("an expired delta reads the year again without counting anything twice", async () => {
    const { sync } = await connected();
    mailbox();
    await sync();
    ms.expireDelta();
    const again = await sync();
    expect(again.mail).toMatchObject({ added: 0, newPeople: 0 });
  });

  test("an expired access token is renewed, and the rolled refresh token is saved", async () => {
    const { secrets, sync } = await connected();
    const before = secrets.all()["microsoft:me@example.com:refresh-token"];
    mailbox();
    ms.expireAccessTokens();
    expect((await sync()).complete).toBe(true);
    const after = secrets.all()["microsoft:me@example.com:refresh-token"];
    expect(after).toBeDefined();
    expect(after).not.toBe(before);
  });

  test("a revoked sign-in marks the account to connect again; disconnecting forgets it", async () => {
    const { store, scope, secrets, connection, sync } = await connected();
    ms.revokeAll();
    await expect(sync()).rejects.toMatchObject({ code: "invalid_grant" });
    expect((await store.connections(scope))[0]).toMatchObject({
      status: "error",
      lastError: "Microsoft sign-in expired or was revoked: connect again",
    });
    await disconnectAccount(store, scope, secrets, connection);
    expect(secrets.all()).toEqual({});
    expect((await store.connections(scope))[0]).toMatchObject({
      status: "disconnected",
    });
  });
});
