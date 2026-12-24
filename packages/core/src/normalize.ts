/**
 * Turning what people type into keys that match.
 *
 * Conservative on purpose: two values normalise to the same key only when they almost certainly mean
 * the same thing. A wrong merge costs the person more trust than a missed one.
 */

/** A lower-cased email address, or null when the text is not one. */
export function normalizeEmail(raw: string): string | null {
  const text = raw
    .trim()
    .replace(/^mailto:/i, "")
    .toLowerCase();
  if (!/^[^@\s<>(),;:"]+@[^@\s<>(),;:"]+\.[a-z]{2,}$/.test(text)) return null;
  return text;
}

/** Mail providers whose domain says nothing about where someone works. */
const FREE_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  "163.com",
  "aol.com",
  "fastmail.com",
  "gmail.com",
  "gmx.com",
  "gmx.de",
  "googlemail.com",
  "hey.com",
  "hotmail.co.uk",
  "hotmail.com",
  "icloud.com",
  "live.com",
  "mac.com",
  "mail.com",
  "me.com",
  "msn.com",
  "outlook.com",
  "pm.me",
  "proton.me",
  "protonmail.com",
  "qq.com",
  "yahoo.co.uk",
  "yahoo.com",
  "yandex.ru",
  "zoho.com",
]);

/** The domain of a normalised email address. */
export function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1);
}

/** The domain of an address that says where someone works, or null for personal mail providers. */
export function workDomain(email: string): string | null {
  const domain = emailDomain(email);
  return FREE_MAIL_DOMAINS.has(domain) ? null : domain;
}

/**
 * A LinkedIn profile address in one form, `https://www.linkedin.com/in/<handle>`, or null when the
 * text is not a profile address. Country subdomains, a missing scheme, query strings and trailing
 * slashes all reduce to the same address.
 */
export function normalizeLinkedInUrl(raw: string): string | null {
  const text = raw.trim();
  if (text === "") return null;
  let url: URL;
  try {
    url = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`,
    );
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) return null;
  const match = /^\/in\/([^/]+)\/?$/.exec(url.pathname);
  if (!match?.[1]) return null;
  let handle: string;
  try {
    handle = decodeURIComponent(match[1]);
  } catch {
    handle = match[1];
  }
  return `https://www.linkedin.com/in/${encodeURIComponent(handle.toLowerCase())}`;
}

/** Digits, with a leading `+` kept, or null when fewer than 7 digits remain. */
export function normalizePhone(raw: string): string | null {
  const text = raw.trim().replace(/^tel:/i, "");
  const digits = text.replace(/\D/g, "");
  if (digits.length < 7) return null;
  return text.startsWith("+") ? `+${digits}` : digits;
}

/** Text as words that compare: accents, case and punctuation removed. */
export function foldText(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const NAME_EXTRAS: ReadonlySet<string> = new Set([
  "dr",
  "mr",
  "mrs",
  "ms",
  "mx",
  "prof",
  "jr",
  "sr",
  "ii",
  "iii",
  "iv",
  "phd",
  "md",
  "esq",
]);

/** A person's name as a key: accents, case, punctuation, titles and suffixes removed. */
export function nameKey(name: string): string {
  return foldText(name)
    .split(" ")
    .filter((word) => word !== "" && !NAME_EXTRAS.has(word))
    .join(" ");
}

const COMPANY_SUFFIXES: ReadonlySet<string> = new Set([
  "ag",
  "bv",
  "co",
  "company",
  "corp",
  "corporation",
  "gmbh",
  "inc",
  "incorporated",
  "limited",
  "llc",
  "llp",
  "ltd",
  "plc",
  "pty",
  "sa",
  "sarl",
]);

/** A company's name as a key: accents, case, punctuation and legal suffixes removed. */
export function companyKey(name: string): string {
  const words = foldText(name)
    .split(" ")
    .filter((word) => word !== "");
  while (words.length > 1 && COMPANY_SUFFIXES.has(words.at(-1) ?? ""))
    words.pop();
  return words.join(" ");
}
