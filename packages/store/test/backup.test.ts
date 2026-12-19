import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AmbitStore,
  backupDatabase,
  listBackups,
  openSqlite,
  restoreDatabase,
} from "../src";

const DAY = 86_400_000;
const card = (name: string, email: string) =>
  `BEGIN:VCARD\nVERSION:3.0\nFN:${name}\nEMAIL:${email}\nEND:VCARD\n`;

const dir = mkdtempSync(join(tmpdir(), "ambit-backup-"));
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

test("daily backups keep the newest seven, and a restore brings a day back", async () => {
  const path = join(dir, "ambit.db");
  const store = await AmbitStore.open(openSqlite(path));
  const scope = await store.localScope();
  await store.importFile(scope, {
    label: "one.vcf",
    text: card("Ada Park", "ada@example.com"),
  });

  const start = Date.UTC(2026, 11, 1);
  const first = backupDatabase(path, { now: start });
  for (let day = 1; day <= 8; day++)
    backupDatabase(path, { now: start + day * DAY });
  const backups = listBackups(path);
  expect(backups).toHaveLength(7);
  expect(backups[0]).toEndWith("ambit-2026-12-09.db");
  expect(existsSync(first.path)).toBe(false);

  // A change after the backups, then a restore of the newest backup, undoes the change.
  await store.importFile(scope, {
    label: "two.vcf",
    text: card("Sam Rivera", "sam@example.org"),
  });
  expect((await store.stats(scope)).people).toBe(2);
  await store.close();

  const { saved } = restoreDatabase(path, backups[0] ?? "");
  expect(saved).toBe(`${path}.before-restore`);
  const restored = await AmbitStore.open(openSqlite(path));
  expect((await restored.stats(await restored.localScope())).people).toBe(1);
  await restored.close();

  // And the restore itself can be undone.
  const undone = await AmbitStore.open(openSqlite(saved ?? ""));
  expect((await undone.stats(await undone.localScope())).people).toBe(2);
  await undone.close();
});
