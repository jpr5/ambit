/**
 * What every store test shares: the databases they run on, a repeatable clock, the fixtures.
 *
 * Postgres runs when AMBIT_TEST_POSTGRES_URL names an empty database the tests may wipe.
 */
import { AmbitStore, openPostgres, openSqlite, type SqlDriver } from "../src";

export const fixture = (path: string) =>
  Bun.file(new URL(`../../../fixtures/${path}`, import.meta.url)).text();

export const EVERY_FIXTURE = [
  "linkedin/connections-reduced.csv",
  "linkedin/connections-full.csv",
  "google/contacts-2024.csv",
  "google/contacts-legacy.csv",
  "vcard/apple-3.0.vcf",
  "vcard/contacts-4.0.vcf",
  "outlook/contacts.csv",
];

export type Driver = { name: string; open: () => Promise<SqlDriver> };

export const drivers: Driver[] = [
  { name: "SQLite", open: async () => openSqlite(":memory:") },
];
const postgresUrl = process.env.AMBIT_TEST_POSTGRES_URL;
if (postgresUrl) {
  drivers.push({
    name: "Postgres",
    open: async () => {
      const db = openPostgres(postgresUrl);
      await db.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
      return db;
    },
  });
}

/** A clock that moves forward a millisecond per call, so IDs and times are ordered and repeatable. */
export function steppingClock(start = Date.UTC(2026, 11, 18)) {
  let t = start;
  return () => t++;
}

export async function freshStore(driver: Driver) {
  const store = await AmbitStore.open(await driver.open(), {
    now: steppingClock(),
  });
  const scope = await store.localScope();
  return { store, scope };
}

export async function importAll(
  store: AmbitStore,
  scope: Awaited<ReturnType<AmbitStore["localScope"]>>,
) {
  for (const path of EVERY_FIXTURE) {
    await store.importFile(scope, { label: path, text: await fixture(path) });
  }
}
