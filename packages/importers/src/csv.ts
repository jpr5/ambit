/**
 * Reading CSV as RFC 4180 writes it, with csv-parse: quoted fields may hold commas, quotes ("") and
 * line breaks.
 */
import { parse } from "csv-parse/sync";

/**
 * Rows of fields. A byte-order mark is dropped, CRLF, LF and CR all end a row, and a line break
 * inside a quoted field reads as LF whichever system wrote the file. Rows may differ in length, and a
 * stray quote inside an unquoted field is kept as text, as spreadsheets write them.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = parse(text, {
    bom: true,
    relax_column_count: true,
    relax_quotes: true,
    skip_empty_lines: false,
    record_delimiter: ["\r\n", "\n", "\r"],
  });
  return rows.map((row) => row.map((field) => field.replace(/\r\n?/g, "\n")));
}

/** A CSV table: its header names and its rows as name → value, each with its row number as a spreadsheet shows it. */
export type CsvTable = {
  headers: string[];
  rows: { row: number; values: Map<string, string> }[];
};

/**
 * Rows keyed by header, starting at the first row whose cells include `requiredHeader`. Anything
 * above it (LinkedIn puts a note there) is skipped. Blank rows are dropped. Null when no row has it.
 */
export function readTable(
  text: string,
  requiredHeader: string,
): CsvTable | null {
  const rows = parseCsv(text);
  const start = rows.findIndex((row) =>
    row.some((cell) => cell.trim() === requiredHeader),
  );
  if (start === -1) return null;
  const headers = (rows[start] ?? []).map((cell) => cell.trim());
  const table: CsvTable = { headers, rows: [] };
  for (let r = start + 1; r < rows.length; r++) {
    const cells = rows[r] ?? [];
    if (cells.every((cell) => cell.trim() === "")) continue;
    const values = new Map<string, string>();
    headers.forEach((header, c) => {
      const value = (cells[c] ?? "").trim();
      if (header !== "" && value !== "") values.set(header, value);
    });
    table.rows.push({ row: r + 1, values });
  }
  return table;
}
