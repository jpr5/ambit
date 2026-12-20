/**
 * Deciding which person a contact record belongs to.
 *
 * Pure: it reads what is already known through {@link PeopleIndex} and returns a plan. The store
 * carries the plan out, so the rules live in one place and every host gets the same answers.
 *
 * The rules, strongest first (docs/matching.md says why):
 * 1. A shared email address or LinkedIn profile is the same person. When one record carries
 *    identifiers of two people already known apart, it proves they are one, and they are merged,
 *    with the identifier that tied them recorded as the reason.
 *    When the record is the first to name them, rule 2 is asked then, so someone first seen as a
 *    bare address still finds the entry their name belongs to.
 * 2. Otherwise, the same name at the same company is the same person, when exactly one person fits.
 * 3. Otherwise, the same name and the same phone number is the same person, when exactly one fits.
 * 4. Otherwise, a new person. Two or more people fitting rule 2 or 3 also makes a new person, and the
 *    plan names them, so a person can merge by hand.
 */
import { guessNameFromAddress } from "./mail";
import type { ContactRecord, Identifier, StrongIdentifierKind } from "./model";
import {
  companyKey,
  nameKey,
  normalizeEmail,
  normalizeLinkedInUrl,
  normalizePhone,
  workDomain,
} from "./normalize";

/**
 * What the store answers about people already known. Only live people: never one merged away.
 * Asynchronous, so any database can answer.
 */
export interface PeopleIndex {
  /** People holding this identifier. */
  withIdentifier(
    kind: StrongIdentifierKind,
    value: string,
  ): Promise<readonly string[]>;
  /** People with this name key, with the companies and work domains each is known by. */
  withName(nameKey: string): Promise<readonly NamedPerson[]>;
  /** People with this name key and this normalised phone number. */
  withNameAndPhone(nameKey: string, phone: string): Promise<readonly string[]>;
  /** Whether this person already has a name. */
  hasName(personId: string): Promise<boolean>;
}

/** Someone known by name: their companies' keys and their work email domains. */
export type NamedPerson = {
  id: string;
  companies: readonly string[];
  domains: readonly string[];
};

/** Why a record went to a person, kept with the change so the person can see it and undo it. */
export type MatchReason =
  | { by: "email"; value: string }
  | { by: "linkedin"; value: string }
  | {
      by: "name_and_company";
      name: string;
      company: string;
      /** When the name was read from this address, for a record with a first name or no name. */
      fromAddress?: string;
    }
  | { by: "name_and_phone"; name: string; phone: string };

/** A record's keys, normalised once. */
export type RecordKeys = {
  identifiers: Identifier[];
  nameKey: string | null;
  companyKeys: string[];
};

export type ImportPlan =
  | { action: "skip"; why: "nothing_to_identify" }
  | {
      action: "create";
      keys: RecordKeys;
      /** People who fit as well as each other; none was chosen. Shown so a person can merge by hand. */
      lookalikes: string[];
    }
  | {
      action: "update";
      personId: string;
      matchedBy: MatchReason;
      /** Other people this record proves are the same person, to be merged into `personId`. */
      merges: { personId: string; matchedBy: MatchReason }[];
      keys: RecordKeys;
    };

function unique<T>(values: Iterable<T>): T[] {
  return [...new Set(values)];
}

/**
 * The part of a domain a company is usually named by: `acme` from `acme.com` and from
 * `mail.acme.co.uk`. Approximate, and only ever used beside a matching name.
 */
export function domainCompanyKey(domain: string): string | null {
  const parts = domain.toLowerCase().split(".").filter(Boolean);
  if (parts.length < 2) return null;
  const last = parts.at(-1) ?? "";
  const secondLast = parts.at(-2) ?? "";
  // Country second-level suffixes such as co.uk and com.au.
  const suffixLength =
    parts.length >= 3 && last.length === 2 && secondLast.length <= 3 ? 2 : 1;
  const label = parts.at(-1 - suffixLength);
  return label ? companyKey(label) || null : null;
}

/** The company keys a record (or a stored person) is known by: its roles' companies and its work domains. */
export function companyKeysOf(
  companies: readonly string[],
  emails: readonly string[],
): string[] {
  const fromRoles = companies.map(companyKey);
  const fromMail = emails.flatMap((email) => {
    const domain = workDomain(email);
    const key = domain ? domainCompanyKey(domain) : null;
    return key ? [key] : [];
  });
  return unique([...fromRoles, ...fromMail].filter((key) => key !== ""));
}

