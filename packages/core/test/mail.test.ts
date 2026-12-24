import { describe, expect, test } from "bun:test";
import {
  type CalendarEvent,
  decodeEncodedWords,
  interactionFromEvent,
  interactionFromMail,
  isAutomatedAddress,
  guessNameFromAddress,
  isSharedMailbox,
  isRequestMail,
  type MailHeaders,
  parseAddressList,
} from "../src";

const ME = new Set(["me@example.com", "me.personal@example.net"]);
const AT = Date.UTC(2026, 11, 1, 17);

function mail(headers: Record<string, string>, labels?: string[]): MailHeaders {
  return { id: "m1", at: AT, headers, ...(labels ? { labels } : {}) };
}

describe("parseAddressList", () => {
  test("names, quoted names with commas, bare addresses and comments", () => {
    expect(
      parseAddressList(
        '"Rivera, Sam" <Sam@Example.org>, Ada Park <ada@example.com>, chris@example.net (Chris Lee), <bare@example.com>',
      ),
    ).toEqual([
      { email: "sam@example.org", name: "Rivera, Sam" },
      { email: "ada@example.com", name: "Ada Park" },
      { email: "chris@example.net", name: "Chris Lee" },
      { email: "bare@example.com", name: null },
    ]);
  });

  test("groups hold addresses; an empty group holds none", () => {
    expect(
      parseAddressList(
        "Team: a@example.com, b@example.com;, undisclosed-recipients:;",
      ),
    ).toEqual([
      { email: "a@example.com", name: null },
      { email: "b@example.com", name: null },
    ]);
  });

  test("encoded names are decoded, and a name that is only the address is no name", () => {
    expect(
      parseAddressList(
        "=?UTF-8?B?Sm9zw6kgTsO6w7Fleg==?= <jose@example.org>, jose@example.org <jose@example.org>",
      ),
    ).toEqual([
      { email: "jose@example.org", name: "José Núñez" },
      { email: "jose@example.org", name: null },
    ]);
  });

  test("text that is not an address is dropped", () => {
    expect(parseAddressList("Someone, <not an address>, ")).toEqual([]);
  });
});

test("decodeEncodedWords handles Q encoding and adjacent words", () => {
  expect(
    decodeEncodedWords("=?ISO-8859-1?Q?Caf=E9_meeting?= =?UTF-8?Q?_tomorrow?="),
  ).toBe("Café meeting tomorrow");
});

test("machines are told from people", () => {
  for (const email of [
    "noreply@example.com",
    "no-reply+x@example.com",
    "notifications@example.org",
    "bounces@example.net",
  ]) {
    expect(isAutomatedAddress(email)).toBe(true);
  }
  for (const email of [
    "sam@example.org",
    "info@example.com",
    "replies@example.com",
  ]) {
    expect(isAutomatedAddress(email)).toBe(false);
  }
});

test("shared and role mailboxes are told from people", () => {
  for (const email of [
    "privacy@example.com",
    "ops@example.com",
    "Support@example.org",
    "billing+eu@example.net",
    "info@example.com",
    "all@example.com",
    "everyone@example.org",
    "notetaker@example.net",
    "fred@fireflies.ai",
    "pt-docketing@example.com",
    "billdept@example.org",
  ]) {
    expect(isSharedMailbox(email)).toBe(true);
  }
  for (const email of [
    "sam@example.org",
    "sam.support@example.com",
    "opsahl@example.com",
    "helen@example.net",
    "fred@example.com",
    "allie@example.com",
  ]) {
    expect(isSharedMailbox(email)).toBe(false);
  }
});

