/**
 * Reading CSV as RFC 4180 writes it: quoted fields may hold commas, quotes ("") and line breaks.
 *
 * Small and dependency-free: the contact exports Ambit reads (LinkedIn, Google, Outlook) all write
 * plain RFC 4180, and the tests pin the cases they use.
 */

/** Rows of fields. A byte-order mark is dropped, and CRLF, LF and CR all end a row. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  for (; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else if (char === "\r") {
        // A line break inside a field reads the same from Windows, Mac or Linux files.
        field += "\n";
        if (text[i + 1] === "\n") i++;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && field === "") quoted = true;
    else if (char === ",") endField();
    else if (char === "\r") {
      endRow();
      if (text[i + 1] === "\n") i++;
    } else if (char === "\n") endRow();
    else field += char;
  }
  if (field !== "" || row.length > 0) endRow();
  return rows;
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
