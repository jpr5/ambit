/**
 * The review inside a chat: the page Ambit hands out, in a sandboxed frame as a client shows it,
 * clicked in a real browser. The client here is a small stand-in for the chat; Ambit's server and
 * its database are real.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import type { Scope } from "@ambit/core";
import { createServer } from "@ambit/mcp";
import { AmbitStore, openSqlite } from "@ambit/store";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { type Browser, chromium, type Page } from "playwright";
import { inlineReview } from "../src";

const fixture = (path: string) =>
  Bun.file(new URL(`../../../fixtures/${path}`, import.meta.url)).text();
const SHOTS = process.env.AMBIT_SCREENSHOTS;
const URI = "ui://ambit/review";

/** What a chat does for a view: greets it, and passes its tool calls to the server. */
const CHAT = `<!doctype html><body><script>
addEventListener("message", async ({ data, source }) => {
  if (!data || data.jsonrpc !== "2.0" || data.id === undefined || !data.method) return;
  const answer = (result) => source.postMessage({ jsonrpc: "2.0", id: data.id, result }, "*");
  if (data.method === "ui/initialize")
    answer({ protocolVersion: data.params.protocolVersion, hostInfo: { name: "chat", version: "1" },
      hostCapabilities: { serverTools: {}, openLinks: {} }, hostContext: { theme: window.theme } });
  else if (data.method === "tools/call") answer(await window.callTool(data.params));
  else if (data.method === "ui/open-link") { window.opened(data.params.url); answer({}); }
  else answer({});
});
</script></body>`;

