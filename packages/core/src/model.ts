/**
 * The shapes every part of Ambit agrees on.
 */

/** Kinds of fact a person can have, beyond their identifiers and roles. */
export type FactKind =
  | "birthday"
  | "anniversary"
  | "family"
  | "preference"
  | "location"
  | "role_change"
  /** A company they are tied to beside their job: founded, invested in, on the board of. */
  | "affiliation"
  /** Something they did or said lately, from a page about them. */
  | "news"
  | "note";

export const FACT_KINDS: readonly FactKind[] = [
  "birthday",
  "anniversary",
  "family",
  "preference",
  "location",
  "role_change",
  "affiliation",
  "news",
  "note",
];

/** Identifiers strong enough to say two records are the same person. */
export type StrongIdentifierKind = "email" | "linkedin";

/** Every kind of identifier a person can have. Phone numbers are kept but never matched on: offices share them. */
export type IdentifierKind = StrongIdentifierKind | "phone";

export type Identifier = {
  kind: IdentifierKind;
  /** Normalised: see `normalize.ts`. */
  value: string;
};

/**
 * One contact as a source gave it, before matching. Importers produce these; nothing in them is
 * normalised yet, so the original text can be kept beside the key it matched on.
 */
export type ContactRecord = {
  /** Where in the source this came from, for the person to trace it: "row 12", "card 3". */
  sourceRef: string;
  displayName: string | null;
  emails: string[];
  phones: string[];
  linkedinUrl: string | null;
  roles: { company: string; title: string | null }[];
  facts: { kind: FactKind; value: string }[];
  note: string | null;
  /** When the source says the person was first known, as written: LinkedIn's "Connected On". */
  knownSince: string | null;
};

/** An empty record, for importers to fill in. */
export function emptyContact(sourceRef: string): ContactRecord {
  return {
    sourceRef,
    displayName: null,
    emails: [],
    phones: [],
    linkedinUrl: null,
    roles: [],
    facts: [],
    note: null,
    knownSince: null,
  };
}
