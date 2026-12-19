/**
 * Google Contacts' CSV export ("Google CSV").
 *
 * Two header styles are in the wild. Exports since 2024 use First Name, Middle Name, Last Name,
 * Organization Name and Organization Title; older ones use Name, Given Name, Additional Name, Family
 * Name, Organization 1 - Name and Organization 1 - Title. Both number their repeated columns
 * (E-mail 1 - Value, E-mail 2 - Value, ...), and a single cell can hold several values joined by
 * " ::: ".
 */
import {
  type ContactRecord,
  emptyContact,
  normalizeLinkedInUrl,
} from "@ambit/core";
import { first, joinName, place, valuesOf } from "./columns";
import type { CsvTable } from "./csv";

const MANY = " ::: ";

export function fromGoogle(table: CsvTable): ContactRecord[] {
  return table.rows.map(({ row, values }) => {
    const record = emptyContact(`row ${row}`);
    record.displayName =
      first(values, "Name") ??
      joinName(
        first(values, "First Name", "Given Name"),
        first(values, "Middle Name", "Additional Name"),
        first(values, "Last Name", "Family Name"),
      ) ??
      first(values, "Nickname", "File As");

    record.emails = valuesOf(values, /^E-mail \d+ - Value$/, MANY);
    record.phones = valuesOf(values, /^Phone \d+ - Value$/, MANY);
    record.linkedinUrl =
      valuesOf(values, /^Website \d+ - Value$/, MANY).find((url) =>
        normalizeLinkedInUrl(url),
      ) ?? null;

    const company = first(values, "Organization Name", "Organization 1 - Name");
    if (company) {
      record.roles.push({
        company,
        title: first(values, "Organization Title", "Organization 1 - Title"),
      });
    }

    const birthday = first(values, "Birthday");
    if (birthday) record.facts.push({ kind: "birthday", value: birthday });

    for (const [header, value] of values) {
      const relation = /^Relation (\d+) - Value$/.exec(header);
      if (relation) {
        const label =
          values.get(`Relation ${relation[1]} - Label`)?.toLowerCase() ??
          "related";
        for (const name of value.split(MANY)) {
          if (name.trim())
            record.facts.push({
              kind: "family",
              value: `${label}: ${name.trim()}`,
            });
        }
      }
      const event = /^Event (\d+) - Value$/.exec(header);
      if (
        event &&
        /anniversary/i.test(values.get(`Event ${event[1]} - Label`) ?? "")
      ) {
        record.facts.push({ kind: "anniversary", value });
      }
    }

    const location = place(
      first(values, "Address 1 - City"),
      first(values, "Address 1 - Region"),
      first(values, "Address 1 - Country"),
    );
    if (location) record.facts.push({ kind: "location", value: location });

    record.note = first(values, "Notes");
    return record;
  });
}