describe("interactionFromMail", () => {
  // Found on a real mailbox: replies copied to the team's privacy@ alias made privacy@ the third
  // strongest relationship, and a vendor's ops@ and support@ desks came next.
  test("a shared mailbox you copy is not a person, and mail only to one is not a conversation", () => {
    expect(
      interactionFromMail(
        mail({
          From: "Me <me@example.com>",
          To: "Robin Hale <robin@example.net>",
          Cc: "Privacy <privacy@example.com>, Operations <ops@example.com>",
        }),
        ME,
      ),
    ).toMatchObject({
      direction: "sent",
      counterparts: [{ email: "robin@example.net", name: "Robin Hale" }],
    });
    expect(
      interactionFromMail(
        mail({ From: "me@example.com", To: "Support <support@example.org>" }),
        ME,
      ),
    ).toEqual({ skipped: "only to yourself or shared mailboxes" });
    expect(
      interactionFromMail(
        mail({
          From: "Help Desk <helpdesk@example.org>",
          To: "me@example.com",
        }),
        ME,
      ),
    ).toEqual({ skipped: "not from a person" });
  });

  test("mail you sent counts for each person you sent it to, and may add them to your network", () => {
    expect(
      interactionFromMail(
        mail({
          From: "Me <me@example.com>",
          To: "Sam Rivera <sam@example.org>",
          Cc: "Ada Park <ada@example.com>, me.personal@example.net",
          Subject: "Lunch?",
        }),
        ME,
      ),
    ).toEqual({
      externalId: "m1",
      kind: "email",
      direction: "sent",
      at: AT,
      subject: "Lunch?",
      counterparts: [
        { email: "sam@example.org", name: "Sam Rivera" },
        { email: "ada@example.com", name: "Ada Park" },
      ],
      mayCreatePeople: true,
    });
  });

  test("mail you received counts for its sender only, and adds nobody new", () => {
    const found = interactionFromMail(
      mail({
        From: "Sam Rivera <sam@example.org>",
        To: "me@example.com",
        Cc: "Ada Park <ada@example.com>",
      }),
      ME,
    );
    expect(found).toMatchObject({
      direction: "received",
      counterparts: [{ email: "sam@example.org" }],
      mayCreatePeople: false,
    });
  });

  test("Gmail's SENT label marks your mail even from an address it does not know is yours", () => {
    const found = interactionFromMail(
      mail({ From: "alias@example.com", To: "sam@example.org" }, ["SENT"]),
      ME,
    );
    expect(found).toMatchObject({ direction: "sent" });
  });

  test.each([
    [
      {
        From: "news@example.com",
        To: "me@example.com",
        "List-Unsubscribe": "<mailto:u@example.com>",
      },
      undefined,
      "mailing list",
    ],
    [
      {
        From: "x@example.com",
        To: "me@example.com",
        "list-id": "<x.example.com>",
      },
      undefined,
      "mailing list",
    ],
    [
      { From: "x@example.com", To: "me@example.com", Precedence: "bulk" },
      undefined,
      "precedence bulk",
    ],
    [
      {
        From: "x@example.com",
        To: "me@example.com",
        "Auto-Submitted": "auto-replied",
      },
      undefined,
      "automatic",
    ],
    [
      { From: "noreply@example.com", To: "me@example.com" },
      undefined,
      "not from a person",
    ],
    [
      { From: "x@example.com", To: "me@example.com" },
      ["INBOX", "CATEGORY_PROMOTIONS"],
      "label CATEGORY_PROMOTIONS",
    ],
    [
      { From: "me@example.com", To: "me.personal@example.net" },
      undefined,
      "only to yourself or shared mailboxes",
    ],
    [{ To: "me@example.com" }, undefined, "no sender"],
  ])("%p is skipped: %p", (headers, labels, why) => {
    expect(
      interactionFromMail(
        mail(headers as Record<string, string>, labels as string[] | undefined),
        ME,
      ),
    ).toEqual({
      skipped: why,
    });
  });

  test("a message you sent to many people is a broadcast, not a conversation", () => {
    const to = Array.from({ length: 16 }, (_, i) => `p${i}@example.com`).join(
      ", ",
    );
    expect(
      interactionFromMail(mail({ From: "me@example.com", To: to }), ME),
    ).toEqual({ skipped: "16 recipients" });
  });
});

describe("interactionFromEvent", () => {
  const event = (overrides: Partial<CalendarEvent>): CalendarEvent => ({
    id: "e1",
    status: "confirmed",
    start: AT,
    title: "Roadmap review",
    attendees: [
      {
        email: "me@example.com",
        self: true,
        response: "accepted",
        organizer: true,
      },
      { email: "Sam@Example.org", name: "Sam Rivera", response: "accepted" },
      { email: "ada@example.com", response: "declined" },
      { email: "room-4@resource.example.com", name: "Room 4", resource: true },
    ],
    ...overrides,
  });

  test("a meeting counts for everyone who came, and not for rooms or people who declined", () => {
    expect(interactionFromEvent(event({}), ME)).toEqual({
      externalId: "e1",
      kind: "meeting",
      direction: "both",
      at: AT,
      subject: "Roadmap review",
      counterparts: [{ email: "sam@example.org", name: "Sam Rivera" }],
      mayCreatePeople: true,
    });
  });

  // Found on a real calendar: a room invited as an ordinary account came out the strongest
  // relationship, with the everyone list and a note-taking bot close behind.
  test("an address a calendar gives as the name is not a name", () => {
    const found = interactionFromEvent(
      event({
        attendees: [
          { email: "me@example.com", self: true, response: "accepted" },
          { email: "sam@example.org", name: "Sam@Example.org" },
        ],
      }),
      ME,
    );
    expect(found).toMatchObject({
      counterparts: [{ email: "sam@example.org", name: null }],
    });
  });

  test("a numbered room, an everyone list and a note-taking bot are not people", () => {
    const found = interactionFromEvent(
      event({
        attendees: [
          { email: "me@example.com", self: true, response: "accepted" },
          { email: "sam@example.org", name: "Sam Rivera" },
          { email: "boston-1@example.com", response: "needsAction" },
          { email: "all@example.com", name: "All Example" },
          { email: "fred@fireflies.ai" },
        ],
      }),
      ME,
    );
    expect(found).toMatchObject({
      counterparts: [{ email: "sam@example.org", name: "Sam Rivera" }],
    });
  });

  test.each([
    [{ status: "cancelled" }, "cancelled"],
    [{ start: null }, "all-day"],
    [
      {
        attendees: [
          { email: "me@example.com", self: true, response: "declined" },
          { email: "sam@example.org" },
        ],
      },
      "you declined",
    ],
    [{ attendees: [{ email: "me@example.com", self: true }] }, "nobody else"],
    [
      {
        attendees: [
          { email: "me@example.com", self: true },
          ...Array.from({ length: 16 }, (_, i) => ({
            email: `p${i}@example.com`,
          })),
        ],
      },
      "16 attendees",
    ],
  ])("%p is skipped: %p", (overrides, why) => {
    expect(
      interactionFromEvent(event(overrides as Partial<CalendarEvent>), ME),
    ).toEqual({ skipped: why });
  });
});

