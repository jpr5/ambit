/**
 * Daily backups of the local SQLite database: one file per day beside the database, the newest
 * seven kept.
 */
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { openSqlite } from "./driver";
import { AmbitStore } from "./store";

const NAME = /^ambit-(\d{4}-\d{2}-\d{2})\.db$/;

export function backupDirectory(databasePath: string): string {
  return join(dirname(databasePath), "backups");
}

/**
 * Write today's backup (replacing one already written today) and keep the newest `keep`. Uses SQLite's
 * `VACUUM INTO`, so the copy is consistent even while the database is in use.
 */
export function backupDatabase(
  databasePath: string,
  options: { now?: number; keep?: number } = {},
): { path: string; removed: string[] } {
  const directory = backupDirectory(databasePath);
  mkdirSync(directory, { recursive: true });
  const day = new Date(options.now ?? Date.now()).toISOString().slice(0, 10);
  const path = join(directory, `ambit-${day}.db`);
  if (existsSync(path)) rmSync(path);
  const db = new Database(databasePath, { readonly: true });
  try {
    db.query("VACUUM INTO ?").run(path);
  } finally {
    db.close();
  }
  const backups = readdirSync(directory)
    .filter((name) => NAME.test(name))
    .sort()
    .reverse();
  const removed = backups
    .slice(options.keep ?? 7)
    .map((name) => join(directory, name));
  for (const old of removed) rmSync(old);
  return { path, removed };
}

/** The backups that exist, newest first. */
export function listBackups(databasePath: string): string[] {
  const directory = backupDirectory(databasePath);
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => NAME.test(name))
    .sort()
    .reverse()
    .map((name) => join(directory, name));
}

/**
 * Put a backup in place of the database. The current database is first saved beside it as
 * `<name>.before-restore`, so a restore can be undone too.
 */
export function restoreDatabase(
  databasePath: string,
  backupPath: string,
): { saved: string | null } {
  if (!existsSync(backupPath)) throw new Error(`No backup at ${backupPath}`);
  let saved: string | null = null;
  if (existsSync(databasePath)) {
    saved = `${databasePath}.before-restore`;
    if (existsSync(saved)) rmSync(saved);
    const current = new Database(databasePath, { readonly: true });
    try {
      current.query("VACUUM INTO ?").run(saved);
    } finally {
      current.close();
    }
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(databasePath + suffix)) rmSync(databasePath + suffix);
  }
  const source = new Database(backupPath, { readonly: true });
  try {
    source.query("VACUUM INTO ?").run(databasePath);
  } finally {
    source.close();
  }
  return { saved };
}

/**
 * Remove people from every backup as well, so a restore does not bring them back. A backup keeps the
 * ids people had when it was made. Returns how many backups held any of them.
 */
export async function removeFromBackups(
  databasePath: string,
  personIds: readonly string[],
): Promise<number> {
  let changed = 0;
  for (const path of listBackups(databasePath)) {
    const db = openSqlite(path);
    try {
      const store = await AmbitStore.open(db);
      const scope = await store.localScope();
      let removed = 0;
      for (const id of personIds)
        if (await store.removePerson(scope, id)) removed++;
      if (removed > 0) changed++;
      // One file again, with nothing deleted left in it.
      await db.exec("VACUUM");
      await db.exec("PRAGMA journal_mode = DELETE");
    } finally {
      await db.close();
    }
    for (const suffix of ["-wal", "-shm"])
      rmSync(path + suffix, { force: true });
  }
  return changed;
}