describe.skipIf(!existsSync(chromium.executablePath()) && !process.env.CI)(
  "the review inside a chat",
  () => {
    let store: AmbitStore;
    let scope: Scope;
    let client: Client;
    let browser: Browser;
    let html: string;

    beforeAll(async () => {
      store = await AmbitStore.open(openSqlite(":memory:"));
      scope = await store.localScope();
      for (const path of [
        "google/contacts-2024.csv",
        "linkedin/connections-full.csv",
      ])
        await store.importFile(scope, {
          label: path,
          text: await fixture(path),
        });
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await createServer(
        { store, scope, inlineReview },
        { name: "ambit", version: "0.0.0-test" },
      ).connect(serverSide);
      client = new Client({ name: "test", version: "1" });
      await client.connect(clientSide);
      const { contents } = await client.readResource({ uri: URI });
      const [page] = contents;
      expect(page?.mimeType).toBe("text/html;profile=mcp-app");
      html = page && "text" in page ? String(page.text) : "";
      browser = await chromium.launch();
    }, 30_000);
    afterAll(async () => {
      await browser?.close();
      await store?.close();
    });

    const find = async (name: string, value: string) => {
      const [person] = await store.searchPeople(scope, name);
      await store.addFact(scope, person?.id ?? "", {
        kind: "news",
        value,
        status: "captured",
        sourceKind: "research",
        sourceRef: "https://www.example.org/news",
      });
      return person?.id ?? "";
    };
    const statuses = async (id: string) =>
      Object.fromEntries(
        ((await store.getPerson(scope, id))?.facts ?? [])
          .filter((f) => f.source.kind === "research")
          .map((f) => [f.value, f.status]),
      );

    async function show(
      callTool: (p: {
        name: string;
        arguments?: Record<string, unknown>;
      }) => Promise<unknown>,
      theme = "light",
    ) {
      const opened: string[] = [];
      const page: Page = await browser.newPage({
        viewport: { width: 760, height: 640 },
      });
      await page.exposeFunction("callTool", callTool);
      await page.exposeFunction("opened", (url: string) => {
        opened.push(url);
      });
      await page.setContent(CHAT);
      await page.evaluate(
        ([text, look]) => {
          (window as unknown as { theme: string }).theme = look as string;
          const frame = document.createElement("iframe");
          frame.sandbox.add("allow-scripts");
          frame.style.cssText = "width:100%;height:600px;border:0";
          frame.srcdoc = text as string;
          document.body.append(frame);
        },
        [html, theme],
      );
      return { page, view: page.frameLocator("iframe"), opened };
    }
    const real = (p: { name: string; arguments?: Record<string, unknown> }) =>
      client.callTool(p);

    test("the client is told which tool has a view, and which are only for it", async () => {
      const { tools } = await client.listTools();
      const meta = (name: string) =>
        tools.find((t) => t.name === name)?._meta as
          | { ui?: { resourceUri?: string; visibility?: string[] } }
          | undefined;
      expect(meta("review_findings")?.ui?.resourceUri).toBe(URI);
      expect(meta("review_decide")?.ui?.visibility).toEqual(["app"]);
      expect(meta("get_person")).toBeUndefined();
      // The page loads nothing from anywhere else.
      expect(html).not.toMatch(/<(?:script|link)[^>]+(?:src|href)=/);
    });

    test("leave one out, confirm the rest, undo, and open a source, by clicking", async () => {
      const sam = await find("Sam Rivera", "Opened a workshop");
      await find("Sam Rivera", "Moved to Porto");
      const { page, view, opened } = await show(real);
      await view
        .getByRole("button", { name: "Remove news: Moved to Porto" })
        .click();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/inline.png` });
      await view.getByRole("link", { name: "example.org" }).first().click();
      await view
        .getByRole("button", { name: "Confirm all for Sam Rivera" })
        .click();
      await view.getByText("Confirmed 1 for Sam Rivera.").waitFor();
      expect(await statuses(sam)).toEqual({ "Opened a workshop": "confirmed" });
      expect(opened).toEqual(["https://www.example.org/news"]);
      await view
        .getByRole("button", { name: "Undo confirming Sam Rivera" })
        .click();
      await view
        .getByRole("button", { name: "Confirm all for Sam Rivera" })
        .waitFor();
      expect(await statuses(sam)).toEqual({ "Opened a workshop": "captured" });
      await page.close();
    }, 20_000);

    test("not now moves the person to the end, decides nothing, and can be undone", async () => {
      const ada = await find("Ada Park", "Won a prize");
      const order = async () =>
        (await store.peopleToReview(scope)).map((p) => p.person.id);
      const before = await order();
      const [first] = await store.peopleToReview(scope);
      const name = first?.person.name;
      const { page, view } = await show(real);
      await view.getByRole("button", { name: `Not now for ${name}` }).click();
      await view.getByText(`Not now: ${name}`).waitFor();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/inline-later.png` });
      expect((await order()).at(-1)).toBe(first?.person.id);
      expect(await statuses(ada)).toEqual({ "Won a prize": "captured" });
      await view
        .getByRole("button", { name: `Undo not now for ${name}` })
        .click();
      await view.getByRole("button", { name: `Not now for ${name}` }).waitFor();
      expect(await order()).toEqual(before);
      await page.close();
    }, 20_000);

    test("a click that could not be saved says so, and nothing looks decided", async () => {
      const { page, view } = await show(
        async (p) =>
          p.name === "review_decide"
            ? {
                isError: true,
                content: [{ type: "text", text: "database is locked" }],
              }
            : real(p),
        "dark",
      );
      await view
        .getByRole("button", { name: "Confirm all for Sam Rivera" })
        .click();
      await view.getByRole("alert").waitFor();
      expect(await view.getByRole("alert").textContent()).toContain(
        "Not saved: database is locked",
      );
      expect(await view.getByText(/^Confirmed/).count()).toBe(0);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/inline-dark.png` });
      await page.close();
    }, 20_000);

    test("the model cannot decide for the user, even where it sees every tool", async () => {
      const sam = (await store.searchPeople(scope, "Sam Rivera"))[0]?.id ?? "";
      const waiting = await store.peopleToReview(scope);
      const said = JSON.stringify(
        await client.callTool({ name: "review_findings" }),
      );
      const ticket = html.match(/ambit-ticket" content="([0-9a-f]+)"/)?.[1];
      expect(ticket).toHaveLength(64);
      expect(said).not.toContain(ticket ?? "none");
      const result = await client.callTool({
        name: "review_decide",
        arguments: {
          ticket: "guess",
          action: "confirm",
          fact_ids: waiting.flatMap((p) => p.items.map((i) => i.factId)),
        },
      });
      expect(result.isError).toBe(true);
      expect(Object.values(await statuses(sam))).toEqual(["captured"]);
    });
  },
);