test("a team list invited to a meeting is not a person in it", () => {
  const found = interactionFromEvent(
    {
      id: "e1",
      start: AT,
      title: "Review",
      attendees: [
        { email: "me@example.com", self: true, response: "accepted" },
        { email: "sam@example.org", name: "Sam Rivera", response: "accepted" },
        {
          email: "team@example.org",
          name: "Everyone",
          response: "needsAction",
        },
      ],
    },
    ME,
  );
  expect(found).toMatchObject({
    counterparts: [{ email: "sam@example.org", name: "Sam Rivera" }],
  });
});

test("a name is guessed only from an address shaped like a person's name", () => {
  expect(guessNameFromAddress("robin.hale@example.net")).toBe("Robin Hale");
  expect(guessNameFromAddress("Ana_Lima@example.org")).toBe("Ana Lima");
  expect(guessNameFromAddress("jean-luc.morel+work@example.com")).toBe(
    "Jean Luc Morel",
  );
  expect(guessNameFromAddress("élodie.durand@example.fr")).toBe(
    "Élodie Durand",
  );
  for (const email of [
    "sam@example.org", // one part
    "jsmith@example.com", // initial run into the surname
    "chris.c@example.org", // a lone initial
    "v-ana@example.com",
    "t.lima97@example.com", // digits
    "a.b.c.d@example.com", // too many parts to be a name
    "no-reply@example.com", // a machine
    "support@example.com", // a shared mailbox
  ]) {
    expect(guessNameFromAddress(email)).toBeNull();
  }
});

// Whoever answers a company's privacy desk writes to people who asked to be deleted. Those replies made
// them contacts, next in line to be looked up on the web.
describe("requests about someone's own data", () => {
  test.each([
    "Re: [privacy] take me off your books",
    "[Privacy] A question about my records",
    "Re: Delete my Example account",
    "GDPR erasure request",
    "Deletion request under GDPR",
    "CCPA request for my records",
    "We received your account deletion request",
    "Your data deletion request",
    "Please delete my profile data",
    "Request for complete account deletion",
    "Delete Account",
    "You've been unsubscribed from Example emails",
    "We received your request to stop marketing emails",
  ])("%s", (subject) => {
    expect(isRequestMail(subject)).toBe(true);
  });

  test.each([
    null,
    "",
    "Terms of Service and Privacy Policy?",
    "GDPR compliance vendors",
    "How to delete a branch",
    "I deleted my account by mistake",
    "Can we close the data room on Friday?",
    "Request for a new account manager",
    "Data platform intro",
  ])("not %p", (subject) => {
    expect(isRequestMail(subject)).toBe(false);
  });

  test("answering one does not add the sender; other mail you send still does", () => {
    const to = (headers: Record<string, string>) =>
      interactionFromMail(mail({ From: "me@example.com", ...headers }), ME);
    expect(
      to({ To: "robin@example.net", Subject: "Re: [privacy] Delete my data" }),
    ).toMatchObject({ mayCreatePeople: false });
    expect(
      to({
        To: "robin@example.net",
        Cc: "Privacy <privacy@example.com>",
        Subject: "Re: my account",
      }),
    ).toMatchObject({ mayCreatePeople: false });
    expect(to({ To: "robin@example.net", Subject: "Lunch?" })).toMatchObject({
      mayCreatePeople: true,
    });
  });
});
