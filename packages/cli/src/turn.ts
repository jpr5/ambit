/**
 * One background sync at a time on a computer. An AI client may start several copies of Ambit; each
 * would read the same mail, and each would ask for the keychain.
 */
import { closeSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // Not allowed to signal it, so it is there.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Take the turn to sync a database, or null when another live process has it. A process that died
 * holding it loses it. Call the result to give the turn back.
 */
export function takeTurn(databasePath: string): (() => void) | null {
  const path = `${databasePath}.syncing`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const file = openSync(path, "wx");
      writeSync(file, String(process.pid));
      closeSync(file);
      return () => rmSync(path, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    let holder = Number.NaN;
    try {
      holder = Number(readFileSync(path, "utf8"));
    } catch {
      // Given back just now: try again.
      continue;
    }
    if (holder > 0 && holder !== process.pid && running(holder)) return null;
    rmSync(path, { force: true });
  }
  return null;
}
