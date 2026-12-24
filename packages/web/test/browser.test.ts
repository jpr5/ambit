/**
 * The local view in a real browser (Chromium, through Playwright): the page `ambit open` serves,
 * bundled by Bun, on a real database. Elements are found by role and name, as a person finds them.
 *
 * Needs Playwright's Chromium (`bunx playwright install chromium`). Skipped where it is missing,
 * except in CI, which installs it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import type { Scope } from "@ambit/core";
import { AmbitStore, openSqlite } from "@ambit/store";
import { type Browser, chromium, type Page } from "playwright";
import { type LocalView, startLocalView } from "../src";

const fixture = (path: string) =>
  Bun.file(new URL(`../../../fixtures/${path}`, import.meta.url)).text();
const haveBrowser = existsSync(chromium.executablePath());
const SHOTS = process.env.AMBIT_SCREENSHOTS;

describe.skipIf(!haveBrowser && !process.env.CI)(
  "the local view in a browser",
  () => {
    let store: AmbitStore;
    let scope: Scope;
    let view: LocalView;
    let browser: Browser;
    let page: Page;

    beforeAll(async () => {
      store = await AmbitStore.open(openSqlite(":memory:"));
      scope = await store.localScope();
      for (const path of [
        "google/contacts-2024.csv",
        "linkedin/connections-full.csv",
        "vcard/apple-3.0.vcf",
      ]) {
        await store.importFile(scope, {
          label: path,
          text: await fixture(path),
        });
      }
      const [ada] = await store.searchPeople(scope, "Ada Park");
      await store.addFact(scope, ada?.id ?? "", {
        kind: "preference",
        value: "Takes tea, no milk",
        status: "captured",
        sourceKind: "conversation",
        quote: "Ada only drinks tea",
      });
      view = startLocalView({ store, scope });
      browser = await chromium.launch();
      page = await browser.newPage();
      await page.goto(view.url);
    });

    afterAll(async () => {
      await browser?.close();
      await view?.stop();
    });

    const shot = async (name: string) => {
      if (SHOTS)
        await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
    };

    test("opens on the people list, and takes the token out of the address bar", async () => {
      await page.getByRole("link", { name: /Sam Rivera/ }).waitFor();
      expect(page.url()).not.toContain("token");
      expect(
        await page
          .getByRole("list", { name: "People" })
          .getByRole("listitem")
          .count(),
      ).toBe(5);
      await page.getByRole("link", { name: "To review (1)" }).waitFor();
      await shot("people");
    });

    test("search narrows the list as you type", async () => {
      await page.getByRole("searchbox", { name: "Search people" }).fill("park");
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[aria-label="People"] li').length === 1,
      );
      expect(
        await page.getByRole("list", { name: "People" }).textContent(),
      ).toContain("Ada Park");
      await page.getByRole("searchbox", { name: "Search people" }).fill("");
    });

    test("people chosen in the list are exported as CSV, and only them", async () => {
      await page.getByRole("checkbox", { name: "Select Ada Park" }).check();
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: "Export 1 as CSV" }).click(),
      ]);
      expect(download.suggestedFilename()).toBe("ambit-contacts.csv");
      const csv = await Bun.file(await download.path()).text();
      expect(csv).toContain("Ada Park");
      expect(csv).not.toContain("Sam Rivera");
      expect(
        await page
          .getByRole("checkbox", { name: "Select Ada Park" })
          .isChecked(),
      ).toBe(false);
    });

    test("a person's page shows research with its page, and who else knows them", async () => {
      const [ada] = await store.searchPeople(scope, "Ada Park");
      const [sam] = await store.searchPeople(scope, "Sam Rivera");
      await store.addFact(scope, sam?.id ?? "", {
        kind: "news",
        value: "Opened a second workshop",
        sourceKind: "research",
        sourceRef: "https://www.example.org/news",
        asOf: "2026-11",
      });
      await store.savePages(scope, sam?.id ?? "", [
        { kind: "site", url: "https://sam.example.org/" },
      ]);
      await store.linkPeople(scope, sam?.id ?? "", ada?.id ?? "", {
        how: "climb together",
        sourceKind: "conversation",
      });
      await page.getByRole("link", { name: /Sam Rivera/ }).click();
      await page.getByRole("heading", { name: "Sam Rivera" }).waitFor();
      expect(
        await page
          .getByRole("link", { name: "example.org", exact: true })
          .getAttribute("href"),
      ).toBe("https://www.example.org/news");
      const mutual = page.getByRole("list", { name: "Mutual contacts" });
      await mutual.waitFor();
      expect(await mutual.textContent()).toContain("Ada Park: climb together");
      await shot("mutual");
      await page
        .getByRole("button", { name: "They don't know Ada Park" })
        .click();
      await mutual.waitFor({ state: "detached" });
      await page
        .getByRole("button", {
          name: "Not their page: https://sam.example.org/",
        })
        .click();
      await page.getByRole("list", { name: "Pages" }).waitFor({
        state: "detached",
      });
      await page.goBack();
      await page.getByRole("list", { name: "People" }).waitFor();
    });

    test("a captured fact is removed from the person's page in one click, and leaves the review list", async () => {
      await page.getByRole("link", { name: /Ada Park/ }).click();
      await page.getByRole("heading", { name: "Ada Park" }).waitFor();
      await shot("person");
      await page
        .getByRole("button", { name: "Remove preference: Takes tea, no milk" })
        .click();
      await page
        .getByRole("button", { name: "Remove preference: Takes tea, no milk" })
        .waitFor({ state: "detached" });
      await page.getByRole("link", { name: "To review", exact: true }).click();
      await page.getByText("Nothing to review.").waitFor();
      // Removed for good: saying it again in a conversation does not bring it back.
      const [ada] = await store.searchPeople(scope, "Ada Park");
      const again = await store.addFact(scope, ada?.id ?? "", {
        kind: "preference",
        value: "takes tea, no milk",
        status: "captured",
        sourceKind: "conversation",
      });
      expect(again.status).toBe("removed_before");
    });

    test("on the review list: remove, undo, then confirm", async () => {
      const [sam] = await store.searchPeople(scope, "Sam Rivera");
      await store.addFact(scope, sam?.id ?? "", {
        kind: "location",
        value: "Moving to Lisbon",
        status: "captured",
        sourceKind: "conversation",
        quote: "Sam is moving to Lisbon in March",
      });
      await page.goto(`${view.url.split("#")[0]}review`);
      const remove = page.getByRole("button", {
        name: "Remove location: Moving to Lisbon",
      });
      await remove.waitFor();
      await page.getByText('From "Sam is moving to Lisbon in March"').waitFor();
      await shot("review");
      await remove.click();
      await page.getByRole("button", { name: "Undo" }).click();
      await page
        .getByRole("button", { name: "Confirm location: Moving to Lisbon" })
        .click();
      await page.getByText("Nothing to review.").waitFor();
      const facts = (await store.getPerson(scope, sam?.id ?? ""))?.facts ?? [];
      expect(facts.find((f) => f.value === "Moving to Lisbon")?.status).toBe(
        "confirmed",
      );
    });

    test("tags are added and taken off on the person's page", async () => {
      await page.getByRole("link", { name: /^People/ }).click();
      await page.getByRole("link", { name: /Sam Rivera/ }).click();
      await page.getByRole("textbox", { name: "New tag" }).fill("Investor");
      await page.getByRole("button", { name: "Add" }).click();
      await page.getByRole("button", { name: "Remove tag Investor" }).click();
      await page
        .getByRole("button", { name: "Remove tag Investor" })
        .waitFor({ state: "detached" });
      expect(await store.tags(scope)).toEqual([]);
    });

    test("the API refuses a call without the launch's token, even from the page's own origin", async () => {
      const status = await page.evaluate(
        async () => (await fetch("/api/summary")).status,
      );
      expect(status).toBe(401);
    });
  },
);
