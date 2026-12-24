/**
 * Ambit's database. It carries out the plans `@ambit/core` makes, and answers questions about the
 * people in it.
 *
 * Every method takes a {@link Scope}: whose network it reads or changes. Every query filters on it.
 */
import {
  type Clock,
  type ContactRecord,
  type Cooling,
  coolingOff,
  emptyContact,
  explainCooling,
  explainScore,
  type FoundInteraction,
  isRequestMail,
  type Interaction,
  type RelationshipScore,
  scoreRelationship,
  domainCompanyKey,
  emailDomain,
  type FactKind,
  factKey,
  type ImportPlan,
  isMoreSpecificDate,
  type MatchReason,
  nameKey,
  normalizeFactValue,
  type PeopleIndex,
  planImport,
  type RandomBytes,
  type Scope,
  type StrongIdentifierKind,
  companyKey as toCompanyKey,
  uuidv7Generator,
  workDomain,
  atSameCompany,
  domainFitsCompany,
  type NamedPerson,
  type RecordKeys,
  namesToMatch,
  nameLikeness,
  explainShared,
  mentions,
  namesPlace,
  normalizeAsOf,
  normalizeEmail,
  normalizeLinkedInUrl,
  type SharedContact,
  type SharedEvent,
  sharedContacts,
  shownName,
} from "@ambit/core";
import { type ContactFileFormat, importContactFile } from "@ambit/importers";
import type { SqlDriver } from "./driver";
import { MIGRATIONS } from "./migrations";

export type StoreOptions = { now?: Clock; random?: RandomBytes };

/** `reopen` undoes a confirmation: the fact waits for review again. */
export type FactAction = "remove" | "confirm" | "restore" | "reopen";
export type FactStatus = "confirmed" | "captured" | "suggested" | "removed";
/** `research` is a web page about the person; the fact's source ref is its address. */
export type FactSourceKind = "import" | "conversation" | "manual" | "research";

export type PersonSummary = {
  id: string;
  name: string | null;
  /** "Title at Company" for their first role, or their first company, or null. */
  headline: string | null;
  email: string | null;
  /** Set when they have an address at the work domain of one of the user's own mailboxes. */
  colleague?: true;
};

export type PersonView = {
  id: string;
  name: string | null;
  /** Set when they have an address at the work domain of one of the user's own mailboxes. */
  colleague?: true;
  identifiers: { kind: string; value: string; raw: string }[];
  roles: { company: string; title: string | null }[];
  facts: {
    id: string;
    kind: FactKind;
    value: string;
    status: FactStatus;
    source: { kind: FactSourceKind; ref: string | null };
    quote: string | null;
    /** When the source says it was so: 2026, 2026-11 or 2026-11-04. */
    asOf: string | null;
    createdAt: number;
  }[];
  /** People they know, as the user said or a page showed. */
  knows: PersonLink[];
  /** When the AI client last looked them up on the web, whatever it found. */
  lastLookedUp: number | null;
  /** Their site, blog, code and so on, to check when refreshing. */
  pages: PersonPage[];
  appearances: {
    source: string;
    format: string;
    ref: string;
    matchedBy: MatchReason | null;
    knownSince: string | null;
  }[];
  merges: {
    id: string;
    mergedPersonId: string;
    reason: MatchReason | { by: "by_hand" };
    createdAt: number;
  }[];
  tags: string[];
  /** Other entries that may be the same person, with why. A suggestion: nothing is merged. */
  possiblySame: { person: PersonSummary; why: string }[];
  relationship: Relationship;
  createdAt: number;
  updatedAt: number;
};

/** A page of theirs, or about them, worth checking again. */
export type PageKind =
  | "site"
  | "blog"
  | "newsletter"
  | "code"
  | "talks"
  | "company_page"
  | "social";

export type PersonPage = {
  id: string;
  kind: PageKind;
  url: string;
  /** When Ambit last read it, and what it held then, as a digest. */
  readAt: number | null;
  digest: string | null;
};

export type PersonLink = {
  linkId: string;
  person: PersonSummary;
  how: string;
  source: { kind: FactSourceKind; ref: string | null };
};

/** Someone who knows a person, and how Ambit can tell. */
export type MutualContact = {
  person: PersonSummary;
  /** The user's own score with them. */
  score: number;
  link: PersonLink | null;
  shared: { meetings: number; emails: number; last: number } | null;
  why: string;
};

export type Introduction = MutualContact & {
  /** Who they could introduce the user to. */
  to: PersonSummary;
};

export type Found = {
  person: PersonSummary;
  score: number;
  matches: {
    what: string;
    text: string;
    source: string | null;
    asOf: string | null;
    /** The message it was read from, by its id in the user's mail. Ambit holds no more of it. */
    mail?: MailRef;
  }[];
};

/** A message in one of the user's mailboxes, for whoever can read them. */
export type MailRef = { id: string; account: string };

/** One conversation or meeting with someone, as its latest message or date. */
export type RecentContact = {
  at: number;
  kind: "email" | "meeting";
  direction: string;
  subject: string | null;
  /** Set for mail. */
  mail?: MailRef;
};

/** Who to look up. Everyone who fits any of these; months count back or forward from now. */
export type LookupGroup = {
  metMonths?: number;
  meetingMonths?: number;
  emailedMonths?: number;
  company?: string;
  tag?: string;
  everyone?: boolean;
};

export type LookupQueue = {
  /** People in the group who can be looked up. */
  inGroup: number;
  /** Of those, looked up recently enough. */
  current: number;
  /** Left out: no full name to look up, or marked never to suggest. */
  leftOut: number;
  due: number;
  next: (PersonSummary & {
    score: number;
    nextMeeting: number | null;
    lastLookedUp: number | null;
    linkedin: string | null;
    /** The domain of their work address, when no role says where they work. */
    workDomain: string | null;
    pages: PersonPage[];
    /** What was found before, to check rather than find again. */
    found: { kind: FactKind; value: string; asOf: string | null }[];
  })[];
};

export type GuestMatch = {
  given: { name?: string; email?: string; company?: string };
  /** `check` is someone who fits only partly: a nickname, or another company on record. */
  status: "known" | "check" | "several" | "not_found";
  people: (PersonSummary & {
    score: number;
    lastContact: number | null;
    goneQuiet: string | null;
  })[];
  why: string | null;
};

export type Closeness = "close" | "distant" | "do_not_suggest";

export type Relationship = {
  /** 0 to 100: the person's pinned score if they set one, else the computed one. */
  score: number;
  pinned: boolean;
  computed: RelationshipScore;
  /** One sentence: what the score rests on. */
  explanation: string;
  closeness: Closeness | null;
  cooling: Cooling | null;
  coolingExplanation: string | null;
  nextMeeting: { at: number; subject: string | null } | null;
};

export type Connection = {
  id: string;
  provider: string;
  account: string;
  sourceId: string;
  settings: Record<string, unknown>;
  state: Record<string, unknown>;
  status: "connected" | "disconnected" | "error";
  lastSyncedAt: number | null;
  lastError: string | null;
  createdAt: number;
};

export type InteractionReport = {
  /** Interactions recorded for the first time. */
  added: number;
  /** People added to the network: people you wrote to or met with. */
  newPeople: number;
  /**
   * Counterparts left out: not in your network, and you never wrote to or met them, only answered
   * their request about their own data, or removed them.
   */
  unknownSkipped: number;
};

export type UpcomingMeeting = {
  /** The calendar's id for the event, unique within its source. */
  id: string;
  sourceId: string;
  at: number;
  subject: string | null;
  /** Everyone else who is coming, by name. */
  people: PersonSummary[];
};

export type BriefAttendee = {
  person: PersonView;
  /** The last mail or meeting with them before now, or null. */
  lastContact: number | null;
  /** The most recent mail and meetings before now, newest first, for "what did we last talk about". */
  recent: RecentContact[];
  /** Who else in the network knows them, not counting others in the meeting. Closest first. */
  mutual: MutualContact[];
};

export type MeetingBrief = Omit<UpcomingMeeting, "people"> & {
  attendees: BriefAttendee[];
};

export type ReviewItem = {
  factId: string;
  personId: string;
  personName: string | null;
  /** An address of theirs, to tell who it is when there is no name. */
  personEmail: string | null;
  kind: FactKind;
  value: string;
  status: FactStatus;
  source: { kind: FactSourceKind; ref: string | null };
  quote: string | null;
  asOf: string | null;
  createdAt: number;
};

export type ImportReport =
  | {
      status: "already_imported";
      sourceId: string;
      label: string;
      importedAt: number;
    }
  | {
      status: "imported";
      sourceId: string;
      format: ContactFileFormat;
      records: number;
      created: number;
      updated: number;
      merged: number;
      skipped: number;
      /** Records that fit several people equally; a new person was made, and these are the lookalikes. */
      lookalikes: {
        sourceRef: string;
        personId: string;
        lookalikeIds: string[];
      }[];
      warnings: string[];
    };

export type AddFactResult =
  | { status: "added"; factId: string }
  | { status: "exists"; factId: string }
  | { status: "removed_before"; factId: string }
  | { status: "invalid" };

type Row = Record<string, unknown>;

/** Tables whose rows belong to a person and carry origin_person_id: merges move them, splits move them back. */
/** Sources that are a copy of a mailbox, not its own sync: a Takeout export, the AI client. */
const MAILBOX_COPIES: ReadonlySet<string> = new Set(["takeout", "claude"]);

