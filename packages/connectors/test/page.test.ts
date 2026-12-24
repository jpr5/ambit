/**
 * Reading a page, with the network replaced by a table of answers: a test cannot serve https from a
 * public address. Everything after the answer is the real path.
 */
import { describe, expect, test } from "bun:test";
import { isPublicAddress, readPage } from "../src";

const HTML = { "content-type": "text/html; charset=utf-8" };
const HOME = `<!doctype html><html><head><title>Maya Chen &amp; friends</title>
<style>p { color: red }</style><script>var secret = "tracking";</script></head>
<body><h1>Maya Chen</h1><p>I lead product at <a href="https://harbor.example.org/team">Harbor Labs</a>.</p>
<p>Lisbon&nbsp;&#8212; and online.</p><a href="/blog#top">Blog</a><a href="mailto:maya@example.org">Mail</a>
<noscript>Turn on scripts</noscript></body></html>`;

function web(
  answers: Record<string, () => Response>,
  addresses: Record<string, string[]> = {},
) {
  const asked: string[] = [];
  return {
    asked,
    fetch: async (url: string) => {
      asked.push(url);
      return answers[url]?.() ?? new Response("no", { status: 404 });
    },
    resolve: async (host: string) => addresses[host] ?? ["93.184.216.34"],
  };
}

describe("reading a public page", () => {
  test("its title, words and links, without scripts and styles", async () => {
    const net = web({
      "https://maya.example.org/": () => new Response(HOME, { headers: HTML }),
    });
    const page = await readPage("http://maya.example.org/", net);
    expect(page.title).toBe("Maya Chen & friends");
    expect(page.text).toBe(
      "Maya Chen\nI lead product at Harbor Labs.\nLisbon \u2014 and online.\nBlogMail",
    );
    expect(page.links).toEqual([
      { text: "Harbor Labs", url: "https://harbor.example.org/team" },
      { text: "Blog", url: "https://maya.example.org/blog" },
    ]);
    const again = await readPage("https://maya.example.org/", net);
    expect(again.digest).toBe(page.digest);
  });

  test("a feed's words", async () => {
    const net = web({
      "https://maya.example.org/feed.xml": () =>
        new Response(
          "<rss><channel><item><title><![CDATA[Hiring designers]]></title></item></channel></rss>",
          { headers: { "content-type": "application/rss+xml" } },
        ),
    });
    expect(
      (await readPage("https://maya.example.org/feed.xml", net)).text,
    ).toBe("Hiring designers");
  });

  test("never the person's own network, by name, by number or by redirect", async () => {
    const net = web(
      {
        "https://hop.example.org/": () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://router.example.org/" },
          }),
      },
      { "router.example.org": ["93.184.216.34", "192.168.1.1"] },
    );
    for (const url of [
      "https://router.example.org/",
      "https://127.0.0.1/",
      "https://[::1]/",
      "https://[::ffff:10.0.0.1]/",
      "https://hop.example.org/",
    ])
      await expect(readPage(url, net)).rejects.toThrow(
        "is not on the public web",
      );
    expect(net.asked).toEqual(["https://hop.example.org/"]);
    expect(isPublicAddress("2606:4700::1111")).toBe(true);
    expect(isPublicAddress("fd00::1")).toBe(false);
    expect(isPublicAddress("172.32.0.1")).toBe(true);
    expect(isPublicAddress("172.31.0.1")).toBe(false);
  });

  test("not signed-in sites, odd addresses, or addresses carrying an email", async () => {
    const net = web({});
    await expect(
      readPage("https://www.linkedin.com/in/mayachen", net),
    ).rejects.toThrow("linkedin.com does not let programs");
    for (const url of [
      "file:///etc/hosts",
      "https://me:pw@example.org/",
      "https://example.org:8443/",
    ])
      await expect(readPage(url, net)).rejects.toThrow("ordinary https");
    await expect(
      readPage("https://example.org/?q=maya%40example.org", net),
    ).rejects.toThrow("email address");
    expect(net.asked).toEqual([]);
  });

  test("a page that is missing, is not text, or is empty says so", async () => {
    const net = web({
      "https://example.org/cv.pdf": () =>
        new Response("%PDF", {
          headers: { "content-type": "application/pdf" },
        }),
      "https://example.org/app": () =>
        new Response("<body><script>go()</script></body>", { headers: HTML }),
    });
    await expect(readPage("https://example.org/gone", net)).rejects.toThrow(
      "answered 404",
    );
    await expect(readPage("https://example.org/cv.pdf", net)).rejects.toThrow(
      "not a page of text",
    );
    await expect(readPage("https://example.org/app", net)).rejects.toThrow(
      "without running its scripts",
    );
  });
});
