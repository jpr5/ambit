/**
 * LinkedIn's connections export (`Connections.csv`, from "Get a copy of your data").
 *
 * The file opens with a note, then a header row. Exports requested before December 21, 2026 have
 * First Name, Last Name, URL, Email Address, Company, Position and Connected On. Exports requested
 * after that keep only the names, the profile URL and Connected On. Both read the same way here: any
 * column that is missing is simply empty.
 */
import { type ContactRecord, emptyContact } from "@ambit/core";
import { joinName } from "./columns";
import type { CsvTable } from "./csv";

export const LINKEDIN_HEADERS = [
  "First Name",
  "Last Name",
  "URL",
  "Connected On",
] as const;

export function fromLinkedIn(table: CsvTable): ContactRecord[] {
  return table.rows.map(({ row, values }) => {
    const record = emptyContact(`row ${row}`);
    record.displayName = joinName(
      values.get("First Name"),
      values.get("Last Name"),
    );
    record.linkedinUrl = values.get("URL") ?? null;
    const email = values.get("Email Address");
    if (email) record.emails.push(email);
    const company = values.get("Company");
    if (company)
      record.roles.push({ company, title: values.get("Position") ?? null });
    record.knownSince = values.get("Connected On") ?? null;
    return record;
  });
}