/** A subject without its "Re:" and "Fwd:", the same for every message of a conversation. */
const conversation = (subject: string) =>
  subject
    .replace(
      /^(?:\s*(?:re|fwd?|aw|wg|invitation|updated invitation)\s*:)+/i,
      "",
    )
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** An email address inside running text. */
const ADDRESS_IN_TEXT = /[^\s<>()[\],;:"']+@[^\s<>()[\],;:"'@]+\.[a-z]{2,}/gi;
/** What stands in a subject where a removed person's address or name was. */
const REMOVED = "[removed]";

const PERSON_TABLES = [
  "identifiers",
  "roles",
  "facts",
  "appearances",
  "interactions",
  "person_tags",
  "lookups",
  "person_pages",
] as const;

function parseJson<T>(text: unknown): T | null {
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** Escape LIKE's wildcards so a search for "100%" means the text "100%". */
function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** A company key without its spaces: a domain runs "Acme Robotics" together as acmerobotics.com. */
const joined = (companyKey: string) => companyKey.replaceAll(" ", "");

export class AmbitStore {
  private readonly now: Clock;
  private readonly random: RandomBytes;
  private readonly nextId: () => string;

  private constructor(
    readonly db: SqlDriver,
    options: StoreOptions,
  ) {
    this.now = options.now ?? Date.now;
    this.random =
      options.random ??
      ((bytes) => {
        crypto.getRandomValues(bytes as Uint8Array<ArrayBuffer>);
        return bytes;
      });
    this.nextId = uuidv7Generator(this.now, this.random);
  }

  /** Open a store on a driver, bringing its schema up to date. */
  static async open(
    db: SqlDriver,
    options: StoreOptions = {},
  ): Promise<AmbitStore> {
    const store = new AmbitStore(db, options);
    await store.migrate();
    return store;
  }

  private id(): string {
    return this.nextId();
  }

  private async migrate(): Promise<void> {
    await this.db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version BIGINT PRIMARY KEY, name TEXT NOT NULL, applied_at BIGINT NOT NULL)",
    );
    const applied = new Set(
      (
        await this.db.all<{ version: number }>(
          "SELECT version FROM schema_migrations",
        )
      ).map((r) => Number(r.version)),
    );
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      await this.db.transaction(async (tx) => {
        await tx.exec(migration.sql);
        await tx.run(
          "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
          [migration.version, migration.name, this.now()],
        );
      });
    }
  }

  /**
   * The scope of the local app: one tenant and one person, made on first use. A host with many
   * people makes its own tenants and users and passes their IDs instead.
   */
  async localScope(): Promise<Scope> {
    const existing = await this.db.all<{ id: string; tenant_id: string }>(
      "SELECT id, tenant_id FROM users ORDER BY created_at, id LIMIT 1",
    );
    const user = existing[0];
    if (user) return { tenantId: user.tenant_id, ownerId: user.id };
    const tenantId = this.id();
    const ownerId = this.id();
    await this.db.transaction(async (tx) => {
      await tx.run(
        "INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)",
        [tenantId, "local", this.now()],
      );
      await tx.run(
        "INSERT INTO users (id, tenant_id, name, created_at) VALUES (?, ?, ?, ?)",
        [ownerId, tenantId, "me", this.now()],
      );
    });
    return { tenantId, ownerId };
  }

  /** Make a tenant and a user in it, for hosts with many people. */
  async createScope(tenantName: string, userName: string): Promise<Scope> {
    const tenantId = this.id();
    const ownerId = this.id();
    await this.db.transaction(async (tx) => {
      await tx.run(
        "INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)",
        [tenantId, tenantName, this.now()],
      );
      await tx.run(
        "INSERT INTO users (id, tenant_id, name, created_at) VALUES (?, ?, ?, ?)",
        [ownerId, tenantId, userName, this.now()],
      );
    });
    return { tenantId, ownerId };
  }

  private async event(
    tx: SqlDriver,
    scope: Scope,
    kind: string,
    subjectId: string | null,
    data: unknown,
  ): Promise<void> {
    await tx.run(
      "INSERT INTO events (id, tenant_id, owner_id, kind, subject_id, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [
        this.id(),
        scope.tenantId,
        scope.ownerId,
        kind,
        subjectId,
        JSON.stringify(data),
        this.now(),
      ],
    );
  }

  /** What the matching rules ask, answered from this scope's live people. */
  index(scope: Scope, tx: SqlDriver = this.db): PeopleIndex {
    const s = [scope.tenantId, scope.ownerId];
    const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
    return {
      withIdentifier: async (kind: StrongIdentifierKind, value: string) =>
        ids(
          await tx.all(
            "SELECT person_id AS id FROM identifiers WHERE tenant_id = ? AND owner_id = ? AND kind = ? AND value = ?",
            [...s, kind, value],
          ),
        ),
      withName: async (name: string) => {
        const named: NamedPerson[] = [];
        for (const id of ids(
          await tx.all(
            "SELECT id FROM people WHERE tenant_id = ? AND owner_id = ? AND merged_into IS NULL AND name_key = ? ORDER BY created_at, id",
            [...s, name],
          ),
        ))
          named.push(await this.namedPerson(tx, scope, id));
        return named;
      },
      hasName: async (personId: string) =>
        (
          await tx.all(
            "SELECT id FROM people WHERE tenant_id = ? AND owner_id = ? AND id = ? AND name_key IS NOT NULL",
            [...s, personId],
          )
        ).length > 0,
      withNameAndPhone: async (name: string, phone: string) =>
        ids(
          await tx.all(
            `SELECT p.id FROM people p JOIN identifiers i ON i.person_id = p.id
             WHERE p.tenant_id = ? AND p.owner_id = ? AND p.merged_into IS NULL AND p.name_key = ?
               AND i.kind = 'phone' AND i.value = ?
             ORDER BY p.created_at, p.id`,
            [...s, name, phone],
          ),
        ),
    };
  }

  /** One person's companies and work domains, as the matching rules compare them. */
  private async namedPerson(
    tx: SqlDriver,
    scope: Scope,
    id: string,
  ): Promise<NamedPerson> {
    const s = [scope.tenantId, scope.ownerId];
    const companies = await tx.all<{ key: string }>(
      `SELECT DISTINCT c.key FROM roles r JOIN companies c ON c.id = r.company_id
       WHERE r.person_id = ? AND r.tenant_id = ? AND r.owner_id = ? ORDER BY c.key`,
      [id, ...s],
    );
    const emails = await tx.all<{ value: string }>(
      "SELECT value FROM identifiers WHERE person_id = ? AND kind = 'email' AND tenant_id = ? AND owner_id = ? ORDER BY value",
      [id, ...s],
    );
    return {
      id,
      companies: companies.map((c) => c.key),
      domains: [
        ...new Set(
          emails.flatMap((e) => {
            const domain = workDomain(e.value);
            return domain ? [domain] : [];
          }),
        ),
      ],
    };
  }

  /**
   * Match people again with today's rules, for a network imported by an older version: two people
   * with the same full name at the same company become one, when exactly one other fits. A pair that
   * was split by hand is never joined again. Each merge is recorded and can be split.
   */
  async rematch(scope: Scope): Promise<{ merged: number }> {
    const s = [scope.tenantId, scope.ownerId];
    return this.db.transaction(async (tx) => {
      let merged = 0;
      const people = await tx.all<{
        id: string;
        name_key: string | null;
        created_at: number;
      }>(
        "SELECT id, name_key, created_at FROM people WHERE tenant_id = ? AND owner_id = ? AND merged_into IS NULL ORDER BY created_at, id",
        s,
      );
      const createdAt = new Map(
        people.map((p) => [p.id, Number(p.created_at)]),
      );
      const index = this.index(scope, tx);
      const gone = new Set<string>();
      for (const person of people) {
        if (gone.has(person.id)) continue;
        const self = await this.namedPerson(tx, scope, person.id);
        const emails = await tx.all<{ value: string }>(
          "SELECT value FROM identifiers WHERE person_id = ? AND kind = 'email' AND tenant_id = ? AND owner_id = ? ORDER BY value",
          [person.id, ...s],
        );
        const keys: RecordKeys = {
          nameKey: person.name_key,
          identifiers: emails.map((e) => ({
            kind: "email" as const,
            value: e.value,
          })),
          companyKeys: [
            ...self.companies,
            ...self.domains.flatMap((d) => {
              const key = domainCompanyKey(d);
              return key ? [key] : [];
            }),
          ],
        };
        const fits = new Map<string, MatchReason>();
        for (const { name, fromAddress } of namesToMatch(keys)) {
          const others = (await index.withName(name)).filter(
            (p) => p.id !== person.id && !gone.has(p.id),
          );
          for (const [id, reason] of atSameCompany(
            name,
            keys,
            others,
            fromAddress,
          ))
            if (!fits.has(id)) fits.set(id, reason);
        }
        const [only] = fits;
        if (!only || fits.size !== 1) continue;
        const [split] = await tx.all(
          `SELECT id FROM merges WHERE tenant_id = ? AND owner_id = ? AND split_at IS NOT NULL
             AND ((kept_person_id = ? AND merged_person_id = ?) OR (kept_person_id = ? AND merged_person_id = ?))`,
          [...s, person.id, only[0], only[0], person.id],
        );
        if (split) continue;
        // Keep the older entry, which holds the full name when the other was found by its address.
        const [keep, absorb] =
          (createdAt.get(only[0]) ?? 0) < Number(person.created_at)
            ? [only[0], person.id]
            : [person.id, only[0]];
        await this.mergeInto(tx, scope, keep, absorb, only[1]);
        gone.add(absorb);
        merged++;
      }
      return { merged };
    });
  }

  /** A person's keys as the matching rules read them: name, addresses, companies and domains. */
  private async keysOf(
    tx: SqlDriver,
    scope: Scope,
    id: string,
    nameKey: string | null,
  ): Promise<RecordKeys> {
    const self = await this.namedPerson(tx, scope, id);
    const emails = await tx.all<{ value: string }>(
      "SELECT value FROM identifiers WHERE person_id = ? AND kind = 'email' AND tenant_id = ? AND owner_id = ? ORDER BY value",
      [id, scope.tenantId, scope.ownerId],
    );
    return {
      nameKey,
      identifiers: emails.map((e) => ({
        kind: "email" as const,
        value: e.value,
      })),
      companyKeys: [
        ...self.companies,
        ...self.domains.flatMap((d) => {
          const key = domainCompanyKey(d);
          return key ? [key] : [];
        }),
      ],
    };
  }

  /** Whether the user split these two apart, or said they are two people. */
  private async keptApart(
    tx: SqlDriver,
    scope: Scope,
    a: string,
    b: string,
  ): Promise<boolean> {
    const s = [scope.tenantId, scope.ownerId];
    const rows = await tx.all(
      `SELECT id FROM merges WHERE tenant_id = ? AND owner_id = ? AND split_at IS NOT NULL
         AND ((kept_person_id = ? AND merged_person_id = ?) OR (kept_person_id = ? AND merged_person_id = ?))
       UNION ALL
       SELECT id FROM not_same WHERE tenant_id = ? AND owner_id = ?
         AND ((person_a = ? AND person_b = ?) OR (person_a = ? AND person_b = ?))`,
      [...s, a, b, b, a, ...s, a, b, b, a],
    );
    return rows.length > 0;
  }

  /** Why two people may be one, or null: their names first, then any company they share. */
  private async likeness(
    tx: SqlDriver,
    scope: Scope,
    a: { id: string; name_key: string },
    b: { id: string; name_key: string },
  ): Promise<string | null> {
    const names = nameLikeness(a.name_key, b.name_key);
    if (names === null || (await this.keptApart(tx, scope, a.id, b.id)))
      return null;
    const shared = atSameCompany(
      a.name_key,
      await this.keysOf(tx, scope, a.id, a.name_key),
      [await this.namedPerson(tx, scope, b.id)],
    );
    const tie = [...shared.values()][0];
    return tie?.by === "name_and_company"
      ? `${names}, both at ${tie.company}`
      : names;
  }

  /** Other entries that may be this person, for their page. */
  private async possiblySame(
    scope: Scope,
    id: string,
  ): Promise<{ person: PersonSummary; why: string }[]> {
    const s = [scope.tenantId, scope.ownerId];
    const [self] = await this.db.all<{ id: string; name_key: string | null }>(
      "SELECT id, name_key FROM people WHERE id = ? AND tenant_id = ? AND owner_id = ?",
      [id, ...s],
    );
    const last = self?.name_key?.split(" ").at(-1);
    if (!self?.name_key || !last || !self.name_key.includes(" ")) return [];
    const others = await this.db.all<{ id: string; name_key: string }>(
      `SELECT id, name_key FROM people WHERE tenant_id = ? AND owner_id = ? AND merged_into IS NULL
         AND id <> ? AND name_key LIKE ? ESCAPE '\\' ORDER BY created_at, id`,
      [...s, id, `% ${last.replace(/[\\%_]/g, (c) => `\\${c}`)}`],
    );
    const found: { id: string; why: string }[] = [];
    for (const other of others) {
      const why = await this.likeness(
        this.db,
        scope,
        { id, name_key: self.name_key },
        other,
      );
      if (why) found.push({ id: other.id, why });
    }
    const people = await this.summaries(
      scope,
      found.map((f) => f.id),
    );
    return found.flatMap((f) => {
      const person = people.find((p) => p.id === f.id);
      return person ? [{ person, why: f.why }] : [];
    });
  }

  /**
   * Pairs of entries that may be one person, those that share a company first. A suggestion only:
   * merge a pair with {@link merge}, or say they are two people with {@link markNotSame}.
   */
  async possibleDuplicates(
    scope: Scope,
    limit = 100,
  ): Promise<{ a: PersonSummary; b: PersonSummary; why: string }[]> {
    const people = await this.db.all<{ id: string; name_key: string }>(
      "SELECT id, name_key FROM people WHERE tenant_id = ? AND owner_id = ? AND merged_into IS NULL AND name_key LIKE '% %' ORDER BY created_at, id",
      [scope.tenantId, scope.ownerId],
    );
    const byLast = new Map<string, typeof people>();
    for (const p of people) {
      const last = p.name_key.split(" ").at(-1) ?? "";
      byLast.set(last, [...(byLast.get(last) ?? []), p]);
    }
    const pairs: { a: string; b: string; why: string }[] = [];
    for (const group of byLast.values())
      for (let i = 0; i < group.length; i++)
        for (let j = i + 1; j < group.length; j++) {
          const [a, b] = [group[i], group[j]];
          if (!a || !b) continue;
          const why = await this.likeness(this.db, scope, a, b);
          if (why) pairs.push({ a: a.id, b: b.id, why });
        }
    pairs.sort(
      (x, y) =>
        Number(y.why.includes(", both at ")) -
          Number(x.why.includes(", both at ")) || x.a.localeCompare(y.a),
    );
    const chosen = pairs.slice(0, limit);
    const people2 = await this.summaries(
      scope,
      chosen.flatMap((p) => [p.a, p.b]),
    );
    return chosen.flatMap((p) => {
      const a = people2.find((x) => x.id === p.a);
      const b = people2.find((x) => x.id === p.b);
      return a && b ? [{ a, b, why: p.why }] : [];
    });
  }

  /** Record that two entries are two people: they are never suggested as one again. */
  async markNotSame(scope: Scope, a: string, b: string): Promise<void> {
    if (a === b) throw new Error("Give two different people");
    await this.db.transaction(async (tx) => {
      for (const id of [a, b]) {
        const [row] = await tx.all(
          "SELECT id FROM people WHERE id = ? AND tenant_id = ? AND owner_id = ?",
          [id, scope.tenantId, scope.ownerId],
        );
        if (!row) throw new Error(`No person ${id}`);
      }
      await tx.run(
        `INSERT INTO not_same (id, tenant_id, owner_id, person_a, person_b, created_at)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, owner_id, person_a, person_b) DO NOTHING`,
        [this.id(), scope.tenantId, scope.ownerId, a, b, this.now()],
      );
      await this.event(tx, scope, "not_same", a, { other: b });
    });
  }

  /** Import a contact file of any supported format. Importing the same file again changes nothing. */
  async importFile(
    scope: Scope,
    file: { label: string; text: string },
  ): Promise<ImportReport> {
    const hash = new Bun.CryptoHasher("sha256").update(file.text).digest("hex");
    const [seen] = await this.db.all<{
      id: string;
      label: string;
      imported_at: number;
    }>(
      "SELECT id, label, imported_at FROM sources WHERE tenant_id = ? AND owner_id = ? AND content_hash = ?",
      [scope.tenantId, scope.ownerId, hash],
    );
    if (seen) {
      return {
        status: "already_imported",
        sourceId: seen.id,
        label: seen.label,
        importedAt: seen.imported_at,
      };
    }
    const parsed = importContactFile(file.text);
    const sourceId = this.id();
    return this.db.transaction(async (tx) => {
      await tx.run(
        "INSERT INTO sources (id, tenant_id, owner_id, kind, format, label, content_hash, record_count, imported_at) VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?)",
        [
          sourceId,
          scope.tenantId,
          scope.ownerId,
          parsed.format,
          file.label,
          hash,
          parsed.records.length,
          this.now(),
        ],
      );
      const report = {
        status: "imported" as const,
        sourceId,
        format: parsed.format,
        records: parsed.records.length,
        created: 0,
        updated: 0,
        merged: 0,
        skipped: 0,
        lookalikes: [] as {
          sourceRef: string;
          personId: string;
          lookalikeIds: string[];
        }[],
        warnings: [...parsed.warnings],
      };
      const index = this.index(scope, tx);
      let keptOut = 0;
      for (const record of parsed.records) {
        const plan = await planImport(index, record);
        if (plan.action === "skip") {
          report.skipped++;
          continue;
        }
        if (
          plan.action === "create" &&
          (await this.isKeptOut(tx, scope, plan.keys))
        ) {
          report.skipped++;
          keptOut++;
          continue;
        }
        const personId = await this.applyPlan(
          tx,
          scope,
          plan,
          record,
          sourceId,
        );
        if (plan.action === "create") {
          report.created++;
          if (plan.lookalikes.length > 0) {
            report.lookalikes.push({
              sourceRef: record.sourceRef,
              personId,
              lookalikeIds: plan.lookalikes,
            });
          }
        } else {
          report.updated++;
          report.merged += plan.merges.length;
        }
      }
      if (keptOut > 0)
        report.warnings.push(
          `${keptOut === 1 ? "1 person you removed was" : `${keptOut} people you removed were`} left out. To let someone back: ambit let-back <email>`,
        );
      await this.event(tx, scope, "import", sourceId, {
        label: file.label,
        format: parsed.format,
        created: report.created,
        updated: report.updated,
        merged: report.merged,
        skipped: report.skipped,
      });
      return report;
    });
  }

  /** Carry out one plan for one record. Returns the person the record now belongs to. */
  private async applyPlan(
    tx: SqlDriver,
    scope: Scope,
    plan: Exclude<ImportPlan, { action: "skip" }>,
    record: ContactRecord,
    sourceId: string,
    appearance: "always" | "once" = "always",
  ): Promise<string> {
    const s = [scope.tenantId, scope.ownerId];
    const now = this.now();
    let personId: string;
    let matchedBy: MatchReason | null = null;
    if (plan.action === "create") {
      personId = this.id();
      await tx.run(
        "INSERT INTO people (id, tenant_id, owner_id, display_name, name_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [personId, ...s, record.displayName, plan.keys.nameKey, now, now],
      );
      await this.event(tx, scope, "person_created", personId, {
        sourceId,
        ref: record.sourceRef,
      });
    } else {
      personId = plan.personId;
      matchedBy = plan.matchedBy;
      for (const merge of plan.merges) {
        await this.mergeInto(
          tx,
          scope,
          personId,
          merge.personId,
          merge.matchedBy,
        );
      }
      await tx.run(
        `UPDATE people SET display_name = COALESCE(display_name, ?), name_key = COALESCE(name_key, ?), updated_at = ?
         WHERE id = ? AND tenant_id = ? AND owner_id = ?`,
        [record.displayName, plan.keys.nameKey, now, personId, ...s],
      );
    }

    // Identifiers: the record's raw text beside the key it matched on. An identifier already held by
    // someone stays with them (a shared phone line, say).
    for (const id of plan.keys.identifiers) {
      const domain = id.kind === "email" ? workDomain(id.value) : null;
      await tx.run(
        `INSERT INTO identifiers (id, tenant_id, owner_id, person_id, origin_person_id, kind, value, raw, company_key, source_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, owner_id, kind, value) DO NOTHING`,
        [
          this.id(),
          ...s,
          personId,
          personId,
          id.kind,
          id.value,
          rawFor(record, id.kind, id.value),
          domain ? domainCompanyKey(domain) : null,
          sourceId,
          now,
        ],
      );
    }

    for (const role of record.roles) {
      const companyId = await this.companyId(tx, scope, role.company);
      if (!companyId) continue;
      await tx.run(
        `INSERT INTO roles (id, tenant_id, owner_id, person_id, origin_person_id, company_id, title, source_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, owner_id, origin_person_id, company_id, title) DO NOTHING`,
        [
          this.id(),
          ...s,
          personId,
          personId,
          companyId,
          role.title ?? "",
          sourceId,
          now,
        ],
      );
    }

    const facts = [...record.facts];
    if (record.note) facts.push({ kind: "note", value: record.note });
    for (const fact of facts) {
      await this.insertFact(tx, scope, personId, {
        kind: fact.kind,
        value: fact.value,
        status: "confirmed",
        sourceKind: "import",
        sourceRef: `${sourceId}#${record.sourceRef}`,
        quote: null,
      });
    }

    if (appearance === "once") {
      // A mail account is one source with thousands of messages: note it on the person once.
      const [seen] = await tx.all(
        "SELECT 1 AS one FROM appearances WHERE person_id = ? AND source_id = ? AND tenant_id = ? AND owner_id = ? LIMIT 1",
        [personId, sourceId, ...s],
      );
      if (seen) return personId;
    }
    await tx.run(
      `INSERT INTO appearances (id, tenant_id, owner_id, person_id, origin_person_id, source_id, source_ref, matched_by, known_since, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        this.id(),
        ...s,
        personId,
        personId,
        sourceId,
        record.sourceRef,
        matchedBy ? JSON.stringify(matchedBy) : null,
        record.knownSince,
        now,
      ],
    );
    return personId;
  }

  private async companyId(
    tx: SqlDriver,
    scope: Scope,
    name: string,
  ): Promise<string | null> {
    const key = toCompanyKey(name);
    if (key === "") return null;
    await tx.run(
      "INSERT INTO companies (id, tenant_id, owner_id, name, key, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, owner_id, key) DO NOTHING",
      [this.id(), scope.tenantId, scope.ownerId, name.trim(), key, this.now()],
    );
    const [row] = await tx.all<{ id: string }>(
      "SELECT id FROM companies WHERE tenant_id = ? AND owner_id = ? AND key = ?",
      [scope.tenantId, scope.ownerId, key],
    );
    return row?.id ?? null;
  }

  /** Move everything of `mergedId` onto `keptId`, and record why. */
  private async mergeInto(
    tx: SqlDriver,
    scope: Scope,
    keptId: string,
    mergedId: string,
    reason: MatchReason | { by: "by_hand" },
  ): Promise<string> {
    const s = [scope.tenantId, scope.ownerId];
    for (const table of PERSON_TABLES) {
      await tx.run(
        `UPDATE ${table} SET person_id = ? WHERE person_id = ? AND tenant_id = ? AND owner_id = ?`,
        [keptId, mergedId, ...s],
      );
    }
    await tx.run(
      "UPDATE people SET merged_into = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND owner_id = ?",
      [keptId, this.now(), mergedId, ...s],
    );
    // People merged into the merged person earlier now point at the kept one directly.
    await tx.run(
      "UPDATE people SET merged_into = ? WHERE merged_into = ? AND tenant_id = ? AND owner_id = ?",
      [keptId, mergedId, ...s],
    );
    const mergeId = this.id();
    await tx.run(
      "INSERT INTO merges (id, tenant_id, owner_id, kept_person_id, merged_person_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [mergeId, ...s, keptId, mergedId, JSON.stringify(reason), this.now()],
    );
    await this.event(tx, scope, "merged", keptId, {
      mergeId,
      mergedId,
      reason,
    });
    return mergeId;
  }

  /** Merge two people by hand. Returns the merge, which {@link split} undoes. */
  async merge(scope: Scope, keepId: string, absorbId: string): Promise<string> {
    if (keepId === absorbId)
      throw new Error("A person cannot be merged into themselves");
    return this.db.transaction(async (tx) => {
      for (const id of [keepId, absorbId]) {
        const [row] = await tx.all<{ merged_into: string | null }>(
          "SELECT merged_into FROM people WHERE id = ? AND tenant_id = ? AND owner_id = ?",
          [id, scope.tenantId, scope.ownerId],
        );
        if (!row) throw new Error(`No person ${id}`);
        if (row.merged_into)
          throw new Error(`${id} was already merged into ${row.merged_into}`);
      }
      return this.mergeInto(tx, scope, keepId, absorbId, { by: "by_hand" });
    });
  }

  /**
   * Undo a merge: the merged person, and everyone merged into them before, get back everything that
   * was first recorded for them.
   */
  async split(scope: Scope, mergeId: string): Promise<void> {
    const s = [scope.tenantId, scope.ownerId];
    await this.db.transaction(async (tx) => {
      const [merge] = await tx.all<{
        kept_person_id: string;
        merged_person_id: string;
        split_at: number | null;
      }>(
        "SELECT kept_person_id, merged_person_id, split_at FROM merges WHERE id = ? AND tenant_id = ? AND owner_id = ?",
        [mergeId, ...s],
      );
      if (!merge) throw new Error(`No merge ${mergeId}`);
      if (merge.split_at !== null)
        throw new Error(`Merge ${mergeId} was already split`);
      // Everyone whose rows came along with the merged person: them, and those merged into them
      // before this merge, transitively, not counting merges already split.
      const group = new Set([merge.merged_person_id]);
      const earlier = await tx.all<{
        kept_person_id: string;
        merged_person_id: string;
      }>(
        "SELECT kept_person_id, merged_person_id FROM merges WHERE tenant_id = ? AND owner_id = ? AND split_at IS NULL AND id <> ?",
        [...s, mergeId],
      );
      let grew = true;
      while (grew) {
        grew = false;
        for (const m of earlier) {
          if (group.has(m.kept_person_id) && !group.has(m.merged_person_id)) {
            group.add(m.merged_person_id);
            grew = true;
          }
        }
      }
      const members = [...group];
      const marks = members.map(() => "?").join(", ");
      for (const table of PERSON_TABLES) {
        await tx.run(
          `UPDATE ${table} SET person_id = ? WHERE person_id = ? AND origin_person_id IN (${marks}) AND tenant_id = ? AND owner_id = ?`,
          [merge.merged_person_id, merge.kept_person_id, ...members, ...s],
        );
      }
      await tx.run(
        "UPDATE people SET merged_into = NULL, updated_at = ? WHERE id = ? AND tenant_id = ? AND owner_id = ?",
        [this.now(), merge.merged_person_id, ...s],
      );
      const others = members.filter((id) => id !== merge.merged_person_id);
      if (others.length > 0) {
        await tx.run(
          `UPDATE people SET merged_into = ? WHERE id IN (${others.map(() => "?").join(", ")}) AND tenant_id = ? AND owner_id = ?`,
          [merge.merged_person_id, ...others, ...s],
        );
      }
      await tx.run("UPDATE merges SET split_at = ? WHERE id = ?", [
        this.now(),
        mergeId,
      ]);
      await this.event(tx, scope, "split", merge.kept_person_id, {
        mergeId,
        restored: merge.merged_person_id,
      });
    });
  }

  private async insertFact(
    tx: SqlDriver,
    scope: Scope,
    personId: string,
    fact: {
      kind: FactKind;
      value: string;
      status: FactStatus;
      sourceKind: FactSourceKind;
      sourceRef: string | null;
      quote: string | null;
      asOf?: string | null;
    },
  ): Promise<AddFactResult> {
    const value = normalizeFactValue(fact.kind, fact.value);
    const key = factKey(fact.kind, fact.value);
    if (value === null || key === null) return { status: "invalid" };
    // The same fact, on this person or anyone merged into them, removed or not.
    const [existing] = await tx.all<{
      id: string;
      status: FactStatus;
      value: string;
    }>(
      "SELECT id, status, value FROM facts WHERE person_id = ? AND key = ? AND tenant_id = ? AND owner_id = ? ORDER BY created_at, id LIMIT 1",
      [personId, key, scope.tenantId, scope.ownerId],
    );
    if (existing) {
      if (existing.status === "removed")
        return { status: "removed_before", factId: existing.id };
      // The same birthday, now with its year: keep the fuller date.
      if (isMoreSpecificDate(existing.value, value)) {
        await tx.run("UPDATE facts SET value = ? WHERE id = ?", [
          value,
          existing.id,
        ]);
      }
      return { status: "exists", factId: existing.id };
    }
    const id = this.id();
    await tx.run(
      `INSERT INTO facts (id, tenant_id, owner_id, person_id, origin_person_id, kind, value, key, status, source_kind, source_ref, quote, as_of, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        scope.tenantId,
        scope.ownerId,
        personId,
        personId,
        fact.kind,
        value,
        key,
        fact.status,
        fact.sourceKind,
        fact.sourceRef,
        fact.quote,
        fact.asOf ?? null,
        this.now(),
      ],
    );
    return { status: "added", factId: id };
  }

  /**
   * Add a fact about a person. A fact removed before is not added again, from any source: removing
   * is final until the person adds it back by hand with {@link restoreFact}.
   */
  async addFact(
    scope: Scope,
    personId: string,
    fact: {
      kind: FactKind;
      value: string;
      status?: Exclude<FactStatus, "removed">;
      sourceKind: FactSourceKind;
      sourceRef?: string | null;
      quote?: string | null;
      /** When the source says it was so: a year, month or day. */
      asOf?: string | null;
    },
  ): Promise<AddFactResult> {
    const asOf = fact.asOf ? normalizeAsOf(fact.asOf) : null;
    if (fact.asOf && asOf === null) return { status: "invalid" };
    return this.db.transaction(async (tx) => {
      const live = await this.resolvePersonId(tx, scope, personId);
      if (!live) throw new Error(`No person ${personId}`);
      const result = await this.insertFact(tx, scope, live, {
        kind: fact.kind,
        value: fact.value,
        status: fact.status ?? "confirmed",
        sourceKind: fact.sourceKind,
        sourceRef: fact.sourceRef ?? null,
        quote: fact.quote ?? null,
        asOf,
      });
      if (result.status === "added") {
        await this.event(tx, scope, "fact_added", live, {
          factId: result.factId,
          kind: fact.kind,
        });
      }
      return result;
    });
  }

  private setFactStatus(
    scope: Scope,
    factId: string,
    action: FactAction,
  ): Promise<boolean> {
    return this.db.transaction((tx) =>
      this.applyFactStatus(tx, scope, factId, action),
    );
  }

  /** The same change to several facts, all or none. Returns how many it applied to. */
  async reviewFacts(
    scope: Scope,
    factIds: readonly string[],
    action: FactAction,
  ): Promise<number> {
    return this.db.transaction(async (tx) => {
      let done = 0;
      for (const id of new Set(factIds))
        if (await this.applyFactStatus(tx, scope, id, action)) done++;
      return done;
    });
  }

  private async applyFactStatus(
    tx: SqlDriver,
    scope: Scope,
    factId: string,
    action: FactAction,
  ): Promise<boolean> {
    const [fact] = await tx.all<{
      person_id: string;
      status: FactStatus;
      status_before_removal: FactStatus | null;
      source_kind: FactSourceKind;
    }>(
      "SELECT person_id, status, status_before_removal, source_kind FROM facts WHERE id = ? AND tenant_id = ? AND owner_id = ?",
      [factId, scope.tenantId, scope.ownerId],
    );
    if (!fact) return false;
    if (action === "restore" && fact.status !== "removed") return false;
    if (action === "remove" && fact.status === "removed") return true;
    // Only what an AI client saved was ever waiting for review.
    if (
      action === "reopen" &&
      (fact.status !== "confirmed" ||
        !["conversation", "research"].includes(fact.source_kind))
    )
      return false;
    const status: FactStatus =
      action === "remove"
        ? "removed"
        : action === "confirm"
          ? "confirmed"
          : action === "reopen"
            ? "captured"
            : (fact.status_before_removal ?? "confirmed");
    await tx.run(
      "UPDATE facts SET status = ?, removed_at = ?, status_before_removal = ? WHERE id = ? AND tenant_id = ? AND owner_id = ?",
      [
        status,
        status === "removed" ? this.now() : null,
        status === "removed" ? fact.status : null,
        factId,
        scope.tenantId,
        scope.ownerId,
      ],
    );
    await this.event(tx, scope, `fact_${status}`, fact.person_id, {
      factId,
      ...(action === "restore" ? { restored: true } : {}),
    });
    return true;
  }

  /** Remove a fact. It stays removed: the same fact is never added again by an import or a capture. */
  removeFact(scope: Scope, factId: string): Promise<boolean> {
    return this.setFactStatus(scope, factId, "remove");
  }

  /** Keep a captured or suggested fact: the person has checked it. */
  confirmFact(scope: Scope, factId: string): Promise<boolean> {
    return this.setFactStatus(scope, factId, "confirm");
  }

  /**
   * Undo a removal, by the person's own choice: the fact comes back as it was, so a captured fact is
   * still waiting for review. False when the fact was not removed.
   */
  restoreFact(scope: Scope, factId: string): Promise<boolean> {
    return this.setFactStatus(scope, factId, "restore");
  }

  /** The person an ID names now: themselves, or whoever they were merged into. */
  private async resolvePersonId(
    tx: SqlDriver,
    scope: Scope,
    personId: string,
  ): Promise<string | null> {
    const [row] = await tx.all<{ id: string; merged_into: string | null }>(
      "SELECT id, merged_into FROM people WHERE id = ? AND tenant_id = ? AND owner_id = ?",
      [personId, scope.tenantId, scope.ownerId],
    );
    if (!row) return null;
    return row.merged_into ?? row.id;
  }

  /** The work domains of the user's own mailboxes: none for personal mail like gmail.com. */
  private async ownWorkDomains(scope: Scope): Promise<string[]> {
    const rows = await this.db.all<{ account: string }>(
      "SELECT DISTINCT account FROM connections WHERE tenant_id = ? AND owner_id = ?",
      [scope.tenantId, scope.ownerId],
    );
    return [
      ...new Set(
        rows.flatMap((r) => {
          const domain = workDomain(r.account.trim().toLowerCase());
          return domain ? [domain] : [];
        }),
      ),
    ];
  }

  /**
   * Which people are colleagues: they have an address at the work domain of one of the user's own
   * mailboxes, or a subdomain of it. Of `ids` when given, else of everyone.
   */
  private async colleagues(scope: Scope, ids?: string[]): Promise<Set<string>> {
    const domains = await this.ownWorkDomains(scope);
    if (domains.length === 0 || ids?.length === 0) return new Set();
    const rows = await this.db.all<{ person_id: string; value: string }>(
      `SELECT person_id, value FROM identifiers WHERE kind = 'email' AND tenant_id = ? AND owner_id = ?${
        ids ? ` AND person_id IN (${ids.map(() => "?").join(", ")})` : ""
      }`,
      [scope.tenantId, scope.ownerId, ...(ids ?? [])],
    );
    const found = new Set<string>();
    for (const row of rows) {
      const domain = emailDomain(row.value);
      if (domains.some((d) => domain === d || domain.endsWith(`.${d}`)))
        found.add(row.person_id);
    }
    return found;
  }

  private async summaries(
    scope: Scope,
    ids: string[],
  ): Promise<PersonSummary[]> {
    if (ids.length === 0) return [];
    const marks = ids.map(() => "?").join(", ");
    const s = [scope.tenantId, scope.ownerId];
    const people = await this.db.all<{
      id: string;
      display_name: string | null;
    }>(
      `SELECT id, display_name FROM people WHERE id IN (${marks}) AND tenant_id = ? AND owner_id = ?`,
      [...ids, ...s],
    );
    const roles = await this.db.all<{
      person_id: string;
      name: string;
      title: string;
    }>(
      `SELECT r.person_id, c.name, r.title FROM roles r JOIN companies c ON c.id = r.company_id
       WHERE r.person_id IN (${marks}) AND r.tenant_id = ? AND r.owner_id = ? ORDER BY r.created_at, r.id`,
      [...ids, ...s],
    );
    const emails = await this.db.all<{ person_id: string; value: string }>(
      `SELECT person_id, value FROM identifiers WHERE person_id IN (${marks}) AND kind = 'email' AND tenant_id = ? AND owner_id = ? ORDER BY created_at, id`,
      [...ids, ...s],
    );
    const byId = new Map(people.map((p) => [p.id, p]));
    const colleagues = await this.colleagues(scope, ids);
    return ids.flatMap((id) => {
      const person = byId.get(id);
      if (!person) return [];
      const role = roles.find((r) => r.person_id === id);
      return [
        {
          id,
          name: person.display_name,
          ...(colleagues.has(id) ? { colleague: true as const } : {}),
          headline: role
            ? role.title
              ? `${role.title} at ${role.name}`
              : role.name
            : null,
          email: emails.find((e) => e.person_id === id)?.value ?? null,
        },
      ];
    });
  }

  /** Search people by name, email, phone, LinkedIn profile or company. */
  async searchPeople(
    scope: Scope,
    query: string,
    limit = 20,
  ): Promise<PersonSummary[]> {
    const text = query.trim();
    const s = [scope.tenantId, scope.ownerId];
    if (text === "") {
      const rows = await this.db.all<{ id: string }>(
        "SELECT id FROM people WHERE tenant_id = ? AND owner_id = ? AND merged_into IS NULL ORDER BY display_name, id LIMIT ?",
        [...s, limit],
      );
      return this.summaries(
        scope,
        rows.map((r) => r.id),
      );
    }
    const name = likePattern(nameKey(text));
    const raw = likePattern(text.toLowerCase());
    const company = likePattern(toCompanyKey(text));
    const rows = await this.db.all<{ id: string }>(
      `SELECT p.id FROM people p
       WHERE p.tenant_id = ? AND p.owner_id = ? AND p.merged_into IS NULL AND (
         p.name_key LIKE ? ESCAPE '\\'
         OR EXISTS (SELECT 1 FROM identifiers i WHERE i.person_id = p.id AND i.value LIKE ? ESCAPE '\\')
         OR EXISTS (SELECT 1 FROM roles r JOIN companies c ON c.id = r.company_id
                    WHERE r.person_id = p.id AND c.key LIKE ? ESCAPE '\\'))
       ORDER BY p.display_name, p.id LIMIT ?`,
      [...s, name, raw, company, limit],
    );
    return this.summaries(
      scope,
      rows.map((r) => r.id),
    );
  }

  /** People who work, or worked, at a company: by role, or by a work email at its domain. */
  async peopleAt(
    scope: Scope,
    company: string,
    limit = 50,
  ): Promise<PersonSummary[]> {
    const name = toCompanyKey(company);
    const key = joined(name);
    if (key === "") return [];
    const domains = await this.learnedDomains(scope, name);
    const atDomain = domains
      .map(() => "i.value LIKE ? ESCAPE '\\'")
      .join(" OR ");
    const rows = await this.db.all<{ id: string }>(
      `SELECT p.id FROM people p
       WHERE p.tenant_id = ? AND p.owner_id = ? AND p.merged_into IS NULL AND (
         EXISTS (SELECT 1 FROM roles r JOIN companies c ON c.id = r.company_id
                 WHERE r.person_id = p.id AND REPLACE(c.key, ' ', '') = ?)
         OR EXISTS (SELECT 1 FROM identifiers i WHERE i.person_id = p.id
                    AND (REPLACE(i.company_key, ' ', '') = ?${domains.length > 0 ? ` OR (i.kind = 'email' AND (${atDomain}))` : ""})))
       ORDER BY p.display_name, p.id LIMIT ?`,
      [
        scope.tenantId,
        scope.ownerId,
        key,
        key,
        ...domains.map((d) => `%@${d.replace(/[\\%_]/g, (c) => `\\${c}`)}`),
        limit,
      ],
    );
    return this.summaries(
      scope,
      rows.map((r) => r.id),
    );
  }

  /**
   * Work domains learned for a company from people known both ways: a role at the company and an
   * address at a domain that fits it ({@link domainFitsCompany}), as a law firm's initials do. A
   * domain where people with roles work elsewhere (a shared or reused domain) is not learned.
   */
  private async learnedDomains(scope: Scope, name: string): Promise<string[]> {
    const s = [scope.tenantId, scope.ownerId];
    const key = joined(name);
    const both = await this.db.all<{ value: string }>(
      `SELECT DISTINCT i.value FROM identifiers i JOIN roles r ON r.person_id = i.person_id
       JOIN companies c ON c.id = r.company_id
       WHERE i.tenant_id = ? AND i.owner_id = ? AND i.kind = 'email' AND REPLACE(c.key, ' ', '') = ?`,
      [...s, key],
    );
    const learned: string[] = [];
    for (const domain of new Set(
      both.flatMap((b) => workDomain(b.value) ?? []),
    )) {
      if (!domainFitsCompany(domain, name)) continue;
      const elsewhere = await this.db.all(
        `SELECT 1 AS one FROM identifiers i WHERE i.tenant_id = ? AND i.owner_id = ? AND i.kind = 'email'
           AND i.value LIKE ? ESCAPE '\\'
           AND EXISTS (SELECT 1 FROM roles r WHERE r.person_id = i.person_id)
           AND NOT EXISTS (SELECT 1 FROM roles r JOIN companies c ON c.id = r.company_id
                           WHERE r.person_id = i.person_id AND REPLACE(c.key, ' ', '') = ?)
         LIMIT 1`,
        [...s, `%@${domain.replace(/[\\%_]/g, (c) => `\\${c}`)}`, key],
      );
      if (elsewhere.length === 0) learned.push(domain);
    }
    return learned;
  }

  /** Everything known about one person. An ID merged away leads to the person it was merged into. */
  async getPerson(scope: Scope, personId: string): Promise<PersonView | null> {
    const id = await this.resolvePersonId(this.db, scope, personId);
    if (!id) return null;
    const s = [scope.tenantId, scope.ownerId];
    const [person] = await this.db.all<{
      id: string;
      display_name: string | null;
      created_at: number;
      updated_at: number;
    }>(
      "SELECT id, display_name, created_at, updated_at FROM people WHERE id = ? AND tenant_id = ? AND owner_id = ?",
      [id, ...s],
    );
    if (!person) return null;
    const identifiers = await this.db.all<{
      kind: string;
      value: string;
      raw: string;
    }>(
      "SELECT kind, value, raw FROM identifiers WHERE person_id = ? AND tenant_id = ? AND owner_id = ? ORDER BY created_at, id",
      [id, ...s],
    );
    const roles = await this.db.all<{ name: string; title: string }>(
      `SELECT c.name, r.title FROM roles r JOIN companies c ON c.id = r.company_id
       WHERE r.person_id = ? AND r.tenant_id = ? AND r.owner_id = ? ORDER BY r.created_at, r.id`,
      [id, ...s],
    );
    const facts = await this.db.all<Row>(
      `SELECT id, kind, value, status, source_kind, source_ref, quote, as_of, created_at FROM facts
       WHERE person_id = ? AND status <> 'removed' AND tenant_id = ? AND owner_id = ? ORDER BY created_at, id`,
      [id, ...s],
    );
    const appearances = await this.db.all<Row>(
      `SELECT src.label, src.format, a.source_ref, a.matched_by, a.known_since FROM appearances a
       JOIN sources src ON src.id = a.source_id
       WHERE a.person_id = ? AND a.tenant_id = ? AND a.owner_id = ? ORDER BY a.created_at, a.id`,
      [id, ...s],
    );
    const merges = await this.db.all<Row>(
      `SELECT id, merged_person_id, reason, created_at FROM merges
       WHERE kept_person_id = ? AND split_at IS NULL AND tenant_id = ? AND owner_id = ? ORDER BY created_at, id`,
      [id, ...s],
    );
    const tags = await this.db.all<{ name: string }>(
      `SELECT DISTINCT t.name FROM person_tags pt JOIN tags t ON t.id = pt.tag_id
       WHERE pt.person_id = ? AND pt.tenant_id = ? AND pt.owner_id = ? ORDER BY t.name`,
      [id, ...s],
    );
    const relationship = await this.relationship(scope, id);
    // One role per company and title, whatever source it came from; a company named with no title
    // says nothing more when another source gives a title there.
    const seenRoles = new Set<string>();
    const titled = new Set(
      roles.filter((r) => r.title !== "").map((r) => r.name),
    );
    const colleague = (await this.colleagues(scope, [id])).has(id);
    return {
      id,
      name: person.display_name,
      ...(colleague ? { colleague: true as const } : {}),
      identifiers,
      roles: roles.flatMap((r) => {
        const key = `${r.name}\u0000${r.title}`;
        if (seenRoles.has(key) || (r.title === "" && titled.has(r.name)))
          return [];
        seenRoles.add(key);
        return [{ company: r.name, title: r.title === "" ? null : r.title }];
      }),
      facts: facts.map((f) => ({
        id: String(f.id),
        kind: f.kind as FactKind,
        value: String(f.value),
        status: f.status as FactStatus,
        source: {
          kind: f.source_kind as FactSourceKind,
          ref: (f.source_ref as string | null) ?? null,
        },
        quote: (f.quote as string | null) ?? null,
        asOf: (f.as_of as string | null) ?? null,
        createdAt: Number(f.created_at),
      })),
      knows: await this.links(scope, id),
      lastLookedUp: (await this.lookedUp(scope, id)).get(id) ?? null,
      pages: await this.pages(scope, id),
      appearances: appearances.map((a) => ({
        source: String(a.label),
        format: String(a.format),
        ref: String(a.source_ref),
        matchedBy: parseJson<MatchReason>(a.matched_by),
        knownSince: (a.known_since as string | null) ?? null,
      })),
      merges: merges.map((m) => ({
        id: String(m.id),
        mergedPersonId: String(m.merged_person_id),
        reason: parseJson<MatchReason | { by: "by_hand" }>(m.reason) ?? {
          by: "by_hand",
        },
        createdAt: Number(m.created_at),
      })),
      tags: tags.map((t) => t.name),
      possiblySame: await this.possiblySame(scope, id),
      relationship: relationship ?? emptyRelationship(),
      createdAt: person.created_at,
      updatedAt: person.updated_at,
    };
  }

  // Connections: mail and calendar accounts, each one source.

  private toConnection(row: Row): Connection {
    return {
      id: String(row.id),
      provider: String(row.provider),
      account: String(row.account),
      sourceId: String(row.source_id),
      settings: parseJson<Record<string, unknown>>(row.settings) ?? {},
      state: parseJson<Record<string, unknown>>(row.state) ?? {},
      status: row.status as Connection["status"],
      lastSyncedAt:
        row.last_synced_at === null ? null : Number(row.last_synced_at),
      lastError: (row.last_error as string | null) ?? null,
      createdAt: Number(row.created_at),
    };
  }

  /**
   * Record a mail or calendar account. Connecting the same account again reconnects it, keeping
   * what was synced before.
   */
  async connect(
    scope: Scope,
    provider: string,
    account: string,
    settings: Record<string, unknown> = {},
  ): Promise<Connection> {
    const s = [scope.tenantId, scope.ownerId];
    const accountKey = account.trim().toLowerCase();
    return this.db.transaction(async (tx) => {
      const [existing] = await tx.all<Row>(
        "SELECT * FROM connections WHERE tenant_id = ? AND owner_id = ? AND provider = ? AND account = ?",
        [...s, provider, accountKey],
      );
      if (existing) {
        await tx.run(
          "UPDATE connections SET settings = ?, status = 'connected', last_error = NULL WHERE id = ?",
          [JSON.stringify(settings), existing.id],
        );
        await this.event(tx, scope, "reconnected", String(existing.id), {
          provider,
          account: accountKey,
        });
        return this.toConnection({
          ...existing,
          settings: JSON.stringify(settings),
          status: "connected",
          last_error: null,
        });
      }
      const sourceId = this.id();
      await tx.run(
        "INSERT INTO sources (id, tenant_id, owner_id, kind, format, label, content_hash, record_count, imported_at) VALUES (?, ?, ?, 'connection', ?, ?, ?, 0, ?)",
        [
          sourceId,
          ...s,
          provider,
          accountKey,
          `connection:${provider}:${accountKey}`,
          this.now(),
        ],
      );
      const id = this.id();
      const now = this.now();
      await tx.run(
        "INSERT INTO connections (id, tenant_id, owner_id, provider, account, source_id, settings, state, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, '{}', 'connected', ?)",
        [
          id,
          ...s,
          provider,
          accountKey,
          sourceId,
          JSON.stringify(settings),
          now,
        ],
      );
      await this.event(tx, scope, "connected", id, {
        provider,
        account: accountKey,
      });
      const [row] = await tx.all<Row>(
        "SELECT * FROM connections WHERE id = ?",
        [id],
      );
      if (!row) throw new Error("unreachable: connection just inserted");
      return this.toConnection(row);
    });
  }

  async connections(scope: Scope): Promise<Connection[]> {
    const rows = await this.db.all<Row>(
      "SELECT * FROM connections WHERE tenant_id = ? AND owner_id = ? ORDER BY created_at, id",
      [scope.tenantId, scope.ownerId],
    );
    return rows.map((row) => this.toConnection(row));
  }

  /** The account's own sync, once it has run, or null when only copies of the mailbox were read. */
  async liveConnection(
    scope: Scope,
    account: string,
  ): Promise<Connection | null> {
    const key = account.trim().toLowerCase();
    return (
      (await this.connections(scope)).find(
        (c) =>
          c.account === key &&
          c.status === "connected" &&
          c.lastSyncedAt !== null &&
          !MAILBOX_COPIES.has(c.provider),
      ) ?? null
    );
  }

  /**
   * An account's own sync has read everything: drop what earlier copies of the same mailbox (an
   * export, or headers read through the AI client) recorded, so no message or meeting counts twice.
   * The people they added stay.
   */
  async retireCopies(scope: Scope, connection: Connection): Promise<number> {
    let dropped = 0;
    for (const copy of await this.connections(scope)) {
      if (
        copy.account !== connection.account ||
        copy.status === "disconnected" ||
        !MAILBOX_COPIES.has(copy.provider)
      )
        continue;
      dropped += (await this.disconnect(scope, copy.id, { forget: true }))
        .forgotten;
    }
    return dropped;
  }

  /**
   * Move the mail of an export of this account to the account's own sync, so the sync reads only what
   * is newer. Returns when the export's mail ends, or null when there is no export, or it starts well
   * after `from` and so may leave out older mail.
   */
  async adoptExport(
    scope: Scope,
    connection: Connection,
    from: number,
  ): Promise<number | null> {
    const copy = (await this.connections(scope)).find(
      (c) =>
        c.account === connection.account &&
        c.provider === "takeout" &&
        c.status !== "disconnected",
    );
    if (!copy) return null;
    const { email } = await this.interactionCoverage(scope, copy.sourceId);
    if (
      email.earliest === null ||
      email.latest === null ||
      email.earliest > from + 45 * 86_400_000
    )
      return null;
    const s = [scope.tenantId, scope.ownerId];
    await this.db.transaction(async (tx) => {
      // What the sync has read itself stays; the export's record of the same message goes.
      await tx.run(
        `DELETE FROM interactions WHERE source_id = ? AND kind = 'email' AND tenant_id = ? AND owner_id = ?
           AND external_id IN (SELECT external_id FROM interactions WHERE source_id = ? AND tenant_id = ? AND owner_id = ?)`,
        [copy.sourceId, ...s, connection.sourceId, ...s],
      );
      await tx.run(
        "UPDATE interactions SET source_id = ? WHERE source_id = ? AND kind = 'email' AND tenant_id = ? AND owner_id = ?",
        [connection.sourceId, copy.sourceId, ...s],
      );
      await tx.run(
        `UPDATE appearances SET source_id = ? WHERE source_id = ? AND tenant_id = ? AND owner_id = ?
           AND person_id NOT IN (SELECT person_id FROM appearances WHERE source_id = ? AND tenant_id = ? AND owner_id = ?)`,
        [connection.sourceId, copy.sourceId, ...s, connection.sourceId, ...s],
      );
      await this.event(tx, scope, "export_adopted", connection.id, {
        from: copy.id,
      });
    });
    return email.latest;
  }

  /** Save where a sync got to, and how it went. */
  async updateConnection(
    scope: Scope,
    connectionId: string,
    update: {
      state?: Record<string, unknown>;
      status?: Connection["status"];
      lastSyncedAt?: number;
      lastError?: string | null;
    },
  ): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (update.state !== undefined) {
      sets.push("state = ?");
      values.push(JSON.stringify(update.state));
    }
    if (update.status !== undefined) {
      sets.push("status = ?");
      values.push(update.status);
    }
    if (update.lastSyncedAt !== undefined) {
      sets.push("last_synced_at = ?");
      values.push(update.lastSyncedAt);
    }
    if (update.lastError !== undefined) {
      sets.push("last_error = ?");
      values.push(update.lastError);
    }
    if (sets.length === 0) return;
    await this.db.run(
      `UPDATE connections SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ? AND owner_id = ?`,
      [...values, connectionId, scope.tenantId, scope.ownerId],
    );
  }

  /**
   * Stop syncing an account. With `forget`, also delete every interaction it brought in. People it
   * added stay, with anything else known about them; their scores fall back to what is left.
   */
  async disconnect(
    scope: Scope,
    connectionId: string,
    options: { forget?: boolean } = {},
  ): Promise<{ forgotten: number }> {
    const s = [scope.tenantId, scope.ownerId];
    return this.db.transaction(async (tx) => {
      const [row] = await tx.all<Row>(
        "SELECT * FROM connections WHERE id = ? AND tenant_id = ? AND owner_id = ?",
        [connectionId, ...s],
      );
      if (!row) throw new Error(`No connection ${connectionId}`);
      await tx.run(
        "UPDATE connections SET status = 'disconnected', state = '{}' WHERE id = ?",
        [connectionId],
      );
      let forgotten = 0;
      if (options.forget) {
        const deleted = await tx.all(
          "DELETE FROM interactions WHERE source_id = ? AND tenant_id = ? AND owner_id = ? RETURNING id",
          [row.source_id, ...s],
        );
        forgotten = deleted.length;
        await tx.run(
          "DELETE FROM appearances WHERE source_id = ? AND tenant_id = ? AND owner_id = ?",
          [row.source_id, ...s],
        );
      }
      await this.event(tx, scope, "disconnected", connectionId, {
        forget: options.forget === true,
        forgotten,
      });
      return { forgotten };
    });
  }

  /**
   * Tie interactions found in mail or a calendar to people, and record them. Each counterpart is
   * matched by the same rules as an import. Someone unknown becomes a new person only when the
   * interaction allows it (mail you sent, meetings): see `interactionFromMail`.
   */
  async recordInteractions(
    scope: Scope,
    sourceId: string,
    found: readonly FoundInteraction[],
  ): Promise<InteractionReport> {
    const report: InteractionReport = {
      added: 0,
      newPeople: 0,
      unknownSkipped: 0,
    };
    if (found.length === 0) return report;
    // Mail you sent and meetings first: a reply in the same batch then finds the person they added.
    const ordered = [...found].sort(
      (a, b) => Number(b.mayCreatePeople) - Number(a.mayCreatePeople),
    );
    return this.db.transaction(async (tx) => {
      const index = this.index(scope, tx);
      for (const interaction of ordered) {
        for (const counterpart of interaction.counterparts) {
          const record = emptyContact(
            `${interaction.kind} ${interaction.externalId}`,
          );
          record.displayName = counterpart.name;
          record.emails = [counterpart.email];
          const plan = await planImport(index, record);
          if (plan.action === "skip") continue;
          if (
            plan.action === "create" &&
            (!interaction.mayCreatePeople ||
              (await this.isKeptOut(tx, scope, plan.keys)))
          ) {
            report.unknownSkipped++;
            continue;
          }
          const personId = await this.applyPlan(
            tx,
            scope,
            plan,
            record,
            sourceId,
            "once",
          );
          if (plan.action === "create") report.newPeople++;
          const inserted = await tx.all(
            `INSERT INTO interactions (id, tenant_id, owner_id, person_id, origin_person_id, source_id, external_id, kind, direction, at, subject, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (tenant_id, owner_id, source_id, external_id, origin_person_id) DO NOTHING RETURNING id`,
            [
              this.id(),
              scope.tenantId,
              scope.ownerId,
              personId,
              personId,
              sourceId,
              interaction.externalId,
              interaction.kind,
              interaction.direction,
              interaction.at,
              await this.withoutRemoved(tx, scope, interaction.subject),
              this.now(),
            ],
          );
          report.added += inserted.length;
        }
      }
      return report;
    });
  }

  /** Which of these ids from a source are already recorded, and when each was, so a sync can skip fetching them again. */
  async recordedExternalIds(
    scope: Scope,
    sourceId: string,
    externalIds: readonly string[],
  ): Promise<Map<string, number>> {
    const known = new Map<string, number>();
    for (let i = 0; i < externalIds.length; i += 500) {
      const chunk = externalIds.slice(i, i + 500);
      const rows = await this.db.all<{ external_id: string; at: number }>(
        `SELECT DISTINCT external_id, at FROM interactions WHERE source_id = ? AND tenant_id = ? AND owner_id = ?
           AND external_id IN (${chunk.map(() => "?").join(", ")})`,
        [sourceId, scope.tenantId, scope.ownerId, ...chunk],
      );
      for (const row of rows) known.set(row.external_id, Number(row.at));
    }
    return known;
  }

  /**
   * Drop this source's interactions after a time, so a sync can list them again as they now stand:
   * a calendar's future meetings move and get cancelled.
   */
  async forgetInteractionsAfter(
    scope: Scope,
    sourceId: string,
    kind: Interaction["kind"],
    after: number,
  ): Promise<number> {
    const deleted = await this.db.all(
      "DELETE FROM interactions WHERE source_id = ? AND kind = ? AND at > ? AND tenant_id = ? AND owner_id = ? RETURNING id",
      [sourceId, kind, after, scope.tenantId, scope.ownerId],
    );
    return deleted.length;
  }

  /**
   * Drop this source's interactions of one kind in a window, so the window can be recorded again as
   * it now stands: a calendar read again shows moved and cancelled meetings as they are.
   */
  async forgetInteractionsBetween(
    scope: Scope,
    sourceId: string,
    kind: Interaction["kind"],
    from: number,
    to: number,
  ): Promise<number> {
    const deleted = await this.db.all(
      "DELETE FROM interactions WHERE source_id = ? AND kind = ? AND at >= ? AND at < ? AND tenant_id = ? AND owner_id = ? RETURNING id",
      [sourceId, kind, from, to, scope.tenantId, scope.ownerId],
    );
    return deleted.length;
  }

  /** What a source holds of each kind: how many, the earliest and the latest. */
  async interactionCoverage(
    scope: Scope,
    sourceId: string,
  ): Promise<
    Record<
      Interaction["kind"],
      { count: number; earliest: number | null; latest: number | null }
    >
  > {
    const rows = await this.db.all<{
      kind: Interaction["kind"];
      count: number;
      earliest: number | null;
      latest: number | null;
    }>(
      `SELECT kind, COUNT(DISTINCT external_id) AS count, MIN(at) AS earliest, MAX(at) AS latest FROM interactions
       WHERE source_id = ? AND tenant_id = ? AND owner_id = ? GROUP BY kind`,
      [sourceId, scope.tenantId, scope.ownerId],
    );
    type Span = {
      count: number;
      earliest: number | null;
      latest: number | null;
    };
    const coverage: Record<Interaction["kind"], Span> = {
      email: { count: 0, earliest: null, latest: null },
      meeting: { count: 0, earliest: null, latest: null },
    };
    for (const row of rows) {
      coverage[row.kind] = {
        count: Number(row.count),
        earliest: row.earliest === null ? null : Number(row.earliest),
        latest: row.latest === null ? null : Number(row.latest),
      };
    }
    return coverage;
  }

  // Removing people.

  /** What stands for an address someone was removed with: a one-way fingerprint, never the address. */
  private fingerprint(scope: Scope, kind: string, value: string): string {
    return new Bun.CryptoHasher("sha256")
      .update(`${scope.tenantId}/${scope.ownerId}/${kind}/${value}`)
      .digest("hex");
  }

  /** Whether a record is of someone the user removed. */
  private async isKeptOut(
    tx: SqlDriver,
    scope: Scope,
    keys: RecordKeys,
  ): Promise<boolean> {
    for (const id of keys.identifiers) {
      const [row] = await tx.all(
        "SELECT id FROM kept_out WHERE tenant_id = ? AND owner_id = ? AND fingerprint = ?",
        [
          scope.tenantId,
          scope.ownerId,
          this.fingerprint(scope, id.kind, id.value),
        ],
      );
      if (row) return true;
    }
    return false;
  }

  /** A subject with the addresses of people the user removed taken out. */
  private async withoutRemoved(
    tx: SqlDriver,
    scope: Scope,
    subject: string | null,
  ): Promise<string | null> {
    if (!subject?.includes("@")) return subject;
    let text = subject;
    for (const [found] of subject.matchAll(ADDRESS_IN_TEXT)) {
      const email = normalizeEmail(found);
      if (!email) continue;
      const [row] = await tx.all(
        "SELECT id FROM kept_out WHERE tenant_id = ? AND owner_id = ? AND fingerprint = ?",
        [
          scope.tenantId,
          scope.ownerId,
          this.fingerprint(scope, "email", email),
        ],
      );
      if (row) text = text.replaceAll(found, REMOVED);
    }
    return text;
  }

  /**
   * Take the addresses of removed people, and these full names, out of the subjects of mail and
   * meetings with everyone else. Returns how many subjects changed.
   */
  async redactRemoved(
    scope: Scope,
    names: readonly string[] = [],
    tx: SqlDriver = this.db,
  ): Promise<number> {
    const s = [scope.tenantId, scope.ownerId];
    const like = names.map((n) => `%${n.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const rows = await tx.all<{ id: string; subject: string }>(
      `SELECT id, subject FROM interactions WHERE tenant_id = ? AND owner_id = ? AND (subject LIKE '%@%'${like
        .map(
          () =>
            " OR subject LIKE ? ESCAPE '\\' OR lower(subject) LIKE ? ESCAPE '\\'",
        )
        .join("")})`,
      [...s, ...like.flatMap((n) => [n, n.toLowerCase()])],
    );
    let changed = 0;
    for (const { id, subject } of rows) {
      let text = (await this.withoutRemoved(tx, scope, subject)) ?? "";
      for (const name of names)
        text = text.replace(
          new RegExp(
            `(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`,
            "giu",
          ),
          REMOVED,
        );
      if (text === subject) continue;
      await tx.run(
        "UPDATE interactions SET subject = ? WHERE id = ? AND tenant_id = ? AND owner_id = ?",
        [text, id, ...s],
      );
      changed++;
    }
    return changed;
  }

  /** Rewrite a SQLite file without the space deleted rows leave behind. Nothing to do on Postgres. */
  async compact(): Promise<void> {
    if (this.db.dialect !== "sqlite") return;
    await this.db.exec("VACUUM");
    await this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  /** A person's id with those of everyone merged into them: a backup may hold them apart. */
  async entriesOf(
    scope: Scope,
    personId: string,
    tx: SqlDriver = this.db,
  ): Promise<string[]> {
    const live = await this.resolvePersonId(tx, scope, personId);
    if (!live) return [];
    const rows = await tx.all<{ id: string }>(
      "SELECT id FROM people WHERE (id = ? OR merged_into = ?) AND tenant_id = ? AND owner_id = ?",
      [live, live, scope.tenantId, scope.ownerId],
    );
    return rows.map((r) => r.id);
  }

  /**
   * Remove a person and everything held about them, with everyone merged into them. Subjects of mail
   * with other people lose their address and full name. What the user wrote about someone else stays,
   * even where it names them. This cannot be undone. Their email addresses and LinkedIn profile are kept only as fingerprints, so no later
   * sync or import adds them again; {@link letBack} lifts that. Someone known by a name or a phone
   * number alone cannot be recognised, so an import can add them again.
   */
  async removePerson(
    scope: Scope,
    personId: string,
  ): Promise<{ interactions: number; facts: number; keptOut: number } | null> {
    const s = [scope.tenantId, scope.ownerId];
    return this.db.transaction(async (tx) => {
      const live = await this.resolvePersonId(tx, scope, personId);
      if (!live) return null;
      const group = await this.entriesOf(scope, live, tx);
      const marks = group.map(() => "?").join(", ");
      const strong = await tx.all<{ kind: string; value: string }>(
        `SELECT kind, value FROM identifiers WHERE person_id IN (${marks}) AND kind IN ('email', 'linkedin') AND tenant_id = ? AND owner_id = ?`,
        [...group, ...s],
      );
      for (const id of strong) {
        await tx.run(
          "INSERT INTO kept_out (id, tenant_id, owner_id, fingerprint, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (tenant_id, owner_id, fingerprint) DO NOTHING",
          [
            this.id(),
            ...s,
            this.fingerprint(scope, id.kind, id.value),
            this.now(),
          ],
        );
      }
      // Full names only, and not one that somebody else here has too.
      const named = await tx.all<{ display_name: string }>(
        `SELECT DISTINCT display_name FROM people p WHERE id IN (${marks}) AND display_name LIKE '% %' AND tenant_id = ? AND owner_id = ?
           AND NOT EXISTS (SELECT 1 FROM people o WHERE o.name_key = p.name_key AND o.tenant_id = p.tenant_id AND o.owner_id = p.owner_id AND o.id NOT IN (${marks}))`,
        [...group, ...s, ...group],
      );
      const companies = await tx.all<{ company_id: string }>(
        `SELECT DISTINCT company_id FROM roles WHERE person_id IN (${marks}) AND tenant_id = ? AND owner_id = ?`,
        [...group, ...s],
      );
      const deleted: Record<string, number> = {};
      for (const table of PERSON_TABLES) {
        const rows = await tx.all(
          `DELETE FROM ${table} WHERE (person_id IN (${marks}) OR origin_person_id IN (${marks})) AND tenant_id = ? AND owner_id = ? RETURNING id`,
          [...group, ...group, ...s],
        );
        deleted[table] = rows.length;
      }
      for (const [table, a, b] of [
        ["merges", "kept_person_id", "merged_person_id"],
        ["not_same", "person_a", "person_b"],
        ["person_links", "person_a", "person_b"],
      ]) {
        await tx.run(
          `DELETE FROM ${table} WHERE (${a} IN (${marks}) OR ${b} IN (${marks})) AND tenant_id = ? AND owner_id = ?`,
          [...group, ...group, ...s],
        );
      }
      await this.redactRemoved(
        scope,
        named.map((n) => n.display_name.trim()).filter((n) => n.includes(" ")),
        tx,
      );
      // The history of what was done to them, which can quote an address a merge matched on.
      for (const id of group) {
        await tx.run(
          "DELETE FROM events WHERE (subject_id = ? OR data LIKE ?) AND tenant_id = ? AND owner_id = ?",
          [id, `%${id}%`, ...s],
        );
      }
      // A company only they were at says where they worked.
      for (const { company_id } of companies) {
        await tx.run(
          "DELETE FROM companies WHERE id = ? AND tenant_id = ? AND owner_id = ? AND NOT EXISTS (SELECT 1 FROM roles WHERE roles.company_id = companies.id)",
          [company_id, ...s],
        );
      }
      await tx.run(
        `DELETE FROM people WHERE id IN (${marks}) AND id <> ? AND tenant_id = ? AND owner_id = ?`,
        [...group, live, ...s],
      );
      await tx.run(
        "DELETE FROM people WHERE id = ? AND tenant_id = ? AND owner_id = ?",
        [live, ...s],
      );
      await this.event(tx, scope, "person_removed", null, {
        keptOut: strong.length,
      });
      return {
        interactions: deleted.interactions ?? 0,
        facts: deleted.facts ?? 0,
        keptOut: strong.length,
      };
    });
  }

  /** Let someone removed be added again, by their email address or LinkedIn profile. */
  async letBack(scope: Scope, address: string): Promise<boolean> {
    const email = normalizeEmail(address);
    const linkedin = email ? null : normalizeLinkedInUrl(address);
    const [kind, value] = email ? ["email", email] : ["linkedin", linkedin];
    if (!kind || !value) return false;
    const lifted = await this.db.all(
      "DELETE FROM kept_out WHERE tenant_id = ? AND owner_id = ? AND fingerprint = ? RETURNING id",
      [scope.tenantId, scope.ownerId, this.fingerprint(scope, kind, value)],
    );
    return lifted.length > 0;
  }

  /**
   * People here only because of requests about their own data: every message with them is one
   * (`isRequestMail`), and nothing else is known about them. Networks made before Ambit left such
   * mail out hold some. Nothing is removed: the user looks, then uses {@link removePerson}.
   */
  async onlyFromRequests(
    scope: Scope,
  ): Promise<{ person: PersonSummary; subjects: string[] }[]> {
    const s = [scope.tenantId, scope.ownerId];
    const rows = await this.db.all<{
      person_id: string;
      kind: string;
      subject: string | null;
    }>(
      `SELECT i.person_id, i.kind, i.subject FROM interactions i JOIN people p ON p.id = i.person_id
       WHERE i.tenant_id = ? AND i.owner_id = ? AND p.closeness IS NULL AND p.pinned_score IS NULL
         AND NOT EXISTS (SELECT 1 FROM roles r WHERE r.person_id = p.id)
         AND NOT EXISTS (SELECT 1 FROM facts f WHERE f.person_id = p.id AND f.status <> 'removed')
         AND NOT EXISTS (SELECT 1 FROM person_tags t WHERE t.person_id = p.id)
         AND NOT EXISTS (SELECT 1 FROM person_links l WHERE (l.person_a = p.id OR l.person_b = p.id) AND l.removed_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM appearances a JOIN sources o ON o.id = a.source_id WHERE a.person_id = p.id AND o.kind = 'file')
       ORDER BY i.at DESC, i.id`,
      s,
    );
    const subjects = new Map<string, Set<string> | null>();
    for (const r of rows) {
      const held = subjects.get(r.person_id);
      if (held === null) continue;
      if (r.kind !== "email" || !isRequestMail(r.subject))
        subjects.set(r.person_id, null);
      else subjects.set(r.person_id, (held ?? new Set()).add(r.subject ?? ""));
    }
    const ids = [...subjects].flatMap(([id, held]) => (held ? [id] : []));
    const people: PersonSummary[] = [];
    for (let i = 0; i < ids.length; i += 500)
      people.push(...(await this.summaries(scope, ids.slice(i, i + 500))));
    return people.map((person) => ({
      person,
      subjects: [...(subjects.get(person.id) ?? [])],
    }));
  }

  // Relationships: scores, closeness, going cold.

  private async interactionRows(
    scope: Scope,
    personId: string | null,
  ): Promise<(Interaction & { personId: string; subject: string | null })[]> {
    const rows = await this.db.all<Row>(
      `SELECT person_id, kind, direction, at, subject FROM interactions
       WHERE tenant_id = ? AND owner_id = ?${personId ? " AND person_id = ?" : ""} ORDER BY at, id`,
      personId
        ? [scope.tenantId, scope.ownerId, personId]
        : [scope.tenantId, scope.ownerId],
    );
    return rows.map((r) => ({
      personId: String(r.person_id),
      kind: r.kind as Interaction["kind"],
      direction: r.direction as Interaction["direction"],
      at: Number(r.at),
      subject: (r.subject as string | null) ?? null,
    }));
  }

  /**
   * When the mail and meetings Ambit holds begin, or null when it holds none. A score explained over
   * "the past year" would mislead when the history starts two weeks ago.
   */
  private async historyStart(
    scope: Scope,
    now: number,
  ): Promise<number | null> {
    const [row] = await this.db.all<{ earliest: number | null }>(
      "SELECT MIN(at) AS earliest FROM interactions WHERE tenant_id = ? AND owner_id = ? AND at <= ?",
      [scope.tenantId, scope.ownerId, now],
    );
    return row?.earliest === null || row?.earliest === undefined
      ? null
      : Number(row.earliest);
  }

  private relationshipFrom(
    interactions: readonly (Interaction & { subject: string | null })[],
    person: { closeness: Closeness | null; pinned_score: number | null },
    now: number,
    historyStart: number | null = null,
  ): Relationship {
    const computed = scoreRelationship(interactions, now);
    const cooling = coolingOff(interactions, now);
    const next = interactions.find((i) => i.at > now && i.kind === "meeting");
    const pinned =
      person.pinned_score !== null && person.pinned_score !== undefined;
    const windowStart = now - computed.window.days * 86_400_000;
    const explanation = explainScore(
      computed,
      historyStart !== null && historyStart > windowStart ? historyStart : null,
    );
    return {
      score: pinned ? Number(person.pinned_score) : computed.score,
      pinned,
      computed,
      explanation: pinned
        ? `Pinned at ${person.pinned_score}. ${explanation}`
        : explanation,
      closeness: person.closeness ?? null,
      cooling,
      coolingExplanation: cooling ? explainCooling(cooling) : null,
      nextMeeting: next ? { at: next.at, subject: next.subject } : null,
    };
  }

  /** How strong a relationship is, and why. Null for an unknown person. */
  async relationship(
    scope: Scope,
    personId: string,
    now: number = this.now(),
  ): Promise<Relationship | null> {
    const id = await this.resolvePersonId(this.db, scope, personId);
    if (!id) return null;
    const [person] = await this.db.all<{
      closeness: Closeness | null;
      pinned_score: number | null;
    }>(
      "SELECT closeness, pinned_score FROM people WHERE id = ? AND tenant_id = ? AND owner_id = ?",
      [id, scope.tenantId, scope.ownerId],
    );
    if (!person) return null;
    return this.relationshipFrom(
      await this.interactionRows(scope, id),
      person,
      now,
      await this.historyStart(scope, now),
    );
  }

  private async everyRelationship(scope: Scope, now: number) {
    const people = await this.db.all<{
      id: string;
      closeness: Closeness | null;
      pinned_score: number | null;
    }>(
      "SELECT id, closeness, pinned_score FROM people WHERE tenant_id = ? AND owner_id = ? AND merged_into IS NULL",
      [scope.tenantId, scope.ownerId],
    );
    const byPerson = new Map<
      string,
      (Interaction & { subject: string | null })[]
    >();
    for (const row of await this.interactionRows(scope, null)) {
      const list = byPerson.get(row.personId) ?? [];
      list.push(row);
      byPerson.set(row.personId, list);
    }
    const start = await this.historyStart(scope, now);
    return people.map((p) => {
      const interactions = byPerson.get(p.id) ?? [];
      return {
        id: p.id,
        interactions,
        relationship: this.relationshipFrom(interactions, p, now, start),
      };
    });
  }

  /**
   * The strongest relationships first. People with no score at all are left out, and colleagues too
   * when `outsideMyCompany` is set.
   */
  async strongest(
    scope: Scope,
    limit = 20,
    now: number = this.now(),
    options: { outsideMyCompany?: boolean } = {},
  ): Promise<(PersonSummary & { score: number; explanation: string })[]> {
    const colleagues = options.outsideMyCompany
      ? await this.colleagues(scope)
      : new Set<string>();
    const ranked = (await this.everyRelationship(scope, now))
      .filter((r) => r.relationship.score > 0 && !colleagues.has(r.id))
      .sort(
        (a, b) =>
          b.relationship.score - a.relationship.score ||
          a.id.localeCompare(b.id),
      )
      .slice(0, limit);
    const summaries = await this.summaries(
      scope,
      ranked.map((r) => r.id),
    );
    return ranked.flatMap((r) => {
      const summary = summaries.find((x) => x.id === r.id);
      return summary
        ? [
            {
              ...summary,
              score: r.relationship.score,
              explanation: r.relationship.explanation,
            },
          ]
        : [];
    });
  }

  /**
   * People worth getting back in touch with: regular contact that has gone quiet. Ranked by how strong
   * the relationship was when you were last in touch. People marked distant or not to suggest are
   * never suggested.
   */
  async reconnectSuggestions(
    scope: Scope,
    limit = 10,
    now: number = this.now(),
    options: { outsideMyCompany?: boolean } = {},
  ): Promise<(PersonSummary & { strengthThen: number; why: string })[]> {
    const colleagues = options.outsideMyCompany
      ? await this.colleagues(scope)
      : new Set<string>();
    const ranked = (await this.everyRelationship(scope, now))
      .filter((r) => r.relationship.cooling !== null && !colleagues.has(r.id))
      .filter(
        (r) =>
          r.relationship.closeness !== "distant" &&
          r.relationship.closeness !== "do_not_suggest",
      )
      .map((r) => ({
        id: r.id,
        why: r.relationship.coolingExplanation ?? "",
        strengthThen: scoreRelationship(
          r.interactions,
          r.relationship.cooling?.lastContact ?? now,
        ).score,
      }))
      .sort(
        (a, b) => b.strengthThen - a.strengthThen || a.id.localeCompare(b.id),
      )
      .slice(0, limit);
    const summaries = await this.summaries(
      scope,
      ranked.map((r) => r.id),
    );
    return ranked.flatMap((r) => {
      const summary = summaries.find((x) => x.id === r.id);
      return summary
        ? [{ ...summary, strengthThen: r.strengthThen, why: r.why }]
        : [];
    });
  }

  /** Mark someone close, distant, or not to be suggested; null clears it. */
  async setCloseness(
    scope: Scope,
    personId: string,
    closeness: Closeness | null,
  ): Promise<void> {
    await this.updatePerson(scope, personId, "closeness", closeness, {
      closeness,
    });
  }

  /** Pin a score from 0 to 100 that the formula will not override; null unpins. */
  async pinScore(
    scope: Scope,
    personId: string,
    score: number | null,
  ): Promise<void> {
    if (
      score !== null &&
      (!Number.isInteger(score) || score < 0 || score > 100)
    ) {
      throw new Error("A pinned score is a whole number from 0 to 100");
    }
    await this.updatePerson(scope, personId, "pinned_score", score, {
      pinnedScore: score,
    });
  }

  private async updatePerson(
    scope: Scope,
    personId: string,
    column: "closeness" | "pinned_score",
    value: unknown,
    eventData: unknown,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const id = await this.resolvePersonId(tx, scope, personId);
      if (!id) throw new Error(`No person ${personId}`);
      await tx.run(
        `UPDATE people SET ${column} = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND owner_id = ?`,
        [value, this.now(), id, scope.tenantId, scope.ownerId],
      );
      await this.event(tx, scope, `person_${column}`, id, eventData);
    });
  }

  // Tags.

  /** Tag a person. Tags are case-insensitive: "Investor" and "investor" are one tag. */
  async tag(
    scope: Scope,
    personId: string,
    name: string,
  ): Promise<{ tag: string; added: boolean }> {
    const tagName = name.trim().replace(/\s+/g, " ");
    const key = tagName.toLowerCase();
    if (key === "") throw new Error("A tag needs a name");
    const s = [scope.tenantId, scope.ownerId];
    return this.db.transaction(async (tx) => {
      const id = await this.resolvePersonId(tx, scope, personId);
      if (!id) throw new Error(`No person ${personId}`);
      await tx.run(
        "INSERT INTO tags (id, tenant_id, owner_id, name, key, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, owner_id, key) DO NOTHING",
        [this.id(), ...s, tagName, key, this.now()],
      );
      const [tag] = await tx.all<{ id: string; name: string }>(
        "SELECT id, name FROM tags WHERE tenant_id = ? AND owner_id = ? AND key = ?",
        [...s, key],
      );
      if (!tag) throw new Error("unreachable: tag just inserted");
      const [already] = await tx.all(
        "SELECT 1 AS one FROM person_tags WHERE person_id = ? AND tag_id = ? AND tenant_id = ? AND owner_id = ?",
        [id, tag.id, ...s],
      );
      if (already) return { tag: tag.name, added: false };
      await tx.run(
        "INSERT INTO person_tags (id, tenant_id, owner_id, person_id, origin_person_id, tag_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [this.id(), ...s, id, id, tag.id, this.now()],
      );
      await this.event(tx, scope, "tagged", id, { tag: tag.name });
      return { tag: tag.name, added: true };
    });
  }

  async untag(scope: Scope, personId: string, name: string): Promise<boolean> {
    const s = [scope.tenantId, scope.ownerId];
    return this.db.transaction(async (tx) => {
      const id = await this.resolvePersonId(tx, scope, personId);
      if (!id) throw new Error(`No person ${personId}`);
      const removed = await tx.all(
        `DELETE FROM person_tags WHERE person_id = ? AND tenant_id = ? AND owner_id = ?
           AND tag_id IN (SELECT id FROM tags WHERE key = ? AND tenant_id = ? AND owner_id = ?) RETURNING id`,
        [id, ...s, name.trim().replace(/\s+/g, " ").toLowerCase(), ...s],
      );
      if (removed.length > 0)
        await this.event(tx, scope, "untagged", id, { tag: name });
      return removed.length > 0;
    });
  }

  /** Every tag in use, with how many people carry it. */
  async tags(scope: Scope): Promise<{ name: string; people: number }[]> {
    const rows = await this.db.all<{ name: string; count: number }>(
      `SELECT t.name, COUNT(DISTINCT pt.person_id) AS count FROM tags t JOIN person_tags pt ON pt.tag_id = t.id
       WHERE t.tenant_id = ? AND t.owner_id = ? GROUP BY t.id, t.name ORDER BY t.name`,
      [scope.tenantId, scope.ownerId],
    );
    return rows.map((r) => ({ name: r.name, people: Number(r.count) }));
  }

  async peopleTagged(scope: Scope, name: string): Promise<PersonSummary[]> {
    const rows = await this.db.all<{ id: string }>(
      `SELECT DISTINCT p.id, p.display_name FROM people p
       JOIN person_tags pt ON pt.person_id = p.id JOIN tags t ON t.id = pt.tag_id
       WHERE p.tenant_id = ? AND p.owner_id = ? AND p.merged_into IS NULL AND t.key = ?
       ORDER BY p.display_name, p.id`,
      [
        scope.tenantId,
        scope.ownerId,
        name.trim().replace(/\s+/g, " ").toLowerCase(),
      ],
    );
    return this.summaries(
      scope,
      rows.map((r) => r.id),
    );
  }

  // Meetings coming up, and what is known about the people in them.

  /** Meetings from now through the next `days`, soonest first, each with everyone else who is coming. */
  async upcomingMeetings(
    scope: Scope,
    options: { days?: number; limit?: number; now?: number } = {},
  ): Promise<UpcomingMeeting[]> {
    const now = options.now ?? this.now();
    const until = now + (options.days ?? 7) * 86_400_000;
    const rows = await this.db.all<{
      source_id: string;
      external_id: string;
      at: number;
      subject: string | null;
      person_id: string;
    }>(
      `SELECT DISTINCT source_id, external_id, at, subject, person_id FROM interactions
       WHERE tenant_id = ? AND owner_id = ? AND kind = 'meeting' AND at > ? AND at <= ?
       ORDER BY at, external_id, person_id`,
      [scope.tenantId, scope.ownerId, now, until],
    );
    const meetings = new Map<
      string,
      Omit<UpcomingMeeting, "people"> & { ids: string[] }
    >();
    for (const row of rows) {
      const key = `${row.source_id}\u0000${row.external_id}`;
      const meeting = meetings.get(key) ?? {
        id: row.external_id,
        sourceId: row.source_id,
        at: Number(row.at),
        subject: row.subject,
        ids: [],
      };
      if (!meeting.ids.includes(row.person_id)) meeting.ids.push(row.person_id);
      meetings.set(key, meeting);
    }
    const chosen = [...meetings.values()].slice(0, options.limit ?? 50);
    const summaries = await this.summaries(scope, [
      ...new Set(chosen.flatMap((m) => m.ids)),
    ]);
    return chosen.map(({ ids, ...meeting }) => ({
      ...meeting,
      people: summaries
        .filter((p) => ids.includes(p.id))
        .sort(
          (a, b) =>
            (a.name ?? "").localeCompare(b.name ?? "") ||
            a.id.localeCompare(b.id),
        ),
    }));
  }

  /**
   * The latest conversations and meetings with someone, newest first. Replies in one conversation,
   * and dates of one repeating meeting, count once, as the latest of them.
   */
  async recentContact(
    scope: Scope,
    personId: string,
    options: { now?: number; limit?: number } = {},
  ): Promise<RecentContact[]> {
    const limit = options.limit ?? 5;
    const rows = await this.db.all<{
      at: number;
      kind: "email" | "meeting";
      direction: string;
      subject: string | null;
      external_id: string;
      account: string;
    }>(
      `SELECT i.at, i.kind, i.direction, i.subject, i.external_id, o.label AS account
       FROM interactions i JOIN sources o ON o.id = i.source_id
       WHERE i.person_id = ? AND i.tenant_id = ? AND i.owner_id = ? AND i.at <= ?
       ORDER BY i.at DESC, i.id DESC LIMIT 200`,
      [personId, scope.tenantId, scope.ownerId, options.now ?? this.now()],
    );
    const seen = new Set<string>();
    const recent: RecentContact[] = [];
    for (const r of rows) {
      if (recent.length >= limit) break;
      if (r.subject) {
        const key = `${r.kind} ${conversation(r.subject)}`;
        if (seen.has(key)) continue;
        seen.add(key);
      }
      recent.push({
        at: Number(r.at),
        kind: r.kind,
        direction: r.direction,
        subject: r.subject,
        ...(r.kind === "email"
          ? { mail: { id: r.external_id, account: r.account } }
          : {}),
      });
    }
    return recent;
  }

  /**
   * What to know before a meeting: each person coming, with their page, how strong the relationship
   * is and why, and what you last wrote or met about. The next meeting when no id is given.
   */
  async meetingBrief(
    scope: Scope,
    meetingId?: string,
    options: { now?: number; days?: number } = {},
  ): Promise<MeetingBrief | null> {
    const now = options.now ?? this.now();
    const meetings = await this.upcomingMeetings(scope, {
      now,
      days: options.days ?? 30,
      limit: 500,
    });
    const meeting = meetingId
      ? meetings.find((m) => m.id === meetingId)
      : meetings[0];
    if (!meeting) return null;
    const coming = new Set(meeting.people.map((p) => p.id));
    const attendees: BriefAttendee[] = [];
    for (const summary of meeting.people) {
      const person = await this.getPerson(scope, summary.id);
      if (!person) continue;
      const recent = await this.recentContact(scope, person.id, { now });
      attendees.push({
        person,
        lastContact: recent[0]?.at ?? null,
        recent,
        mutual: (await this.mutualContacts(scope, person.id, 20, now))
          .filter((m) => !coming.has(m.person.id))
          .slice(0, 5),
      });
    }
    const { people: _people, ...rest } = meeting;
    return { ...rest, attendees };
  }

  // Who knows whom, and finding people by what is known about them.

  /** The two people of a link, as they are now: whoever they were merged into. */
  private async links(scope: Scope, personId: string): Promise<PersonLink[]> {
    const rows = await this.db.all<Row>(
      `SELECT l.id, l.how, l.source_kind, l.source_ref,
              COALESCE(a.merged_into, a.id) AS a, COALESCE(b.merged_into, b.id) AS b
       FROM person_links l JOIN people a ON a.id = l.person_a JOIN people b ON b.id = l.person_b
       WHERE l.tenant_id = ? AND l.owner_id = ? AND l.removed_at IS NULL
         AND (COALESCE(a.merged_into, a.id) = ? OR COALESCE(b.merged_into, b.id) = ?)
       ORDER BY l.created_at, l.id`,
      [scope.tenantId, scope.ownerId, personId, personId],
    );
    // A link whose two people turned out to be one says nothing.
    const real = rows.filter((r) => r.a !== r.b);
    const other = (r: Row) => String(r.a === personId ? r.b : r.a);
    const people = await this.summaries(scope, [...new Set(real.map(other))]);
    return real.flatMap((r) => {
      const person = people.find((p) => p.id === other(r));
      return person
        ? [
            {
              linkId: String(r.id),
              person,
              how: String(r.how),
              source: {
                kind: r.source_kind as FactSourceKind,
                ref: (r.source_ref as string | null) ?? null,
              },
            },
          ]
        : [];
    });
  }

  /**
   * Record that two people know each other. A link the user removed is not added again unless it is
   * added by hand.
   */
  async linkPeople(
    scope: Scope,
    a: string,
    b: string,
    link: {
      how: string;
      sourceKind: FactSourceKind;
      sourceRef?: string | null;
    },
  ): Promise<{
    status: "added" | "exists" | "removed_before";
    linkId: string;
  }> {
    const how = link.how.replace(/\s+/g, " ").trim();
    if (how === "") throw new Error("Say how they know each other");
    return this.db.transaction(async (tx) => {
      const one = await this.resolvePersonId(tx, scope, a);
      const two = await this.resolvePersonId(tx, scope, b);
      if (!one) throw new Error(`No person ${a}`);
      if (!two) throw new Error(`No person ${b}`);
      if (one === two) throw new Error("Give two different people");
      const [first, second] = one < two ? [one, two] : [two, one];
      const s = [scope.tenantId, scope.ownerId];
      const [existing] = await tx.all<{
        id: string;
        removed_at: number | null;
      }>(
        `SELECT l.id, l.removed_at FROM person_links l
         JOIN people a ON a.id = l.person_a JOIN people b ON b.id = l.person_b
         WHERE l.tenant_id = ? AND l.owner_id = ?
           AND ((COALESCE(a.merged_into, a.id) = ? AND COALESCE(b.merged_into, b.id) = ?)
             OR (COALESCE(a.merged_into, a.id) = ? AND COALESCE(b.merged_into, b.id) = ?))
         ORDER BY CASE WHEN l.removed_at IS NULL THEN 0 ELSE 1 END, l.created_at, l.id LIMIT 1`,
        [...s, first, second, second, first],
      );
      if (existing && existing.removed_at === null)
        return { status: "exists", linkId: existing.id };
      if (existing) {
        if (link.sourceKind !== "manual")
          return { status: "removed_before", linkId: existing.id };
        await tx.run(
          "UPDATE person_links SET removed_at = NULL, how = ?, source_kind = 'manual', source_ref = NULL WHERE id = ?",
          [how, existing.id],
        );
        await this.event(tx, scope, "linked", first, { other: second });
        return { status: "added", linkId: existing.id };
      }
      const id = this.id();
      await tx.run(
        `INSERT INTO person_links (id, tenant_id, owner_id, person_a, person_b, how, source_kind, source_ref, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          ...s,
          first,
          second,
          how,
          link.sourceKind,
          link.sourceRef ?? null,
          this.now(),
        ],
      );
      await this.event(tx, scope, "linked", first, { other: second });
      return { status: "added", linkId: id };
    });
  }

  /** Take back that two people know each other. Conversations and research will not add it again. */
  async unlinkPeople(scope: Scope, linkId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.all<{ person_a: string }>(
        "SELECT person_a FROM person_links WHERE id = ? AND tenant_id = ? AND owner_id = ?",
        [linkId, scope.tenantId, scope.ownerId],
      );
      if (!row) return false;
      await tx.run(
        "UPDATE person_links SET removed_at = ? WHERE id = ? AND removed_at IS NULL",
        [this.now(), linkId],
      );
      await this.event(tx, scope, "unlinked", row.person_a, { linkId });
      return true;
    });
  }

  /** Everyone's score, last contact and whether they have gone quiet, by id. */
  private async standing(scope: Scope, now: number) {
    return new Map(
      (await this.everyRelationship(scope, now)).map((r) => [
        r.id,
        {
          score: r.relationship.score,
          lastContact:
            r.interactions.filter((i) => i.at <= now).at(-1)?.at ?? null,
          goneQuiet: r.relationship.coolingExplanation,
        },
      ]),
    );
  }

  /** Who a person was on mail and in meetings with, that the user was on too. */
  private async sharedWith(
    scope: Scope,
    personId: string,
    now: number,
  ): Promise<Map<string, SharedContact>> {
    const rows = await this.db.all<{
      source_id: string;
      external_id: string;
      kind: "email" | "meeting";
      at: number;
      person_id: string;
    }>(
      `SELECT DISTINCT o.source_id, o.external_id, o.kind, o.at, o.person_id
       FROM interactions i JOIN interactions o
         ON o.tenant_id = i.tenant_id AND o.owner_id = i.owner_id
        AND o.source_id = i.source_id AND o.external_id = i.external_id
       WHERE i.person_id = ? AND i.tenant_id = ? AND i.owner_id = ? AND i.at <= ?`,
      [personId, scope.tenantId, scope.ownerId, now],
    );
    const events = new Map<string, SharedEvent & { people: string[] }>();
    for (const row of rows) {
      const key = `${row.source_id}\u0000${row.external_id}`;
      const event = events.get(key) ?? {
        kind: row.kind,
        at: Number(row.at),
        people: [],
      };
      event.people.push(row.person_id);
      events.set(key, event);
    }
    return sharedContacts([...events.values()], personId);
  }

  private async mutualOf(
    scope: Scope,
    personId: string,
    standing: Map<string, { score: number }>,
    now: number,
  ): Promise<(MutualContact & { weight: number })[]> {
    const shared = await this.sharedWith(scope, personId, now);
    const links = new Map(
      (await this.links(scope, personId)).map((l) => [l.person.id, l]),
    );
    const people = await this.summaries(scope, [
      ...new Set([...links.keys(), ...shared.keys()]),
    ]);
    return people.map((person) => {
      const link = links.get(person.id) ?? null;
      const s = shared.get(person.id) ?? null;
      const page = link?.source.kind === "research" ? link.source.ref : null;
      return {
        person,
        score: standing.get(person.id)?.score ?? 0,
        link,
        shared: s && { meetings: s.meetings, emails: s.emails, last: s.last },
        why: [
          ...(link ? [`${link.how}${page ? ` (${page})` : ""}`] : []),
          ...(s ? [explainShared(s)] : []),
        ].join("; "),
        // Being told they know each other outweighs being on the same mail.
        weight: (link ? 10 : 0) + (s ? s.weight : 0),
      };
    });
  }

  /**
   * People in the network who know someone: said by the user, shown on a page, or seen on the same
   * small meetings and mail. The user's closest first.
   */
  async mutualContacts(
    scope: Scope,
    personId: string,
    limit = 20,
    now: number = this.now(),
  ): Promise<MutualContact[]> {
    const id = await this.resolvePersonId(this.db, scope, personId);
    if (!id) return [];
    const found = await this.mutualOf(
      scope,
      id,
      await this.standing(scope, now),
      now,
    );
    return found
      .sort(
        (x, y) =>
          Number(y.link !== null) - Number(x.link !== null) ||
          y.score - x.score ||
          y.weight - x.weight ||
          x.person.id.localeCompare(y.person.id),
      )
      .slice(0, limit)
      .map(({ weight: _weight, ...m }) => m);
  }

  /**
   * How to reach a person or a company: who the user knows there already, and who could introduce
   * them. An introducer is worth how close the user is to them times how well they seem to know the
   * other person.
   */
  async introductions(
    scope: Scope,
    target: { personId: string } | { company: string },
    limit = 10,
    now: number = this.now(),
  ): Promise<{
    direct: (PersonSummary & {
      score: number;
      lastContact: number | null;
      why: string | null;
    })[];
    through: Introduction[];
  }> {
    const standing = await this.standing(scope, now);
    const targets = new Map<string, string | null>();
    if ("personId" in target) {
      const id = await this.resolvePersonId(this.db, scope, target.personId);
      if (id) targets.set(id, null);
    } else {
      for (const p of await this.peopleAt(scope, target.company, 200))
        targets.set(p.id, null);
      const tied = await this.db.all<{ person_id: string; value: string }>(
        `SELECT person_id, value FROM facts WHERE tenant_id = ? AND owner_id = ? AND status <> 'removed'
           AND kind IN ('affiliation', 'role_change') ORDER BY created_at, id`,
        [scope.tenantId, scope.ownerId],
      );
      for (const fact of tied)
        if (
          !targets.has(fact.person_id) &&
          namesPlace(fact.value, toCompanyKey(target.company))
        )
          targets.set(fact.person_id, fact.value);
    }
    const byScore = (x: string, y: string) =>
      (standing.get(y)?.score ?? 0) - (standing.get(x)?.score ?? 0) ||
      x.localeCompare(y);
    const ids = [...targets.keys()].sort(byScore);
    const people = await this.summaries(scope, ids);
    const best = new Map<string, Introduction & { value: number }>();
    for (const to of people.slice(0, 50))
      for (const { weight, ...m } of await this.mutualOf(
        scope,
        to.id,
        standing,
        now,
      )) {
        // Someone there needs no introduction from someone else there.
        if (targets.has(m.person.id) || m.score === 0) continue;
        const value = m.score * Math.min(weight, 10);
        if (value > (best.get(m.person.id)?.value ?? 0))
          best.set(m.person.id, { ...m, to, value });
      }
    return {
      direct: people.map((p) => ({
        ...p,
        score: standing.get(p.id)?.score ?? 0,
        lastContact: standing.get(p.id)?.lastContact ?? null,
        why: targets.get(p.id) ?? null,
      })),
      through: [...best.values()]
        .sort(
          (x, y) => y.value - x.value || x.person.id.localeCompare(y.person.id),
        )
        .slice(0, limit)
        .map(({ value: _value, ...m }) => m),
    };
  }

  /**
   * People whose latest known location names one of these places, closest first, and the strongest
   * relationships with no location on record: address books and mail rarely say where people live.
   */
  async peopleIn(
    scope: Scope,
    places: readonly string[],
    options: { limit?: number; now?: number } = {},
  ): Promise<{
    people: (PersonSummary & {
      location: string;
      confirmed: boolean;
      score: number;
      lastContact: number | null;
      goneQuiet: string | null;
    })[];
    located: number;
    notLocated: (PersonSummary & { score: number })[];
  }> {
    const limit = options.limit ?? 50;
    const rows = await this.db.all<{
      person_id: string;
      value: string;
      status: FactStatus;
    }>(
      `SELECT person_id, value, status FROM facts WHERE tenant_id = ? AND owner_id = ?
         AND kind = 'location' AND status <> 'removed' ORDER BY COALESCE(as_of, ''), created_at, id`,
      [scope.tenantId, scope.ownerId],
    );
    // A dated location beats an undated one, and a later one an earlier one: people move.
    const latest = new Map(rows.map((r) => [r.person_id, r]));
    const standing = await this.standing(scope, options.now ?? this.now());
    const score = (id: string) => standing.get(id)?.score ?? 0;
    const byScore = (x: string, y: string) =>
      score(y) - score(x) || x.localeCompare(y);
    const here = [...latest.values()]
      .filter((r) => places.some((place) => namesPlace(r.value, place)))
      .map((r) => r.person_id)
      .sort(byScore)
      .slice(0, limit);
    const unknown = [...standing.keys()]
      .filter((id) => !latest.has(id) && score(id) > 0)
      .sort(byScore)
      .slice(0, 25);
    const summaries = new Map(
      (await this.summaries(scope, [...here, ...unknown])).map((p) => [
        p.id,
        p,
      ]),
    );
    return {
      people: here.flatMap((id) => {
        const person = summaries.get(id);
        const at = latest.get(id);
        const known = standing.get(id);
        return person && at
          ? [
              {
                ...person,
                location: at.value,
                confirmed: at.status === "confirmed",
                score: score(id),
                lastContact: known?.lastContact ?? null,
                goneQuiet: known?.goneQuiet ?? null,
              },
            ]
          : [];
      }),
      located: latest.size,
      notLocated: unknown.flatMap((id) => {
        const person = summaries.get(id);
        return person ? [{ ...person, score: score(id) }] : [];
      }),
    };
  }

  /**
   * Search what is known about people, not only who they are: facts, notes and research, job titles,
   * tags, and the subjects of mail and meetings with them. People who match more of the phrases come
   * first, then the user's closest.
   */
  async searchKnowledge(
    scope: Scope,
    phrases: readonly string[],
    limit = 20,
    now: number = this.now(),
  ): Promise<Found[]> {
    const s = [scope.tenantId, scope.ownerId];
    const found = new Map<
      string,
      { phrases: Set<string>; rank: number; matches: Found["matches"] }
    >();
    const look = (
      personId: string,
      text: string,
      match: Found["matches"][number],
      rank: number,
    ) => {
      const hits = phrases.filter((p) => mentions(text, p));
      if (hits.length === 0) return;
      const entry = found.get(personId) ?? {
        phrases: new Set<string>(),
        rank: 0,
        matches: [],
      };
      for (const hit of hits) entry.phrases.add(hit);
      entry.rank = Math.max(entry.rank, rank);
      if (
        entry.matches.length < 5 &&
        !entry.matches.some(
          (m) =>
            m.what === match.what &&
            (match.mail
              ? conversation(m.text) === conversation(text)
              : m.text === text),
        )
      )
        entry.matches.push(match);
      found.set(personId, entry);
    };
    for (const f of await this.db.all<Row>(
      `SELECT person_id, kind, value, source_kind, source_ref, as_of FROM facts
       WHERE tenant_id = ? AND owner_id = ? AND status <> 'removed' ORDER BY created_at DESC, id DESC`,
      s,
    ))
      look(
        String(f.person_id),
        String(f.value),
        {
          what: String(f.kind).replace("_", " "),
          text: String(f.value),
          source:
            f.source_kind === "research"
              ? ((f.source_ref as string | null) ?? null)
              : null,
          asOf: (f.as_of as string | null) ?? null,
        },
        3,
      );
    for (const r of await this.db.all<{
      person_id: string;
      title: string;
      name: string;
    }>(
      `SELECT r.person_id, r.title, c.name FROM roles r JOIN companies c ON c.id = r.company_id
       WHERE r.tenant_id = ? AND r.owner_id = ? ORDER BY r.created_at, r.id`,
      s,
    )) {
      const text = r.title ? `${r.title} at ${r.name}` : r.name;
      look(
        r.person_id,
        text,
        { what: "role", text, source: null, asOf: null },
        2,
      );
    }
    for (const t of await this.db.all<{ person_id: string; name: string }>(
      `SELECT pt.person_id, t.name FROM person_tags pt JOIN tags t ON t.id = pt.tag_id
       WHERE pt.tenant_id = ? AND pt.owner_id = ? ORDER BY t.name`,
      s,
    ))
      look(
        t.person_id,
        t.name,
        { what: "tag", text: t.name, source: null, asOf: null },
        3,
      );
    for (const i of await this.db.all<{
      person_id: string;
      kind: string;
      subject: string;
      at: number;
      external_id: string;
      account: string;
    }>(
      `SELECT i.person_id, i.kind, i.subject, i.at, i.external_id, o.label AS account
       FROM interactions i JOIN sources o ON o.id = i.source_id
       WHERE i.tenant_id = ? AND i.owner_id = ? AND i.subject IS NOT NULL AND i.at <= ? ORDER BY i.at DESC, i.id DESC`,
      [...s, now],
    ))
      look(
        i.person_id,
        i.subject,
        {
          what: `${i.kind} subject`,
          text: i.subject,
          source: null,
          asOf: new Date(Number(i.at)).toISOString().slice(0, 10),
          ...(i.kind === "email"
            ? { mail: { id: i.external_id, account: i.account } }
            : {}),
        },
        1,
      );
    const standing = await this.standing(scope, now);
    const score = (id: string) => standing.get(id)?.score ?? 0;
    const ranked = [...found]
      .sort(
        ([a, x], [b, y]) =>
          y.phrases.size - x.phrases.size ||
          y.rank - x.rank ||
          score(b) - score(a) ||
          a.localeCompare(b),
      )
      .slice(0, limit);
    const people = await this.summaries(
      scope,
      ranked.map(([id]) => id),
    );
    return ranked.flatMap(([id, entry]) => {
      const person = people.find((p) => p.id === id);
      return person
        ? [{ person, score: score(id), matches: entry.matches }]
        : [];
    });
  }

  /**
   * Which people on a list, such as an event's guests, the user already knows, and how they stand
   * with each. An email settles it; a name alone may be someone else, so a different company on
   * record or a nickname is marked to check.
   */
  async matchGuests(
    scope: Scope,
    guests: readonly GuestMatch["given"][],
    now: number = this.now(),
  ): Promise<GuestMatch[]> {
    const s = [scope.tenantId, scope.ownerId];
    const standing = await this.standing(scope, now);
    const index = this.index(scope);
    const everyone = await this.db.all<{ id: string; name_key: string }>(
      "SELECT id, name_key FROM people WHERE tenant_id = ? AND owner_id = ? AND merged_into IS NULL AND name_key LIKE '% %' ORDER BY created_at, id",
      s,
    );
    const results: GuestMatch[] = [];
    for (const given of guests) {
      const answer = async (
        status: GuestMatch["status"],
        ids: string[],
        why: string | null,
      ) => {
        results.push({
          given,
          status,
          why,
          people: (await this.summaries(scope, ids)).map((p) => ({
            ...p,
            score: standing.get(p.id)?.score ?? 0,
            lastContact: standing.get(p.id)?.lastContact ?? null,
            goneQuiet: standing.get(p.id)?.goneQuiet ?? null,
          })),
        });
      };
      const email = given.email ? normalizeEmail(given.email) : null;
      const [byEmail] = email ? await index.withIdentifier("email", email) : [];
      if (byEmail) {
        await answer("known", [byEmail], "same email");
        continue;
      }
      const key = given.name ? nameKey(given.name) : "";
      // A first name alone fits too many people to say anything.
      if (!key.includes(" ")) {
        await answer("not_found", [], null);
        continue;
      }
      const company = given.company ? toCompanyKey(given.company) : "";
      const named = await index.withName(key);
      const atCompany = company
        ? named.filter((p) =>
            [
              ...p.companies,
              ...p.domains.flatMap((d) => domainCompanyKey(d) ?? []),
            ].some((c) => joined(c) === joined(company)),
          )
        : [];
      const fits = atCompany.length > 0 ? atCompany : named;
      if (fits.length > 1) {
        await answer(
          "several",
          fits.map((p) => p.id),
          "several people have this name",
        );
        continue;
      }
      const only = fits[0];
      if (only) {
        const elsewhere =
          company !== "" && atCompany.length === 0 && only.companies.length > 0;
        await answer(
          elsewhere ? "check" : "known",
          [only.id],
          elsewhere
            ? `same name, but not known to be at ${given.company}`
            : atCompany.length > 0
              ? "same name and company"
              : "same name",
        );
        continue;
      }
      const alike = everyone.flatMap((p) => {
        const why = nameLikeness(key, p.name_key);
        return why ? [{ id: p.id, why }] : [];
      });
      await answer(
        alike.length === 0
          ? "not_found"
          : alike.length > 1
            ? "several"
            : "check",
        alike.map((p) => p.id),
        alike[0]?.why ?? null,
      );
    }
    return results;
  }

  /** When each person was last looked up on the web. */
  private async lookedUp(
    scope: Scope,
    personId?: string,
  ): Promise<Map<string, number>> {
    const rows = await this.db.all<{ person_id: string; at: number }>(
      `SELECT person_id, MAX(at) AS at FROM lookups WHERE tenant_id = ? AND owner_id = ?${
        personId ? " AND person_id = ?" : ""
      } GROUP BY person_id`,
      [scope.tenantId, scope.ownerId, ...(personId ? [personId] : [])],
    );
    return new Map(rows.map((r) => [r.person_id, Number(r.at)]));
  }

  /** Record that someone was looked up on the web, and how much was found: nothing counts too. */
  async markLookedUp(
    scope: Scope,
    personId: string,
    findings: number,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const id = await this.resolvePersonId(tx, scope, personId);
      if (!id) throw new Error(`No person ${personId}`);
      await tx.run(
        "INSERT INTO lookups (id, tenant_id, owner_id, person_id, origin_person_id, at, findings) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
          this.id(),
          scope.tenantId,
          scope.ownerId,
          id,
          id,
          this.now(),
          findings,
        ],
      );
    });
  }

  /** Pages kept for a person, oldest first. Two merged entries can hold the same one: it shows once. */
  private async pages(scope: Scope, personId: string): Promise<PersonPage[]> {
    const rows = await this.db.all<Row>(
      `SELECT id, kind, url, read_at, digest FROM person_pages
       WHERE person_id = ? AND removed_at IS NULL AND tenant_id = ? AND owner_id = ? ORDER BY created_at, id`,
      [personId, scope.tenantId, scope.ownerId],
    );
    const byUrl = new Map<string, PersonPage>();
    for (const r of rows) {
      const page: PersonPage = {
        id: String(r.id),
        kind: r.kind as PageKind,
        url: String(r.url),
        readAt: r.read_at === null ? null : Number(r.read_at),
        digest: (r.digest as string | null) ?? null,
      };
      const held = byUrl.get(page.url);
      if (!held || (page.readAt ?? 0) > (held.readAt ?? 0))
        byUrl.set(page.url, page);
    }
    return [...byUrl.values()];
  }

  /** Keep pages to check again for a person. One the user removed is not added back. */
  async savePages(
    scope: Scope,
    personId: string,
    pages: readonly { kind: PageKind; url: string }[],
  ): Promise<number> {
    return this.db.transaction(async (tx) => {
      const id = await this.resolvePersonId(tx, scope, personId);
      if (!id) throw new Error(`No person ${personId}`);
      let added = 0;
      for (const page of pages) {
        const held = await tx.all(
          "SELECT id FROM person_pages WHERE person_id = ? AND url = ? AND tenant_id = ? AND owner_id = ? LIMIT 1",
          [id, page.url, scope.tenantId, scope.ownerId],
        );
        if (held.length > 0) continue;
        await tx.run(
          "INSERT INTO person_pages (id, tenant_id, owner_id, person_id, origin_person_id, kind, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          [
            this.id(),
            scope.tenantId,
            scope.ownerId,
            id,
            id,
            page.kind,
            page.url,
            this.now(),
          ],
        );
        added++;
      }
      return added;
    });
  }

  /** Note what a kept page held when it was read, to tell next time whether it changed. */
  async pageRead(scope: Scope, pageId: string, digest: string): Promise<void> {
    await this.db.run(
      "UPDATE person_pages SET read_at = ?, digest = ? WHERE id = ? AND tenant_id = ? AND owner_id = ?",
      [this.now(), digest, pageId, scope.tenantId, scope.ownerId],
    );
  }

  /** Stop checking a page: it is not theirs, or not useful. Research will not add it again. */
  async removePage(scope: Scope, pageId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.all<{ person_id: string; url: string }>(
        "SELECT person_id, url FROM person_pages WHERE id = ? AND removed_at IS NULL AND tenant_id = ? AND owner_id = ?",
        [pageId, scope.tenantId, scope.ownerId],
      );
      if (!row) return false;
      await tx.run(
        "UPDATE person_pages SET removed_at = ? WHERE person_id = ? AND url = ? AND removed_at IS NULL AND tenant_id = ? AND owner_id = ?",
        [this.now(), row.person_id, row.url, scope.tenantId, scope.ownerId],
      );
      await this.event(tx, scope, "page_removed", row.person_id, { pageId });
      return true;
    });
  }

  /**
   * Who in a group is due to be looked up on the web: never, or not for `staleDays`. Whoever the user
   * meets soonest comes first, then their closest. Asking again after some are done carries on.
   * People here only because they asked to be deleted or unsubscribed are never offered.
   */
  async lookupQueue(
    scope: Scope,
    group: LookupGroup,
    options: {
      limit?: number;
      staleDays?: number;
      colleagues?: boolean;
      now?: number;
    } = {},
  ): Promise<LookupQueue> {
    const now = options.now ?? this.now();
    const month = 30.44 * 86_400_000;
    const back = (months: number | undefined, at: number) =>
      months !== undefined && at <= now && at >= now - months * month;
    const named = new Set([
      ...(group.company
        ? (await this.peopleAt(scope, group.company, 1000)).map((p) => p.id)
        : []),
      ...(group.tag
        ? (await this.peopleTagged(scope, group.tag)).map((p) => p.id)
        : []),
    ]);
    const colleagues = options.colleagues
      ? new Set<string>()
      : await this.colleagues(scope);
    const everyone = await this.everyRelationship(scope, now);
    const requests = new Set(
      (await this.onlyFromRequests(scope)).map((r) => r.person.id),
    );
    const fits = everyone.filter(
      (r) =>
        !colleagues.has(r.id) &&
        !requests.has(r.id) &&
        (group.everyone === true ||
          named.has(r.id) ||
          r.interactions.some((i) =>
            i.kind === "email"
              ? back(group.emailedMonths, i.at)
              : back(group.metMonths, i.at) ||
                (group.meetingMonths !== undefined &&
                  i.at > now &&
                  i.at <= now + group.meetingMonths * month),
          )),
    );
    const standing = new Map(fits.map((r) => [r.id, r.relationship]));
    const summaries: PersonSummary[] = [];
    for (let i = 0; i < fits.length; i += 500)
      summaries.push(
        ...(await this.summaries(
          scope,
          fits.slice(i, i + 500).map((r) => r.id),
        )),
      );
    const able = summaries.filter(
      (p) =>
        shownName(p.name, p.email)?.name.trim().includes(" ") &&
        standing.get(p.id)?.closeness !== "do_not_suggest",
    );
    const looked = await this.lookedUp(scope);
    const stale = now - (options.staleDays ?? 90) * 86_400_000;
    const due = able.filter((p) => (looked.get(p.id) ?? 0) < stale);
    const soon = (id: string) =>
      standing.get(id)?.nextMeeting?.at ?? Number.POSITIVE_INFINITY;
    due.sort((a, b) => {
      const [x, y] = [soon(a.id), soon(b.id)];
      return (
        (x === y ? 0 : x - y) ||
        (standing.get(b.id)?.score ?? 0) - (standing.get(a.id)?.score ?? 0) ||
        a.id.localeCompare(b.id)
      );
    });
    const next: LookupQueue["next"] = [];
    for (const p of due.slice(0, options.limit ?? 10)) {
      const page = await this.getPerson(scope, p.id);
      if (!page) continue;
      next.push({
        ...p,
        score: page.relationship.score,
        nextMeeting: standing.get(p.id)?.nextMeeting?.at ?? null,
        lastLookedUp: page.lastLookedUp,
        linkedin:
          page.identifiers.find((i) => i.kind === "linkedin")?.value ?? null,
        workDomain:
          page.roles.length > 0
            ? null
            : (page.identifiers
                .map((i) => (i.kind === "email" ? workDomain(i.value) : null))
                .find((d) => d !== null) ?? null),
        pages: page.pages,
        found: page.facts
          .filter((f) => f.source.kind === "research")
          .map((f) => ({ kind: f.kind, value: f.value, asOf: f.asOf })),
      });
    }
    return {
      inGroup: able.length,
      current: able.length - due.length,
      leftOut: summaries.length - able.length,
      due: due.length,
      next,
    };
  }

  /** These people in full, for exporting a selection. Ids that name nobody are left out. */
  async peopleById(
    scope: Scope,
    ids: readonly string[],
  ): Promise<PersonView[]> {
    const people = new Map<string, PersonView>();
    for (const id of ids) {
      const person = await this.getPerson(scope, id);
      if (person) people.set(person.id, person);
    }
    return [...people.values()];
  }

  // Reviewing what was captured.

  /** Facts waiting for review: captured from conversation, or suggested from elsewhere. Newest first. */
  async factsToReview(scope: Scope, limit = 100): Promise<ReviewItem[]> {
    const rows = await this.db.all<Row>(
      `SELECT f.id, f.person_id, p.display_name,
         (SELECT MIN(i.raw) FROM identifiers i WHERE i.person_id = p.id AND i.kind = 'email') AS email, f.kind, f.value, f.status, f.source_kind, f.source_ref, f.quote, f.as_of, f.created_at
       FROM facts f JOIN people p ON p.id = f.person_id
       WHERE f.tenant_id = ? AND f.owner_id = ? AND f.status IN ('captured', 'suggested')
       ORDER BY f.created_at DESC, f.id DESC LIMIT ?`,
      [scope.tenantId, scope.ownerId, limit],
    );
    return rows.map((r) => ({
      factId: String(r.id),
      personId: String(r.person_id),
      personName: (r.display_name as string | null) ?? null,
      personEmail: (r.email as string | null) ?? null,
      kind: r.kind as FactKind,
      value: String(r.value),
      status: r.status as FactStatus,
      source: {
        kind: r.source_kind as FactSourceKind,
        ref: (r.source_ref as string | null) ?? null,
      },
      quote: (r.quote as string | null) ?? null,
      asOf: (r.as_of as string | null) ?? null,
      createdAt: Number(r.created_at),
    }));
  }

  /**
   * Put a person at the end of the review, until something new is found about them; or take that
   * back. Nothing is decided. False when there is no such person.
   */
  async reviewLater(
    scope: Scope,
    personId: string,
    later: boolean,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const id = await this.resolvePersonId(tx, scope, personId);
      if (!id) return false;
      await tx.run(
        "UPDATE people SET review_later_at = ? WHERE id = ? AND tenant_id = ? AND owner_id = ?",
        [later ? this.now() : null, id, scope.tenantId, scope.ownerId],
      );
      return true;
    });
  }

  /**
   * What waits for review, a person at a time: whoever the user is closest to first, and whoever
   * they put off last.
   */
  async peopleToReview(
    scope: Scope,
  ): Promise<{ person: PersonSummary; items: ReviewItem[] }[]> {
    const byPerson = new Map<string, ReviewItem[]>();
    for (const item of await this.factsToReview(scope, 5000)) {
      const held = byPerson.get(item.personId);
      if (held) held.push(item);
      else byPerson.set(item.personId, [item]);
    }
    const score = new Map(
      (await this.everyRelationship(scope, this.now())).map((r) => [
        r.id,
        r.relationship.score,
      ]),
    );
    const putOff = new Map<string, number>();
    for (const row of await this.db.all<Row>(
      "SELECT id, review_later_at FROM people WHERE tenant_id = ? AND owner_id = ? AND review_later_at IS NOT NULL",
      [scope.tenantId, scope.ownerId],
    )) {
      const at = Number(row.review_later_at);
      const items = byPerson.get(String(row.id));
      if (items?.every((i) => i.createdAt <= at))
        putOff.set(String(row.id), at);
    }
    const ids = [...byPerson.keys()].sort(
      (a, b) =>
        (putOff.get(a) ?? 0) - (putOff.get(b) ?? 0) ||
        (score.get(b) ?? 0) - (score.get(a) ?? 0) ||
        a.localeCompare(b),
    );
    const people: PersonSummary[] = [];
    for (let i = 0; i < ids.length; i += 500)
      people.push(...(await this.summaries(scope, ids.slice(i, i + 500))));
    return people.map((person) => ({
      person,
      items: byPerson.get(person.id) ?? [],
    }));
  }

  /** Every live person, in full: for export. */
  async allPeople(scope: Scope): Promise<PersonView[]> {
    const rows = await this.db.all<{ id: string }>(
      "SELECT id FROM people WHERE tenant_id = ? AND owner_id = ? AND merged_into IS NULL ORDER BY display_name, id",
      [scope.tenantId, scope.ownerId],
    );
    const people: PersonView[] = [];
    for (const row of rows) {
      const person = await this.getPerson(scope, row.id);
      if (person) people.push(person);
    }
    return people;
  }

  /** Merges still in place, newest first, with both names, for review. */
  async listMerges(scope: Scope): Promise<
    {
      id: string;
      kept: PersonSummary;
      merged: string | null;
      reason: MatchReason | { by: "by_hand" };
      createdAt: number;
    }[]
  > {
    const rows = await this.db.all<Row>(
      `SELECT m.id, m.kept_person_id, m.reason, m.created_at, p.display_name AS merged_name FROM merges m
       JOIN people p ON p.id = m.merged_person_id
       WHERE m.tenant_id = ? AND m.owner_id = ? AND m.split_at IS NULL ORDER BY m.created_at DESC, m.id DESC`,
      [scope.tenantId, scope.ownerId],
    );
    const kept = await this.summaries(
      scope,
      rows.map((r) => String(r.kept_person_id)),
    );
    return rows.flatMap((r) => {
      const person = kept.find((k) => k.id === r.kept_person_id);
      if (!person) return [];
      return [
        {
          id: String(r.id),
          kept: person,
          merged: (r.merged_name as string | null) ?? null,
          reason: parseJson<MatchReason | { by: "by_hand" }>(r.reason) ?? {
            by: "by_hand",
          },
          createdAt: Number(r.created_at),
        },
      ];
    });
  }

  /** How big the network is. */
  async stats(scope: Scope): Promise<{
    people: number;
    companies: number;
    /** Organisations known only from people's work email domains, beside company records. */
    workDomains: number;
    sources: number;
    facts: number;
  }> {
    const count = async (sql: string) =>
      Number(
        (
          await this.db.all<{ count: number }>(sql, [
            scope.tenantId,
            scope.ownerId,
          ])
        )[0]?.count ?? 0,
      );
    return {
      people: await count(
        "SELECT COUNT(*) AS count FROM people WHERE tenant_id = ? AND owner_id = ? AND merged_into IS NULL",
      ),
      companies: await count(
        "SELECT COUNT(*) AS count FROM companies WHERE tenant_id = ? AND owner_id = ?",
      ),
      workDomains: await count(
        `SELECT COUNT(DISTINCT i.company_key) AS count FROM identifiers i JOIN people p ON p.id = i.person_id
         WHERE i.tenant_id = ? AND i.owner_id = ? AND i.kind = 'email' AND i.company_key IS NOT NULL AND p.merged_into IS NULL`,
      ),
      sources: await count(
        "SELECT COUNT(*) AS count FROM sources WHERE tenant_id = ? AND owner_id = ?",
      ),
      facts: await count(
        "SELECT COUNT(*) AS count FROM facts WHERE tenant_id = ? AND owner_id = ? AND status <> 'removed'",
      ),
    };
  }

  close(): Promise<void> {
    return this.db.close();
  }
}

/** The text a record gave for an identifier, so the person sees what they typed, not only the key. */
function rawFor(record: ContactRecord, kind: string, value: string): string {
  const candidates =
    kind === "email"
      ? record.emails
      : kind === "phone"
        ? record.phones
        : [record.linkedinUrl ?? ""];
  return (
    candidates.find(
      (raw) => raw.trim() !== "" && sameIdentifier(kind, raw, value),
    ) ?? value
  );
}

function sameIdentifier(kind: string, raw: string, value: string): boolean {
  const text = raw.trim();
  if (kind === "email")
    return text.replace(/^mailto:/i, "").toLowerCase() === value;
  if (kind === "phone") {
    const digits = text.replace(/^tel:/i, "").replace(/\D/g, "");
    return value.replace(/\D/g, "") === digits;
  }
  return true;
}

function emptyRelationship(): Relationship {
  const computed = scoreRelationship([], 0);
  return {
    score: 0,
    pinned: false,
    computed,
    explanation: explainScore(computed),
    closeness: null,
    cooling: null,
    coolingExplanation: null,
    nextMeeting: null,
  };
}
