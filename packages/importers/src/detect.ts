/**
 * One way in for any contact file: work out what it is from its contents, then read it.
 *
 * Decided by content, never by file name, because people rename exports.
 */
import type { ContactRecord } from "@ambit/core";
import { readTable } from "./csv";
import { fromGoogle } from "./google";
import { fromLinkedIn } from "./linkedin";
import { fromOutlook } from "./outlook";
import { parseVCards } from "./vcard";

export type ContactFileFormat = "vcard" | "linkedin" | "google" | "outlook";

export type ContactFileImport = {
  format: ContactFileFormat;
  records: ContactRecord[];
  warnings: string[];
};

export class UnrecognizedContactFileError extends Error {
  constructor() {
    super(
      "This file is not a contact export Ambit can read. It reads vCard (.vcf) files, LinkedIn's Connections.csv, and the CSV exports of Google Contacts and Outlook.",
    );
    this.name = "UnrecognizedContactFileError";
  }
}

/** Read a contact file of any supported format. */
export function importContactFile(text: string): ContactFileImport {
  if (
    /^\s*BEGIN:VCARD\s*$/im.test(text.replace(/^\uFEFF/, "").slice(0, 4096))
  ) {
    const { records, warnings } = parseVCards(text);
    return { format: "vcard", records, warnings };
  }

  // LinkedIn first: its header row sits below a note, so it is looked for, not assumed at row 1.
  const linkedin = readTable(text, "Connected On");
  if (
    linkedin?.headers.includes("URL") &&
    linkedin.headers.includes("First Name")
  ) {
    return {
      format: "linkedin",
      records: fromLinkedIn(linkedin),
      warnings: [],
    };
  }

  const google = readTable(text, "E-mail 1 - Value");
  if (
    google &&
    (google.headers.includes("Labels") ||
      google.headers.includes("Group Membership"))
  ) {
    return { format: "google", records: fromGoogle(google), warnings: [] };
  }

  const outlook = readTable(text, "E-mail Address");
  if (outlook?.headers.includes("Job Title")) {
    const records = fromOutlook(outlook);
    const unreadDates = records.flatMap((record) =>
      record.facts
        .filter(
          (fact) => fact.kind === "birthday" || fact.kind === "anniversary",
        )
        .filter((fact) => /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(fact.value))
        .map(() => record.sourceRef),
    );
    const warnings =
      unreadDates.length > 0
        ? [
            `${unreadDates.length === 1 ? "1 birthday or anniversary date uses" : `${unreadDates.length} birthday or anniversary dates use`} numbers that could be day-first or month-first (${unreadDates.slice(0, 3).join(", ")}${unreadDates.length > 3 ? ", …" : ""}), so ${unreadDates.length === 1 ? "it is" : "they are"} not added.`,
          ]
        : [];
    return { format: "outlook", records, warnings };
  }

  throw new UnrecognizedContactFileError();
}
