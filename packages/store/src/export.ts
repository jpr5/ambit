/**
 * Writing a network out: JSON (everything, for another program), CSV (a spreadsheet), and vCard 4.0
 * (any address book). Your data is always yours to take elsewhere.
 */
import type { PersonView } from "./store";

export type ExportFormat = "json" | "csv" | "vcard";

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function valuesOf(person: PersonView, kind: string): string[] {
  return person.identifiers.filter((i) => i.kind === kind).map((i) => i.raw);
}

function factValues(person: PersonView, kind: string): string[] {
  return person.facts.filter((f) => f.kind === kind).map((f) => f.value);
}

/** One row per person. Several values in one cell are joined with " ; ". */
export function toCsv(people: readonly PersonView[]): string {
  const header = [
    "Name",
    "Emails",
    "Phones",
    "LinkedIn",
    "Company",
    "Title",
    "Birthday",
    "Location",
    "Notes",
    "Ambit ID",
  ];
  const rows = people.map((p) => [
    p.name ?? "",
    valuesOf(p, "email").join(" ; "),
    valuesOf(p, "phone").join(" ; "),
    valuesOf(p, "linkedin")[0] ?? "",
    p.roles[0]?.company ?? "",
    p.roles[0]?.title ?? "",
    factValues(p, "birthday")[0] ?? "",
    factValues(p, "location")[0] ?? "",
    factValues(p, "note").join("\n\n"),
    p.id,
  ]);
  return `${[header, ...rows].map((row) => row.map(csvField).join(",")).join("\r\n")}\r\n`;
}

function vEscape(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("\n", "\\n")
    .replaceAll(",", "\\,")
    .replaceAll(";", "\\;");
}

/** Lines over 75 octets are folded, as RFC 6350 asks. */
function fold(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const length = new TextEncoder().encode(char).length;
    if (size + length > (parts.length === 0 ? 75 : 74)) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += length;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

/** vCard 4.0, one card per person. */
export function toVCard(people: readonly PersonView[]): string {
  const cards = people.map((p) => {
    const lines = ["BEGIN:VCARD", "VERSION:4.0", `FN:${vEscape(p.name ?? "")}`];
    for (const email of valuesOf(p, "email"))
      lines.push(`EMAIL:${vEscape(email)}`);
    for (const phone of valuesOf(p, "phone"))
      lines.push(`TEL:${vEscape(phone)}`);
    const linkedin = valuesOf(p, "linkedin")[0];
    if (linkedin) lines.push(`URL;TYPE=linkedin:${linkedin}`);
    const role = p.roles[0];
    if (role) {
      lines.push(`ORG:${vEscape(role.company)}`);
      if (role.title) lines.push(`TITLE:${vEscape(role.title)}`);
    }
    const birthday = factValues(p, "birthday")[0];
    if (birthday)
      lines.push(
        `BDAY:${birthday.replaceAll("-", "").replace(/^(?=\d{4}$)/, "--")}`,
      );
    const anniversary = factValues(p, "anniversary")[0];
    if (anniversary)
      lines.push(
        `ANNIVERSARY:${anniversary.replaceAll("-", "").replace(/^(?=\d{4}$)/, "--")}`,
      );
    const notes = factValues(p, "note");
    if (notes.length > 0) lines.push(`NOTE:${vEscape(notes.join("\n\n"))}`);
    lines.push(`UID:urn:uuid:${p.id}`, "END:VCARD");
    return lines.map(fold).join("\r\n");
  });
  return `${cards.join("\r\n")}\r\n`;
}

export function toJson(people: readonly PersonView[]): string {
  return `${JSON.stringify({ format: "ambit-export", version: 1, people }, null, 2)}\n`;
}

export function exportPeople(
  people: readonly PersonView[],
  format: ExportFormat,
): string {
  if (format === "csv") return toCsv(people);
  if (format === "vcard") return toVCard(people);
  return toJson(people);
}
