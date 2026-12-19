/**
 * Outlook's contacts CSV (Outlook on the web, Outlook.com and classic Outlook's "Comma Separated
 * Values" export).
 *
 * "Title" in this file is an honorific (Dr., Ms.); the job is "Job Title". Office lines (Company Main
 * Phone, Assistant's Phone) and fax numbers are not the person's, so they are left out. Outlook
 * writes dates in the exporting computer's locale (3/4/1985), which cannot be read without guessing
 * day from month: such dates are kept as written and Ambit does not turn them into facts.
 */
import {
  type ContactRecord,
  emptyContact,
  normalizeLinkedInUrl,
} from "@ambit/core";
import { first, joinName, place } from "./columns";
import type { CsvTable } from "./csv";

const PERSONAL_PHONES = [
  "Mobile Phone",
  "Primary Phone",
  "Home Phone",
  "Home Phone 2",
  "Business Phone",
  "Business Phone 2",
  "Car Phone",
  "Other Phone",
];

/** Outlook writes "0/0/00" for a date that was never set. */
function setDate(value: string | null): string | null {
  return value && !/^0+\/0+\/0+$/.test(value) ? value : null;
}

export function fromOutlook(table: CsvTable): ContactRecord[] {
  return table.rows.map(({ row, values }) => {
    const record = emptyContact(`row ${row}`);
    record.displayName =
      joinName(
        values.get("First Name"),
        values.get("Middle Name"),
        values.get("Last Name"),
      ) ?? first(values, "Display Name", "Nickname");

    record.emails = [
      "E-mail Address",
      "E-mail 2 Address",
      "E-mail 3 Address",
    ].flatMap((header) => values.get(header) ?? []);
    record.phones = PERSONAL_PHONES.flatMap(
      (header) => values.get(header) ?? [],
    );
    record.linkedinUrl =
      [values.get("Web Page"), values.get("Personal Web Page")].find(
        (url): url is string =>
          url !== undefined && normalizeLinkedInUrl(url) !== null,
      ) ?? null;

    const company = values.get("Company");
    if (company)
      record.roles.push({ company, title: values.get("Job Title") ?? null });

    const birthday = setDate(first(values, "Birthday"));
    if (birthday) record.facts.push({ kind: "birthday", value: birthday });
    const anniversary = setDate(first(values, "Anniversary"));
    if (anniversary)
      record.facts.push({ kind: "anniversary", value: anniversary });
    const spouse = values.get("Spouse");
    if (spouse)
      record.facts.push({ kind: "family", value: `spouse: ${spouse}` });

    const location =
      place(
        values.get("Home City"),
        values.get("Home State"),
        values.get("Home Country/Region"),
      ) ??
      place(
        values.get("Business City"),
        values.get("Business State"),
        values.get("Business Country/Region"),
      );
    if (location) record.facts.push({ kind: "location", value: location });

    record.note = first(values, "Notes");
    return record;
  });
}
