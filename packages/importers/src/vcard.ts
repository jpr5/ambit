/**
 * vCard 3.0 (RFC 2426) and 4.0 (RFC 6350) into contact records.
 *
 * What it keeps: name, emails, phones, organization and title, a LinkedIn profile, birthday,
 * anniversary, family (vCard 4's RELATED and Apple's labelled related names), a location from the
 * first address, and the note. Values stay as written; the core normalises them when it matches.
 *
 * vCard 2.1's quoted-printable encoding is not supported: exports from current apps use 3.0 or 4.0.
 */
import {
  type ContactRecord,
  emptyContact,
  type FactKind,
  normalizeLinkedInUrl,
} from "@ambit/core";

export type VCardImport = {
  records: ContactRecord[];
  /** Problems worth telling the person about, each naming the card. */
  warnings: string[];
};

type Property = {
  group: string | null;
  name: string;
  params: Map<string, string[]>;
  value: string;
};

/** Split on `separator` where it is not escaped with a backslash, then unescape each part. */
export function splitEscaped(value: string, separator: string): string[] {
  const parts: string[] = [];
  let current = "";
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (char === "\\" && i + 1 < value.length) {
      const next = value[i + 1] ?? "";
      current += next === "n" || next === "N" ? "\n" : next;
      i++;
    } else if (char === separator) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts;
}

/** Unescape a whole value: `\n`, `\,`, `\;` and `\\`. */
function unescapeValue(value: string): string {
  return splitEscaped(value, "\u0000").join("");
}

/** Split outside double quotes, as parameters are written. */
function splitOutsideQuotes(text: string, separator: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    if (char === separator && !quoted) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts;
}

function parseLine(line: string): Property | null {
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    if (line[i] === ":" && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon <= 0) return null;
  const [head = "", ...paramTexts] = splitOutsideQuotes(
    line.slice(0, colon),
    ";",
  );
  const dot = head.indexOf(".");
  const group = dot === -1 ? null : head.slice(0, dot).toLowerCase();
  const name = (dot === -1 ? head : head.slice(dot + 1)).toUpperCase();
  const params = new Map<string, string[]>();
  for (const paramText of paramTexts) {
    const equals = paramText.indexOf("=");
    // vCard 2.1-style bare parameters ("WORK") are types.
    const key = (
      equals === -1 ? "TYPE" : paramText.slice(0, equals)
    ).toUpperCase();
    const raw = equals === -1 ? paramText : paramText.slice(equals + 1);
    const values = splitOutsideQuotes(raw, ",").map((v) =>
      v.replace(/^"|"$/g, "").toLowerCase(),
    );
    params.set(key, [...(params.get(key) ?? []), ...values]);
  }
  return { group, name, params, value: line.slice(colon + 1) };
}

/** Lines with RFC 6350 folding undone: a line break followed by a space or tab continues the line. */
function unfold(text: string): string[] {
  return text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");
}

/** Apple writes labels like `_$!<Spouse>!$_`; this reads "spouse". */
function appleLabel(raw: string): string {
  const match = /^_\$!<(.+)>!\$_$/.exec(raw);
  return (match?.[1] ?? raw).trim().toLowerCase();
}

function stripScheme(value: string, scheme: string): string {
  return value.toLowerCase().startsWith(`${scheme}:`)
    ? value.slice(scheme.length + 1)
    : value;
}

function toRecord(cardNumber: number, properties: Property[]): ContactRecord {
  const record = emptyContact(`card ${cardNumber}`);
  const labels = new Map<string, string>();
  for (const p of properties) {
    if (p.group && p.name === "X-ABLABEL")
      labels.set(p.group, appleLabel(unescapeValue(p.value)));
  }
  const organizations: string[] = [];
  const titles: string[] = [];
  let structuredName: string | null = null;
  let location: string | null = null;
  const fact = (kind: FactKind, value: string) => {
    if (value.trim() !== "") record.facts.push({ kind, value: value.trim() });
  };

  for (const p of properties) {
    const value = p.value;
    switch (p.name) {
      case "FN":
        record.displayName ??= unescapeValue(value).trim() || null;
        break;
      case "N": {
        const [family = "", given = "", additional = ""] = splitEscaped(
          value,
          ";",
        );
        const joined = [given, additional, family]
          .map((part) => part.trim())
          .filter(Boolean)
          .join(" ");
        structuredName ??= joined || null;
        break;
      }
      case "EMAIL":
        record.emails.push(stripScheme(unescapeValue(value).trim(), "mailto"));
        break;
      case "TEL":
        record.phones.push(stripScheme(unescapeValue(value).trim(), "tel"));
        break;
      case "ORG":
        organizations.push((splitEscaped(value, ";")[0] ?? "").trim());
        break;
      case "TITLE":
        titles.push(unescapeValue(value).trim());
        break;
      case "URL":
      case "X-SOCIALPROFILE": {
        const url = unescapeValue(value).trim();
        if (!record.linkedinUrl && normalizeLinkedInUrl(url))
          record.linkedinUrl = url;
        break;
      }
      case "BDAY":
        fact("birthday", unescapeValue(value));
        break;
      case "ANNIVERSARY":
      case "X-ANNIVERSARY":
        fact("anniversary", unescapeValue(value));
        break;
      case "RELATED": {
        const relation = p.params.get("TYPE")?.[0] ?? "related";
        fact(
          "family",
          `${relation}: ${stripScheme(unescapeValue(value), "text")}`,
        );
        break;
      }
      case "X-ABRELATEDNAMES": {
        const relation = (p.group && labels.get(p.group)) || "related";
        fact("family", `${relation}: ${unescapeValue(value)}`);
        break;
      }
      case "ADR": {
        if (location) break;
        const [, , , locality = "", region = "", , country = ""] = splitEscaped(
          value,
          ";",
        );
        const place = [locality, region, country]
          .map((x) => x.trim())
          .filter(Boolean)
          .join(", ");
        location = place || null;
        break;
      }
      case "NOTE":
        record.note = unescapeValue(value).trim() || null;
        break;
    }
  }

  record.displayName ??= structuredName;
  if (location) fact("location", location);
  const roleCount = Math.max(organizations.length, titles.length);
  for (let i = 0; i < roleCount; i++) {
    const company = organizations[i] ?? "";
    const title = titles[i] ?? null;
    if (company !== "") record.roles.push({ company, title: title || null });
  }
  return record;
}

/** Read every card in a vCard file. */
export function parseVCards(text: string): VCardImport {
  const records: ContactRecord[] = [];
  const warnings: string[] = [];
  let card: Property[] | null = null;
  let cardNumber = 0;
  let depth = 0;
  for (const line of unfold(text)) {
    if (line.trim() === "") continue;
    const upper = line.trim().toUpperCase();
    if (upper === "BEGIN:VCARD") {
      depth++;
      if (depth === 1) {
        cardNumber++;
        card = [];
      }
      continue;
    }
    if (upper === "END:VCARD") {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && card) {
        records.push(toRecord(cardNumber, card));
        card = null;
      }
      continue;
    }
    if (!card || depth !== 1) continue;
    const property = parseLine(line);
    if (property) card.push(property);
    else
      warnings.push(
        `card ${cardNumber}: skipped a line that is not a vCard property`,
      );
  }
  if (card) {
    warnings.push(
      `card ${cardNumber}: the file ended before END:VCARD; read what was there`,
    );
    records.push(toRecord(cardNumber, card));
  }
  return { records, warnings };
}
