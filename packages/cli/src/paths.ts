/** Where the database lives on each operating system, unless AMBIT_DB or --db says otherwise. */
import { homedir } from "node:os";
import { join } from "node:path";

export function defaultDatabasePath(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (env.AMBIT_DB) return env.AMBIT_DB;
  if (platform === "darwin")
    return join(home, "Library", "Application Support", "Ambit", "ambit.db");
  if (platform === "win32") {
    return join(
      env.APPDATA ?? join(home, "AppData", "Roaming"),
      "Ambit",
      "ambit.db",
    );
  }
  return join(
    env.XDG_DATA_HOME ?? join(home, ".local", "share"),
    "ambit",
    "ambit.db",
  );
}