/** Normalise a record's identifiers and keys, dropping anything that does not parse. */
export function recordKeys(record: ContactRecord): RecordKeys {
  const emails = unique(
    record.emails.flatMap((raw) => normalizeEmail(raw) ?? []),
  );
  const linkedin = record.linkedinUrl
    ? normalizeLinkedInUrl(record.linkedinUrl)
    : null;
  const phones = unique(
    record.phones.flatMap((raw) => normalizePhone(raw) ?? []),
  );
  const identifiers: Identifier[] = [
    ...emails.map((value) => ({ kind: "email" as const, value })),
    ...(linkedin ? [{ kind: "linkedin" as const, value: linkedin }] : []),
    ...phones.map((value) => ({ kind: "phone" as const, value })),
  ];
  const key = record.displayName ? nameKey(record.displayName) : "";
  return {
    identifiers,
    nameKey: key === "" ? null : key,
    companyKeys: companyKeysOf(
      record.roles.map((role) => role.company),
      emails,
    ),
  };
}

/** Decide where a record goes. */
export async function planImport(
  index: PeopleIndex,
  record: ContactRecord,
): Promise<ImportPlan> {
  const keys = recordKeys(record);
  const strong = keys.identifiers.filter(
    (id): id is Identifier & { kind: StrongIdentifierKind } =>
      id.kind !== "phone",
  );
  if (strong.length === 0 && keys.nameKey === null) {
    return { action: "skip", why: "nothing_to_identify" };
  }

  // Rule 1: shared identifiers. Count how many of the record's identifiers each person holds.
  const found = new Map<string, { reason: MatchReason; count: number }>();
  for (const id of strong) {
    for (const personId of unique(
      await index.withIdentifier(id.kind, id.value),
    )) {
      const seen = found.get(personId);
      if (seen) seen.count += 1;
      else
        found.set(personId, {
          reason: { by: id.kind, value: id.value },
          count: 1,
        });
    }
  }
  if (found.size > 0) {
    // Keep the person holding the most of the record's identifiers; on a tie, the first found.
    const ranked = [...found.entries()].sort((a, b) => b[1].count - a[1].count);
    const [keep, ...rest] = ranked;
    if (!keep) throw new Error("unreachable: found is not empty");
    const merges = rest.map(([personId, { reason }]) => ({
      personId,
      matchedBy: reason,
    }));
    if (keys.nameKey !== null && !(await index.hasName(keep[0]))) {
      const named = await sameNameAtCompany(index, keys.nameKey, keys);
      for (const personId of found.keys()) named.delete(personId);
      const [only] = named;
      if (only && named.size === 1)
        merges.push({ personId: only[0], matchedBy: only[1] });
    }
    return {
      action: "update",
      personId: keep[0],
      matchedBy: keep[1].reason,
      merges,
      keys,
    };
  }

  // Rule 2: same name at the same company. A record with no name, or a first name alone, is also
  // tried under the full name its address spells (dana.reed@ is Dana Reed).
  const atCompany = new Map<string, MatchReason>();
  for (const { name, fromAddress } of namesToMatch(keys)) {
    const found = atSameCompany(
      name,
      keys,
      await index.withName(name),
      fromAddress,
    );
    for (const [id, reason] of found)
      if (!atCompany.has(id)) atCompany.set(id, reason);
  }
  const fit = decide(atCompany, keys);
  if (fit) return fit;

  if (keys.nameKey !== null) {
    // Rule 3: same name and the same phone number.
    const withPhone = new Map<string, MatchReason>();
    for (const id of keys.identifiers) {
      if (id.kind !== "phone") continue;
      for (const personId of await index.withNameAndPhone(
        keys.nameKey,
        id.value,
      )) {
        if (!withPhone.has(personId)) {
          withPhone.set(personId, {
            by: "name_and_phone",
            name: keys.nameKey,
            phone: id.value,
          });
        }
      }
    }
    const phoneFit = decide(withPhone, keys);
    if (phoneFit) return phoneFit;
  }

  return { action: "create", keys, lookalikes: [] };
}

/** Everyone with this name at one of the record's companies, and which company tied them. */
async function sameNameAtCompany(
  index: PeopleIndex,
  name: string,
  keys: RecordKeys,
): Promise<Map<string, MatchReason>> {
  return atSameCompany(name, keys, await index.withName(name));
}

