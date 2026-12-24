/**
 * Reading one public web page, for a client looking someone up: its title, text and links, and a
 * digest that says whether it changed. It asks for the page as anyone would, signed in to nothing,
 * and never reaches the person's own network: only https, only public addresses, each redirect
 * checked the same way.
 */
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

export type Page = {
  /** Where it was read, after redirects. */
  url: string;
  title: string | null;
  text: string;
  links: { text: string; url: string }[];
  /** The same for the same text. */
  digest: string;
};

export type PageOptions = {
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Every address a host name has. */
  resolve?: (host: string) => Promise<string[]>;
};

/** Why a page was not read, in words for the client. */
export class PageError extends Error {}

const MAX_BYTES = 3_000_000;
const MAX_REDIRECTS = 5;
const TIMEOUT = 15_000;

/** Sites that need signing in, or that do not allow programs to read them. */
const CLOSED = [
  "linkedin.com",
  "x.com",
  "twitter.com",
  "facebook.com",
  "instagram.com",
];

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  PRIVATE.addSubnet(net, bits, "ipv4");

/** Only 2000::/3 is public IPv6; inside it, leave out the ranges that wrap an IPv4 address. */
const PUBLIC_V6 = new BlockList();
PUBLIC_V6.addSubnet("2000::", 3, "ipv6");
const WRAPPED_V6 = new BlockList();
WRAPPED_V6.addSubnet("2001::", 32, "ipv6");
WRAPPED_V6.addSubnet("2001:db8::", 32, "ipv6");
WRAPPED_V6.addSubnet("2002::", 16, "ipv6");

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !PRIVATE.check(address, "ipv4");
  if (family === 6)
    return (
      PUBLIC_V6.check(address, "ipv6") && !WRAPPED_V6.check(address, "ipv6")
    );
  return false;
}

const within = (host: string, site: string) =>
  host === site || host.endsWith(`.${site}`);

function allowed(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PageError(`"${raw}" is not a web address`);
  }
  if (url.protocol === "http:") url.protocol = "https:";
  if (url.protocol !== "https:" || url.username || url.password || url.port)
    throw new PageError("Ambit reads only ordinary https pages");
  if (/@|%40/i.test(url.search))
    throw new PageError("that address has an email address in it");
  const closed = CLOSED.find((site) => within(url.hostname, site));
  if (closed)
    throw new PageError(
      `${closed} does not let programs read its pages. Keep the link, and look elsewhere`,
    );
  url.hash = "";
  return url;
}

async function body(response: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new PageError("the page is too large");
    }
    parts.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(parts));
}

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "-",
  mdash: "-",
  hellip: "...",
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
};

function decode(text: string): string {
  return text.replace(
    /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]+));/gi,
    (whole, hex?: string, dec?: string, name?: string) => {
      if (name) return NAMED[name.toLowerCase()] ?? whole;
      const code = hex ? Number.parseInt(hex, 16) : Number(dec);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    },
  );
}

const tidy = (text: string) =>
  decode(text)
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();

const BLOCKS =
  "p, div, li, ul, ol, h1, h2, h3, h4, h5, h6, br, tr, section, article, header, footer, main, time, dt, dd";

function fromHtml(html: string, base: string): Omit<Page, "url" | "digest"> {
  // Two passes: a removed element's text would still reach a text handler in the same one.
  const clean = new HTMLRewriter()
    .on("script, style, noscript, svg, template, iframe", {
      element: (e) => {
        e.remove();
      },
    })
    .transform(html);
  let title = "";
  let text = "";
  const links: { text: string; href: string }[] = [];
  new HTMLRewriter()
    .on("title", {
      text: (t) => {
        title += t.text;
      },
    })
    .on("a[href]", {
      element: (e) => {
        links.push({ text: "", href: e.getAttribute("href") ?? "" });
      },
      text: (t) => {
        const last = links.at(-1);
        if (last) last.text += t.text;
      },
    })
    .on(BLOCKS, {
      element: (e) => {
        text += "\n";
        if (e.canHaveContent && !e.selfClosing)
          e.onEndTag(() => {
            text += "\n";
          });
      },
    })
    .on("body", {
      text: (t) => {
        text += t.text;
      },
    })
    .transform(clean);
  const seen = new Set<string>();
  return {
    title: tidy(title) || null,
    text: tidy(text),
    links: links.flatMap((l) => {
      let url: URL;
      try {
        url = new URL(decode(l.href), base);
      } catch {
        return [];
      }
      url.hash = "";
      if (!/^https?:$/.test(url.protocol) || seen.has(url.href)) return [];
      seen.add(url.href);
      return [{ text: tidy(l.text).replaceAll("\n", " "), url: url.href }];
    }),
  };
}

/** A feed or plain text: its words, without the tags. */
function fromText(raw: string): Omit<Page, "url" | "digest"> {
  const text = raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]*>/g, "\n");
  return { title: null, text: tidy(text), links: [] };
}

export async function readPage(
  address: string,
  options: PageOptions = {},
): Promise<Page> {
  const get = options.fetch ?? ((url, init) => fetch(url, init));
  const resolve =
    options.resolve ??
    (async (host) => (await lookup(host, { all: true })).map((a) => a.address));
  let url = allowed(address.trim());
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host)
      ? [host]
      : await resolve(host).catch(() => {
          throw new PageError(`there is no site at ${host}`);
        });
    if (addresses.length === 0 || !addresses.every(isPublicAddress))
      throw new PageError(`${host} is not on the public web`);
    let response: Response;
    try {
      response = await get(url.href, {
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT),
        headers: {
          accept: "text/html, application/xhtml+xml, application/xml, text/*",
          "user-agent": "Ambit (personal contacts; github.com/jpr5/ambit)",
        },
      });
    } catch {
      throw new PageError(`${host} did not answer`);
    }
    const next = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && next) {
      await response.body?.cancel();
      url = allowed(new URL(next, url).href);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new PageError(`${host} answered ${response.status}`);
    }
    const type = response.headers.get("content-type") ?? "text/html";
    if (!/^(text\/|application\/([\w.-]+\+)?xml)/i.test(type)) {
      await response.body?.cancel();
      throw new PageError(`it is not a page of text (${type})`);
    }
    const raw = await body(response);
    const read = /html/i.test(type) ? fromHtml(raw, url.href) : fromText(raw);
    if (read.text === "")
      throw new PageError("it shows nothing without running its scripts");
    return {
      url: url.href,
      ...read,
      digest: new Bun.CryptoHasher("sha256").update(read.text).digest("hex"),
    };
  }
  throw new PageError("it redirects too many times");
}
