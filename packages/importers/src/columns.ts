/** Reading a CSV row whose columns repeat with numbers, as Google's and Outlook's exports do. */

/** Values of every column whose name matches, in column order, each split on `separator` if given. */
export function valuesOf(
  values: Map<string, string>,
  pattern: RegExp,
  separator?: string,
): string[] {
  const found: string[] = [];
  for (const [header, value] of values) {
    if (!pattern.test(header)) continue;
    const parts = separator ? value.split(separator) : [value];
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed !== "") found.push(trimmed);
    }
  }
  return found;
}

/** The first non-empty value among these column names. */
export function first(
  values: Map<string, string>,
  ...headers: string[]
): string | null {
  for (const header of headers) {
    const value = values.get(header);
    if (value) return value;
  }
  return null;
}

/** Non-empty parts joined with a space, or null when there are none. */
export function joinName(
  ...parts: (string | null | undefined)[]
): string | null {
  const joined = parts
    .map((part) => part?.trim() ?? "")
    .filter(Boolean)
    .join(" ");
  return joined === "" ? null : joined;
}

/** City, region and country joined, or null when all are empty. */
export function place(...parts: (string | null | undefined)[]): string | null {
  const joined = parts
    .map((part) => part?.trim() ?? "")
    .filter(Boolean)
    .join(", ");
  return joined === "" ? null : joined;
}
