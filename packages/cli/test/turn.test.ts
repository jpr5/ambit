/** Only one copy of Ambit syncs a database in the background, and a copy that died does not block it. */
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { takeTurn } from "../src/turn";

const dir = mkdtempSync(join(tmpdir(), "ambit-turn-"));
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

test("a live process keeps its turn; a dead one loses it; giving it back frees it", async () => {
  const db = join(dir, "ambit.db");
  const other = Bun.spawn(["bun", "-e", "await Bun.sleep(60_000)"]);
  writeFileSync(`${db}.syncing`, String(other.pid));
  expect(takeTurn(db)).toBeNull();

  other.kill();
  await other.exited;
  const done = takeTurn(db);
  expect(done).not.toBeNull();
  done?.();
  expect(existsSync(`${db}.syncing`)).toBe(false);
});