/** The people among `candidates` who share a company with the record, and the company that ties each. */
export function atSameCompany(
  name: string,
  keys: RecordKeys,
  candidates: readonly NamedPerson[],
  fromAddress?: string,
): Map<string, MatchReason> {
  const people = new Map<string, MatchReason>();
  for (const person of candidates) {
    const company = sharedCompany(keys, person);
    if (company !== null)
      people.set(person.id, {
        by: "name_and_company",
        name,
        company,
        ...(fromAddress ? { fromAddress } : {}),
      });
  }
  return people;
}

/**
 * The names a record is matched under: its own, and, when it has none or only a first name, the full
 * name one of its addresses spells, as long as that name starts with the first name it has.
 */
export function namesToMatch(
  keys: RecordKeys,
): { name: string; fromAddress?: string }[] {
  const names: { name: string; fromAddress?: string }[] =
    keys.nameKey === null ? [] : [{ name: keys.nameKey }];
  const firstOnly = keys.nameKey !== null && !keys.nameKey.includes(" ");
  if (keys.nameKey !== null && !firstOnly) return names;
  for (const id of keys.identifiers) {
    if (id.kind !== "email") continue;
    const guess = guessNameFromAddress(id.value);
    const key = guess ? nameKey(guess) : "";
    if (key === "" || names.some((n) => n.name === key)) continue;
    if (keys.nameKey !== null && key.split(" ")[0] !== keys.nameKey) continue;
    names.push({ name: key, fromAddress: id.value });
  }
  return names;
}

/**
 * The company a record and a known person share, or null. Keys compare without spaces, since a domain
 * runs "Acme Robotics" together as acmerobotics.com; a work domain also counts for a company it fits
 * by a long prefix or by the company's initials ({@link domainFitsCompany}), as hklaw-style firm
 * domains do. Each of these sits beside the same full name, never alone.
 */
function sharedCompany(keys: RecordKeys, person: NamedPerson): string | null {
  const flat = (key: string) => key.replaceAll(" ", "");
  const theirs = new Set([
    ...person.companies.map(flat),
    ...person.domains.flatMap((d) => {
      const key = domainCompanyKey(d);
      return key ? [flat(key)] : [];
    }),
  ]);
  for (const key of keys.companyKeys) if (theirs.has(flat(key))) return key;
  const recordDomains = keys.identifiers.flatMap((id) => {
    const domain = id.kind === "email" ? workDomain(id.value) : null;
    return domain ? [domain] : [];
  });
  for (const domain of recordDomains)
    for (const company of person.companies)
      if (domainFitsCompany(domain, company)) return company;
  for (const domain of person.domains)
    for (const key of keys.companyKeys)
      if (domainFitsCompany(domain, key)) return key;
  return null;
}

/**
 * Whether a work domain plausibly belongs to a company, given the company's key: the same name run
 * together, one a prefix of the other over at least five letters (flyfish.vc and Flyfish Partners),
 * or a domain that starts with the initials of a name of two words or more (hk-style law firms).
 * Only ever used beside other evidence: the same full name, or someone known by both.
 */
export function domainFitsCompany(domain: string, companyKey: string): boolean {
  if (workDomain(`someone@${domain}`) === null) return false;
  const label = domainCompanyKey(domain)?.replaceAll(" ", "");
  const words = companyKey.split(" ").filter(Boolean);
  const whole = words.join("");
  if (!label || whole === "") return false;
  if (label === whole) return true;
  if (
    Math.min(label.length, whole.length) >= 5 &&
    (whole.startsWith(label) || label.startsWith(whole))
  )
    return true;
  const initials = words.map((w) => w[0]).join("");
  return words.length >= 2 && label.startsWith(initials);
}

/** One candidate: update it. Several: a new person, naming them. None: no decision here. */
function decide(
  candidates: Map<string, MatchReason>,
  keys: RecordKeys,
): ImportPlan | null {
  if (candidates.size === 0) return null;
  if (candidates.size > 1)
    return { action: "create", keys, lookalikes: [...candidates.keys()] };
  const [entry] = candidates;
  if (!entry) return null;
  return {
    action: "update",
    personId: entry[0],
    matchedBy: entry[1],
    merges: [],
    keys,
  };
}
