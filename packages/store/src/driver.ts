/**
 * The smallest SQL interface the store needs, with two implementations: SQLite through `bun:sqlite`
 * for the local app, and Postgres through `Bun.SQL`.
 *
 * Every query the store writes runs on both: `?` placeholders (rewritten to `$1, $2...` for
 * Postgres), `BIGINT` for times, `INTEGER` 0 and 1 for flags, `ON CONFLICT ... DO NOTHING` and
 * `RETURNING`. A query must not contain a literal `?`.
 */
import { Database } from "bun:sqlite";
import { SQL } from "bun";

export type Dialect = "sqlite" | "postgres";

export interface SqlDriver {
  readonly dialect: Dialect;
  all<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T[]>;
  run(sql: string, params?: readonly unknown[]): Promise<void>;
  /** Several statements separated by semicolons, with no parameters: migrations. */
  exec(sql: string): Promise<void>;
  /** Runs `fn` in one transaction: all of it lands, or none. Not nestable. */
  transaction<T>(fn: (tx: SqlDriver) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

type SqliteParam = string | number | bigint | boolean | null | Uint8Array;

class SqliteDriver implements SqlDriver {
  readonly dialect = "sqlite";
  private inTransaction = false;

  constructor(private readonly db: Database) {}

  async all<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    return this.db.query(sql).all(...(params as SqliteParam[])) as T[];
  }

  async run(sql: string, params: readonly unknown[] = []): Promise<void> {
    this.db.query(sql).run(...(params as SqliteParam[]));
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async transaction<T>(fn: (tx: SqlDriver) => Promise<T>): Promise<T> {
    if (this.inTransaction) throw new Error("Transactions do not nest");
    this.inTransaction = true;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = await fn(this);
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

/** Open (or create) a SQLite database file. `:memory:` gives a throwaway one. */
export function openSqlite(path: string): SqlDriver {
  const db = new Database(path, { create: true, strict: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  // What is deleted is overwritten, not left readable in the file's free space.
  db.exec("PRAGMA secure_delete = ON");
  return new SqliteDriver(db);
}

/** `?` placeholders to Postgres's `$1, $2, ...`. */
export function toPostgresPlaceholders(sql: string): string {
  let n = 0;
  return sql.replace(/\?/g, () => `$${++n}`);
}

/** Postgres returns BIGINT columns as strings; turn the ones named in `bigintColumns` back into numbers. */
function bigintsToNumbers<T>(
  row: Record<string, unknown>,
  bigintColumns: ReadonlySet<string>,
): T {
  for (const key of Object.keys(row)) {
    const value = row[key];
    if (
      bigintColumns.has(key) &&
      (typeof value === "string" || typeof value === "bigint")
    ) {
      row[key] = Number(value);
    }
  }
  return row as T;
}

/** Columns the schema declares BIGINT. Kept here so the Postgres driver can read them as numbers. */
const BIGINT_COLUMNS: ReadonlySet<string> = new Set([
  "created_at",
  "updated_at",
  "imported_at",
  "removed_at",
  "split_at",
  "applied_at",
  "record_count",
  "version",
  "count",
  "at",
  "last_synced_at",
  "pinned_score",
]);

type BunSql = InstanceType<typeof SQL>;

class PostgresDriver implements SqlDriver {
  readonly dialect = "postgres";

  constructor(
    private readonly sql: BunSql,
    private readonly owner: boolean,
  ) {}

  async all<T>(query: string, params: readonly unknown[] = []): Promise<T[]> {
    const rows = (await this.sql.unsafe(toPostgresPlaceholders(query), [
      ...params,
    ])) as Record<string, unknown>[];
    return [...rows].map((row) =>
      bigintsToNumbers<T>({ ...row }, BIGINT_COLUMNS),
    );
  }

  async run(query: string, params: readonly unknown[] = []): Promise<void> {
    await this.sql.unsafe(toPostgresPlaceholders(query), [...params]);
  }

  async exec(statements: string): Promise<void> {
    await this.sql.unsafe(statements);
  }

  async transaction<T>(fn: (tx: SqlDriver) => Promise<T>): Promise<T> {
    if (!this.owner) throw new Error("Transactions do not nest");
    return (await this.sql.begin(async (tx) =>
      fn(new PostgresDriver(tx as BunSql, false)),
    )) as T;
  }

  async close(): Promise<void> {
    if (this.owner) await this.sql.close();
  }
}

/** Connect to Postgres, for example `postgres://user@localhost:5432/ambit`. */
export function openPostgres(url: string): SqlDriver {
  return new PostgresDriver(new SQL(url, { max: 4 }), true);
}
