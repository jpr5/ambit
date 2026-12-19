/**
 * Ambit's database. It carries out the plans `@ambit/core` makes, and answers questions about the
 * people in it.
 *
 * Every method takes a {@link Scope}: whose network it reads or changes. Every query filters on it.
 */
import {
  type Clock,
  type ContactRecord,
  domainCompanyKey,
  type FactKind,
  factKey,
  type ImportPlan,
  isMoreSpecificDate,
  type MatchReason,
  nameKey,
  normalizeFactValue,
  type PeopleIndex,
  planImport,
  type RandomBytes,
  type Scope,
  type StrongIdentifierKind,
  companyKey as toCompanyKey,
  uuidv7Generator,
  workDomain,
} from "@ambit/core";
import { type ContactFileFormat, importContactFile } from "@ambit/importers";
import type { SqlDriver } from "./driver";
import { MIGRATIONS } from "./migrations";

export type StoreOptions = { now?: Clock; random?: RandomBytes };

export type FactStatus = "confirmed" | "captured" | "suggested" | "removed";
export type FactSourceKind = "import" | "conversation" | "manual";

export type PersonSummary = {
  id: string;
  name: string | null;
  /** "Title at Company" for their first role, or their first company, or null. */
  headline: string | null;
  email: string | null;
};

export type PersonView = {
  id: string;
  name: string | null;
  identifiers: { kind: string; value: string; raw: string }[];
  roles: { company: string; title: string | null }[];
  facts: {
    id: string;
    kind: FactKind;
    value: string;
    status: FactStatus;
    source: { kind: FactSourceKind; ref: string | null };
    quote: string | null;
    createdAt: number;
  }[];
  appearances: {
    source: string;
    format: string;
    ref: string;
    matchedBy: MatchReason | null;
    knownSince: string | null;
  }[];
  merges: { id: string; mergedPersonId: string; reason: MatchReason | { by: "by_hand" }; createdAt: number }[];
  createdAt: number;
  updatedAt: number;
};

export type ImportReport =
  | { status: "already_imported"; sourceId: string; label: string; importedAt: number }
  | {
      status: "imported";
      sourceId: string;
      format: ContactFileFormat;
      records: number;
      created: number;
      updated: number;
      merged: number;
      skipped: number;
      /** Records that fit several people equally; a new person was made, and these are the lookalikes. */
      lookalikes: { sourceRef: string; personId: string; lookalikeIds: string[] }[];
      warnings: string[];
    };

export type AddFactResult =
  | { status: "added"; factId: string }
  | { status: "exists"; factId: string }
  | { status: "removed_before"; factId: string }
  | { status: "invalid" };

type Row = Record<string, unknown>;

function parseJson<T>(text: unknown): T | null {
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** Escape LIKE's wildcards so a search for "100%" means the text "100%". */
function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export class AmbitStore {
  private readonly now: Clock;
  private readonly random: RandomBytes;
  private readonly nextId: () => string;

  private constructor(
    readonly db: SqlDriver,
    options: StoreOptions,
  ) {
    this.now = options.now ?? Date.now;
    this.random =
      options.random ??
      ((bytes) => {
        crypto.getRandomValues(bytes as Uint8Array<ArrayBuffer>);
        return bytes;
      });
    this.nextId = uuidv7Generator(this.now, this.random);
  }

  /** Open a store on a driver, bringing its schema up to date. */
  static async open(db: SqlDriver, options: StoreOptions = {}): Promise<AmbitStore> {
    const store = new AmbitStore(db, options);
    await store.migrate();
    return store;
  }

  private id(): string {
    return this.nextId();
  }

  private async migrate(): Promise<void> {
    await this.db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version BIGINT PRIMARY KEY, name TEXT NOT NULL, applied_at BIGINT NOT NULL)",
    );
    const applied = new Set(
      (await this.db.all<{ version: number }>("SELECT version FROM schema_migrations")).map((r) =>
        Number(r.version),
      ),
    );
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      await this.db.transaction(async (tx) => {
        await tx.exec(migration.sql);
        await tx.run("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)", [
          migration.version,
          migration.name,
          this.now(),
        ]);
      });
    }
  }

  /**
   * The scope of the local app: one tenant and one person, made on first use. A host with many
   * people makes its own tenants and users and passes their IDs instead.
   */
  async localScope(): Promise<Scope> {
    const existing = await this.db.all<{ id: string; tenant_id: string }>(
      "SELECT id, tenant_id FROM users ORDER BY created_at, id LIMIT 1",
    );
    const user = existing[0];
    if (user) return { tenantId: user.tenant_id, ownerId: user.id };
    const tenantId = this.id();
    const ownerId = this.id();
    await this.db.transaction(async (tx) => {
      await tx.run("INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)", [
        tenantId,
        "local",
        this.now(),
      ]);
      await tx.run("INSERT INTO users (id, tenant_id, name, created_at) VALUES (?, ?, ?, ?)", [
        ownerId,
        tenantId,
        "me",
        this.now(),
      ]);
    });
    return { tenantId, ownerId };
  }

  /** Make a tenant and a user in it, for hosts with many people. */
  async createScope(tenantName: string, userName: string): Promise<Scope> {
    const tenantId = this.id();
    const ownerId = this.id();
    await this.db.transaction(async (tx) => {
      await tx.run("INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)", [
        tenantId,
        tenantName,
        this.now(),
      ]);
      await tx.run("INSERT INTO users (id, tenant_id, name, created_at) VALUES (?, ?, ?, ?)", [
        ownerId,
        tenantId,
        userName,
        this.now(),
      ]);
    });
    return { tenantId, ownerId };
  }

  private async event(
    tx: SqlDriver,
    scope: Scope,
    kind: string,
    subjectId: string | null,
    data: unknown,
  ): Promise<void> {
    await tx.run(
      "INSERT INTO events (id, tenant_id, owner_id, kind, subject_id, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [this.id(), scope.tenantId, scope.ownerId, kind, subjectId, JSON.stringify(data), this.now()],
    );
  }

  /** What the matching rules ask, answered from this scope's live people. */
  index(scope: Scope, tx: SqlDriver = this.db): PeopleIndex {
    const s = [scope.tenantId, scope.ownerId];
    const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
    return {
      withIdentifier: async (kind: StrongIdentifierKind, value: string) =>
        ids(
          await tx.all(
            "SELECT person_id AS id FROM identifiers WHERE tenant_id = ? AND owner_id = ? AND kind = ? AND value = ?",
            [...s, kind, value],
          ),
        ),
      withNameAt: async (name: string, company: string) =>
        ids(
          await tx.all(
            `SELECT p.id FROM people p
             WHERE p.tenant_id = ? AND p.owner_id = ? AND p.merged_into IS NULL AND p.name_key = ?
               AND (EXISTS (SELECT 1 FROM roles r JOIN companies c ON c.id = r.company_id
                            WHERE r.person_id = p.id AND c.key = ?)
                 OR EXISTS (SELECT 1 FROM identifiers i
                            WHERE i.person_id = p.id AND i.kind = 'email' AND i.company_key = ?))
             ORDER BY p.created_at, p.id`,
            [...s, name, company, company],
          ),
        ),
      withNameAndPhone: async (name: string, phone: string) =>
        ids(
          await tx.all(
            `SELECT p.id FROM people p JOIN identifiers i ON i.person_id = p.id
             WHERE p.tenant_id = ? AND p.owner_id = ? AND p.merged_into IS NULL AND p.name_key = ?
               AND i.kind = 'phone' AND i.value = ?
             ORDER BY p.created_at, p.id`,
            [...s, name, phone],
          ),
        ),
    };
  }

  /** Import a contact file of any supported format. Importing the same file again changes nothing. */
  async importFile(scope: Scope, file: { label: string; text: string }): Promise<ImportReport> {
    const hash = new Bun.CryptoHasher("sha256").update(file.text).digest("hex");
    const [seen] = await this.db.all<{ id: string; label: string; imported_at: number }>(
      "SELECT id, label, imported_at FROM sources WHERE tenant_id = ? AND owner_id = ? AND content_hash = ?",
      [scope.tenantId, scope.ownerId, hash],
    );
    if (seen) {
      return {
        status: "already_imported",
        sourceId: seen.id,
        label: seen.label,
        importedAt: seen.imported_at,
      };
    }
    const parsed = importContactFile(file.text);
    const sourceId = this.id();
    return this.db.transaction(async (tx) => {
      await tx.run(
        "INSERT INTO sources (id, tenant_id, owner_id, kind, format, label, content_hash, record_count, imported_at) VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?)",
        [
          sourceId,
          scope.tenantId,
          scope.ownerId,
          parsed.format,
          file.label,
          hash,
          parsed.records.length,
          this.now(),
        ],
      );
      const report = {
        status: "imported" as const,
        sourceId,
        format: parsed.format,
        records: parsed.records.length,
        created: 0,
        updated: 0,
        merged: 0,
        skipped: 0,
        lookalikes: [] as { sourceRef: string; personId: string; lookalikeIds: string[] }[],
        warnings: [...parsed.warnings],
      };
      const index = this.index(scope, tx);
      for (const record of parsed.records) {
        const plan = await planImport(index, record);
        if (plan.action === "skip") {
          report.skipped++;
          continue;
        }
        const personId = await this.applyPlan(tx, scope, plan, record, sourceId);
        if (plan.action === "create") {
          report.created++;
          if (plan.lookalikes.length > 0) {
            report.lookalikes.push({
              sourceRef: record.sourceRef,
              personId,
              lookalikeIds: plan.lookalikes,
            });
          }
        } else {
          report.updated++;
          report.merged += plan.merges.length;
        }
      }
      await this.event(tx, scope, "import", sourceId, {
        label: file.label,
        format: parsed.format,
        created: report.created,
        updated: report.updated,
        merged: report.merged,
        skipped: report.skipped,
      });
      return report;
    });
  }

  /** Carry out one plan for one record. Returns the person the record now belongs to. */
  private async applyPlan(
    tx: SqlDriver,
    scope: Scope,
    plan: Exclude<ImportPlan, { action: "skip" }>,
    record: ContactRecord,
    sourceId: string,
  ): Promise<string> {
    const s = [scope.tenantId, scope.ownerId];
    const now = this.now();
    let personId: string;
    let matchedBy: MatchReason | null = null;
    if (plan.action === "create") {
      personId = this.id();
      await tx.run(
        "INSERT INTO people (id, tenant_id, owner_id, display_name, name_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [personId, ...s, record.displayName, plan.keys.nameKey, now, now],
      );
      await this.event(tx, scope, "person_created", personId, { sourceId, ref: record.sourceRef });
    } else {
      personId = plan.personId;
      matchedBy = plan.matchedBy;
      for (const merge of plan.merges) {
        await this.mergeInto(tx, scope, personId, merge.personId, merge.matchedBy);
      }
      await tx.run(
        `UPDATE people SET display_name = COALESCE(display_name, ?), name_key = COALESCE(name_key, ?), updated_at = ?
         WHERE id = ? AND tenant_id = ? AND owner_id = ?`,
        [record.displayName, plan.keys.nameKey, now, personId, ...s],
      );
    }

    // Identifiers: the record's raw text beside the key it matched on. An identifier already held by
    // someone stays with them (a shared phone line, say).
    for (const id of plan.keys.identifiers) {
      const domain = id.kind === "email" ? workDomain(id.value) : null;
      await tx.run(
        `INSERT INTO identifiers (id, tenant_id, owner_id, person_id, origin_person_id, kind, value, raw, company_key, source_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, owner_id, kind, value) DO NOTHING`,
        [
          this.id(),
          ...s,
          personId,
          personId,
          id.kind,
          id.value,
          rawFor(record, id.kind, id.value),
          domain ? domainCompanyKey(domain) : null,
          sourceId,
          now,
        ],
      );
    }

    for (const role of record.roles) {
      const companyId = await this.companyId(tx, scope, role.company);
      if (!companyId) continue;
      await tx.run(
        `INSERT INTO roles (id, tenant_id, owner_id, person_id, origin_person_id, company_id, title, source_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, owner_id, origin_person_id, company_id, title) DO NOTHING`,
        [this.id(), ...s, personId, personId, companyId, role.title ?? "", sourceId, now],
      );
    }

    const facts = [...record.facts];
    if (record.note) facts.push({ kind: "note", value: record.note });
    for (const fact of facts) {
      await this.insertFact(tx, scope, personId, {
        kind: fact.kind,
        value: fact.value,
        status: "confirmed",
        sourceKind: "import",
        sourceRef: `${sourceId}#${record.sourceRef}`,
        quote: null,
      });
    }

    await tx.run(
      `INSERT INTO appearances (id, tenant_id, owner_id, person_id, origin_person_id, source_id, source_ref, matched_by, known_since, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        this.id(),
        ...s,
        personId,
        personId,
        sourceId,
        record.sourceRef,
        matchedBy ? JSON.stringify(matchedBy) : null,
        record.knownSince,
        now,
      ],
    );
    return personId;
  }

  private async companyId(tx: SqlDriver, scope: Scope, name: string): Promise<string | null> {
    const key = toCompanyKey(name);
    if (key === "") return null;
    await tx.run(
      "INSERT INTO companies (id, tenant_id, owner_id, name, key, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, owner_id, key) DO NOTHING",
      [this.id(), scope.tenantId, scope.ownerId, name.trim(), key, this.now()],
    );
    const [row] = await tx.all<{ id: string }>(
      "SELECT id FROM companies WHERE tenant_id = ? AND owner_id = ? AND key = ?",
      [scope.tenantId, scope.ownerId, key],
    );
    return row?.id ?? null;
  }

  /** Move everything of `mergedId` onto `keptId`, and record why. */
  private async mergeInto(
    tx: SqlDriver,
    scope: Scope,
    keptId: string,
    mergedId: string,
    reason: MatchReason | { by: "by_hand" },
  ): Promise<string> {
    const s = [scope.tenantId, scope.ownerId];
    for (const table of ["identifiers", "roles", "facts", "appearances"]) {
      await tx.run(`UPDATE ${table} SET person_id = ? WHERE person_id = ? AND tenant_id = ? AND owner_id = ?`, [
        keptId,
        mergedId,
        ...s,
      ]);
    }
    await tx.run(
      "UPDATE people SET merged_into = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND owner_id = ?",
      [keptId, this.now(), mergedId, ...s],
    );
    // People merged into the merged person earlier now point at the kept one directly.
    await tx.run(
      "UPDATE people SET merged_into = ? WHERE merged_into = ? AND tenant_id = ? AND owner_id = ?",
      [keptId, mergedId, ...s],
    );
    const mergeId = this.id();
    await tx.run(
      "INSERT INTO merges (id, tenant_id, owner_id, kept_person_id, merged_person_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [mergeId, ...s, keptId, mergedId, JSON.stringify(reason), this.now()],
    );
    await this.event(tx, scope, "merged", keptId, { mergeId, mergedId, reason });
    return mergeId;
  }

  /** Merge two people by hand. Returns the merge, which {@link split} undoes. */
  async merge(scope: Scope, keepId: string, absorbId: string): Promise<string> {
    if (keepId === absorbId) throw new Error("A person cannot be merged into themselves");
    return this.db.transaction(async (tx) => {
      for (const id of [keepId, absorbId]) {
        const [row] = await tx.all<{ merged_into: string | null }>(
          "SELECT merged_into FROM people WHERE id = ? AND tenant_id = ? AND owner_id = ?",
          [id, scope.tenantId, scope.ownerId],
        );
        if (!row) throw new Error(`No person ${id}`);
        if (row.merged_into) throw new Error(`${id} was already merged into ${row.merged_into}`);
      }
      return this.mergeInto(tx, scope, keepId, absorbId, { by: "by_hand" });
    });
  }

  /**
   * Undo a merge: the merged person, and everyone merged into them before, get back everything that
   * was first recorded for them.
   */
  async split(scope: Scope, mergeId: string): Promise<void> {
    const s = [scope.tenantId, scope.ownerId];
    await this.db.transaction(async (tx) => {
      const [merge] = await tx.all<{
        kept_person_id: string;
        merged_person_id: string;
        split_at: number | null;
      }>(
        "SELECT kept_person_id, merged_person_id, split_at FROM merges WHERE id = ? AND tenant_id = ? AND owner_id = ?",
        [mergeId, ...s],
      );
      if (!merge) throw new Error(`No merge ${mergeId}`);
      if (merge.split_at !== null) throw new Error(`Merge ${mergeId} was already split`);
      // Everyone whose rows came along with the merged person: them, and those merged into them
      // before this merge, transitively, not counting merges already split.
      const group = new Set([merge.merged_person_id]);
      const earlier = await tx.all<{ kept_person_id: string; merged_person_id: string }>(
        "SELECT kept_person_id, merged_person_id FROM merges WHERE tenant_id = ? AND owner_id = ? AND split_at IS NULL AND id <> ?",
        [...s, mergeId],
      );
      let grew = true;
      while (grew) {
        grew = false;
        for (const m of earlier) {
          if (group.has(m.kept_person_id) && !group.has(m.merged_person_id)) {
            group.add(m.merged_person_id);
            grew = true;
          }
        }
      }
      const members = [...group];
      const marks = members.map(() => "?").join(", ");
      for (const table of ["identifiers", "roles", "facts", "appearances"]) {
        await tx.run(
          `UPDATE ${table} SET person_id = ? WHERE person_id = ? AND origin_person_id IN (${marks}) AND tenant_id = ? AND owner_id = ?`,
          [merge.merged_person_id, merge.kept_person_id, ...members, ...s],
        );
      }
      await tx.run(
        "UPDATE people SET merged_into = NULL, updated_at = ? WHERE id = ? AND tenant_id = ? AND owner_id = ?",
        [this.now(), merge.merged_person_id, ...s],
      );
      const others = members.filter((id) => id !== merge.merged_person_id);
      if (others.length > 0) {
        await tx.run(
          `UPDATE people SET merged_into = ? WHERE id IN (${others.map(() => "?").join(", ")}) AND tenant_id = ? AND owner_id = ?`,
          [merge.merged_person_id, ...others, ...s],
        );
      }
      await tx.run("UPDATE merges SET split_at = ? WHERE id = ?", [this.now(), mergeId]);
      await this.event(tx, scope, "split", merge.kept_person_id, {
        mergeId,
        restored: merge.merged_person_id,
      });
    });
  }

  private async insertFact(
    tx: SqlDriver,
    scope: Scope,
    personId: string,
    fact: {
      kind: FactKind;
      value: string;
      status: FactStatus;
      sourceKind: FactSourceKind;
      sourceRef: string | null;
      quote: string | null;
    },
  ): Promise<AddFactResult> {
    const value = normalizeFactValue(fact.kind, fact.value);
    const key = factKey(fact.kind, fact.value);
    if (value === null || key === null) return { status: "invalid" };
    // The same fact, on this person or anyone merged into them, removed or not.
    const [existing] = await tx.all<{ id: string; status: FactStatus; value: string }>(
      "SELECT id, status, value FROM facts WHERE person_id = ? AND key = ? AND tenant_id = ? AND owner_id = ? ORDER BY created_at, id LIMIT 1",
      [personId, key, scope.tenantId, scope.ownerId],
    );
    if (existing) {
      if (existing.status === "removed") return { status: "removed_before", factId: existing.id };
      // The same birthday, now with its year: keep the fuller date.
      if (isMoreSpecificDate(existing.value, value)) {
        await tx.run("UPDATE facts SET value = ? WHERE id = ?", [value, existing.id]);
      }
      return { status: "exists", factId: existing.id };
    }
    const id = this.id();
    await tx.run(
      `INSERT INTO facts (id, tenant_id, owner_id, person_id, origin_person_id, kind, value, key, status, source_kind, source_ref, quote, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        scope.tenantId,
        scope.ownerId,
        personId,
        personId,
        fact.kind,
        value,
        key,
        fact.status,
        fact.sourceKind,
        fact.sourceRef,
        fact.quote,
        this.now(),
      ],
    );
    return { status: "added", factId: id };
  }

  /**
   * Add a fact about a person. A fact removed before is not added again, from any source: removing
   * is final until the person adds it back by hand with {@link restoreFact}.
   */
  async addFact(
    scope: Scope,
    personId: string,
    fact: {
      kind: FactKind;
      value: string;
      status?: Exclude<FactStatus, "removed">;
      sourceKind: FactSourceKind;
      sourceRef?: string | null;
      quote?: string | null;
    },
  ): Promise<AddFactResult> {
    return this.db.transaction(async (tx) => {
      const live = await this.resolvePersonId(tx, scope, personId);
      if (!live) throw new Error(`No person ${personId}`);
      const result = await this.insertFact(tx, scope, live, {
        kind: fact.kind,
        value: fact.value,
        status: fact.status ?? "confirmed",
        sourceKind: fact.sourceKind,
        sourceRef: fact.sourceRef ?? null,
        quote: fact.quote ?? null,
      });
      if (result.status === "added") {
        await this.event(tx, scope, "fact_added", live, { factId: result.factId, kind: fact.kind });
      }
      return result;
    });
  }

  private async setFactStatus(scope: Scope, factId: string, status: FactStatus): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [fact] = await tx.all<{ person_id: string }>(
        "SELECT person_id FROM facts WHERE id = ? AND tenant_id = ? AND owner_id = ?",
        [factId, scope.tenantId, scope.ownerId],
      );
      if (!fact) return false;
      await tx.run("UPDATE facts SET status = ?, removed_at = ? WHERE id = ?", [
        status,
        status === "removed" ? this.now() : null,
        factId,
      ]);
      await this.event(tx, scope, `fact_${status}`, fact.person_id, { factId });
      return true;
    });
  }

  /** Remove a fact. It stays removed: the same fact is never added again by an import or a capture. */
  removeFact(scope: Scope, factId: string): Promise<boolean> {
    return this.setFactStatus(scope, factId, "removed");
  }

  /** Keep a captured or suggested fact: the person has checked it. */
  confirmFact(scope: Scope, factId: string): Promise<boolean> {
    return this.setFactStatus(scope, factId, "confirmed");
  }

  /** Bring back a removed fact, by the person's own choice. */
  restoreFact(scope: Scope, factId: string): Promise<boolean> {
    return this.setFactStatus(scope, factId, "confirmed");
  }

  /** The person an ID names now: themselves, or whoever they were merged into. */
  private async resolvePersonId(tx: SqlDriver, scope: Scope, personId: string): Promise<string | null> {
    const [row] = await tx.all<{ id: string; merged_into: string | null }>(
      "SELECT id, merged_into FROM people WHERE id = ? AND tenant_id = ? AND owner_id = ?",
      [personId, scope.tenantId, scope.ownerId],
    );
    if (!row) return null;
    return row.merged_into ?? row.id;
  }

  private async summaries(scope: Scope, ids: string[]): Promise<PersonSummary[]> {
    if (ids.length === 0) return [];
    const marks = ids.map(() => "?").join(", ");
    const s = [scope.tenantId, scope.ownerId];
    const people = await this.db.all<{ id: string; display_name: string | null }>(
      `SELECT id, display_name FROM people WHERE id IN (${marks}) AND tenant_id = ? AND owner_id = ?`,
      [...ids, ...s],
    );
    const roles = await this.db.all<{ person_id: string; name: string; title: string }>(
      `SELECT r.person_id, c.name, r.title FROM roles r JOIN companies c ON c.id = r.company_id
       WHERE r.person_id IN (${marks}) AND r.tenant_id = ? AND r.owner_id = ? ORDER BY r.created_at, r.id`,
      [...ids, ...s],
    );
    const emails = await this.db.all<{ person_id: string; value: string }>(
      `SELECT person_id, value FROM identifiers WHERE person_id IN (${marks}) AND kind = 'email' AND tenant_id = ? AND owner_id = ? ORDER BY created_at, id`,
      [...ids, ...s],
    );
    const byId = new Map(people.map((p) => [p.id, p]));
    return ids.flatMap((id) => {
      const person = byId.get(id);
      if (!person) return [];
      const role = roles.find((r) => r.person_id === id);
      return [
        {
          id,
          name: person.display_name,
          headline: role ? (role.title ? `${role.title} at ${role.name}` : role.name) : null,
          email: emails.find((e) => e.person_id === id)?.value ?? null,
        },
      ];
    });
  }

  /** Search people by name, email, phone, LinkedIn profile or company. */
  async searchPeople(scope: Scope, query: string, limit = 20): Promise<PersonSummary[]> {
    const text = query.trim();
    const s = [scope.tenantId, scope.ownerId];
    if (text === "") {
      const rows = await this.db.all<{ id: string }>(
        "SELECT id FROM people WHERE tenant_id = ? AND owner_id = ? AND merged_into IS NULL ORDER BY display_name, id LIMIT ?",
        [...s, limit],
      );
      return this.summaries(
        scope,
        rows.map((r) => r.id),
      );
    }
    const name = likePattern(nameKey(text));
    const raw = likePattern(text.toLowerCase());
    const company = likePattern(toCompanyKey(text));
    const rows = await this.db.all<{ id: string }>(
      `SELECT p.id FROM people p
       WHERE p.tenant_id = ? AND p.owner_id = ? AND p.merged_into IS NULL AND (
         p.name_key LIKE ? ESCAPE '\\'
         OR EXISTS (SELECT 1 FROM identifiers i WHERE i.person_id = p.id AND i.value LIKE ? ESCAPE '\\')
         OR EXISTS (SELECT 1 FROM roles r JOIN companies c ON c.id = r.company_id
                    WHERE r.person_id = p.id AND c.key LIKE ? ESCAPE '\\'))
       ORDER BY p.display_name, p.id LIMIT ?`,
      [...s, name, raw, company, limit],
    );
    return this.summaries(
      scope,
      rows.map((r) => r.id),
    );
  }

  /** People who work, or worked, at a company: by role, or by a work email at its domain. */
  async peopleAt(scope: Scope, company: string, limit = 50): Promise<PersonSummary[]> {
    const key = toCompanyKey(company);
    if (key === "") return [];
    const rows = await this.db.all<{ id: string }>(
      `SELECT p.id FROM people p
       WHERE p.tenant_id = ? AND p.owner_id = ? AND p.merged_into IS NULL AND (
         EXISTS (SELECT 1 FROM roles r JOIN companies c ON c.id = r.company_id
                 WHERE r.person_id = p.id AND c.key = ?)
         OR EXISTS (SELECT 1 FROM identifiers i WHERE i.person_id = p.id AND i.company_key = ?))
       ORDER BY p.display_name, p.id LIMIT ?`,
      [scope.tenantId, scope.ownerId, key, key, limit],
    );
    return this.summaries(
      scope,
      rows.map((r) => r.id),
    );
  }

  /** Everything known about one person. An ID merged away leads to the person it was merged into. */
  async getPerson(scope: Scope, personId: string): Promise<PersonView | null> {
    const id = await this.resolvePersonId(this.db, scope, personId);
    if (!id) return null;
    const s = [scope.tenantId, scope.ownerId];
    const [person] = await this.db.all<{
      id: string;
      display_name: string | null;
      created_at: number;
      updated_at: number;
    }>(
      "SELECT id, display_name, created_at, updated_at FROM people WHERE id = ? AND tenant_id = ? AND owner_id = ?",
      [id, ...s],
    );
    if (!person) return null;
    const identifiers = await this.db.all<{ kind: string; value: string; raw: string }>(
      "SELECT kind, value, raw FROM identifiers WHERE person_id = ? AND tenant_id = ? AND owner_id = ? ORDER BY created_at, id",
      [id, ...s],
    );
    const roles = await this.db.all<{ name: string; title: string }>(
      `SELECT c.name, r.title FROM roles r JOIN companies c ON c.id = r.company_id
       WHERE r.person_id = ? AND r.tenant_id = ? AND r.owner_id = ? ORDER BY r.created_at, r.id`,
      [id, ...s],
    );
    const facts = await this.db.all<Row>(
      `SELECT id, kind, value, status, source_kind, source_ref, quote, created_at FROM facts
       WHERE person_id = ? AND status <> 'removed' AND tenant_id = ? AND owner_id = ? ORDER BY created_at, id`,
      [id, ...s],
    );
    const appearances = await this.db.all<Row>(
      `SELECT src.label, src.format, a.source_ref, a.matched_by, a.known_since FROM appearances a
       JOIN sources src ON src.id = a.source_id
       WHERE a.person_id = ? AND a.tenant_id = ? AND a.owner_id = ? ORDER BY a.created_at, a.id`,
      [id, ...s],
    );
    const merges = await this.db.all<Row>(
      `SELECT id, merged_person_id, reason, created_at FROM merges
       WHERE kept_person_id = ? AND split_at IS NULL AND tenant_id = ? AND owner_id = ? ORDER BY created_at, id`,
      [id, ...s],
    );
    // One role per company and title, whatever source it came from.
    const seenRoles = new Set<string>();
    return {
      id,
      name: person.display_name,
      identifiers,
      roles: roles.flatMap((r) => {
        const key = `${r.name}\u0000${r.title}`;
        if (seenRoles.has(key)) return [];
        seenRoles.add(key);
        return [{ company: r.name, title: r.title === "" ? null : r.title }];
      }),
      facts: facts.map((f) => ({
        id: String(f.id),
        kind: f.kind as FactKind,
        value: String(f.value),
        status: f.status as FactStatus,
        source: {
          kind: f.source_kind as FactSourceKind,
          ref: (f.source_ref as string | null) ?? null,
        },
        quote: (f.quote as string | null) ?? null,
        createdAt: Number(f.created_at),
      })),
      appearances: appearances.map((a) => ({
        source: String(a.label),
        format: String(a.format),
        ref: String(a.source_ref),
        matchedBy: parseJson<MatchReason>(a.matched_by),
        knownSince: (a.known_since as string | null) ?? null,
      })),
      merges: merges.map((m) => ({
        id: String(m.id),
        mergedPersonId: String(m.merged_person_id),
        reason: parseJson<MatchReason | { by: "by_hand" }>(m.reason) ?? { by: "by_hand" },
        createdAt: Number(m.created_at),
      })),
      createdAt: person.created_at,
      updatedAt: person.updated_at,
    };
  }

  /** Every live person, in full: for export. */
  async allPeople(scope: Scope): Promise<PersonView[]> {
    const rows = await this.db.all<{ id: string }>(
      "SELECT id FROM people WHERE tenant_id = ? AND owner_id = ? AND merged_into IS NULL ORDER BY display_name, id",
      [scope.tenantId, scope.ownerId],
    );
    const people: PersonView[] = [];
    for (const row of rows) {
      const person = await this.getPerson(scope, row.id);
      if (person) people.push(person);
    }
    return people;
  }

  /** Merges still in place, newest first, with both names, for review. */
  async listMerges(
    scope: Scope,
  ): Promise<{ id: string; kept: PersonSummary; merged: string | null; reason: MatchReason | { by: "by_hand" }; createdAt: number }[]> {
    const rows = await this.db.all<Row>(
      `SELECT m.id, m.kept_person_id, m.reason, m.created_at, p.display_name AS merged_name FROM merges m
       JOIN people p ON p.id = m.merged_person_id
       WHERE m.tenant_id = ? AND m.owner_id = ? AND m.split_at IS NULL ORDER BY m.created_at DESC, m.id DESC`,
      [scope.tenantId, scope.ownerId],
    );
    const kept = await this.summaries(
      scope,
      rows.map((r) => String(r.kept_person_id)),
    );
    return rows.flatMap((r) => {
      const person = kept.find((k) => k.id === r.kept_person_id);
      if (!person) return [];
      return [
        {
          id: String(r.id),
          kept: person,
          merged: (r.merged_name as string | null) ?? null,
          reason: parseJson<MatchReason | { by: "by_hand" }>(r.reason) ?? { by: "by_hand" },
          createdAt: Number(r.created_at),
        },
      ];
    });
  }

  /** How big the network is. */
  async stats(scope: Scope): Promise<{ people: number; companies: number; sources: number; facts: number }> {
    const count = async (sql: string) =>
      Number((await this.db.all<{ count: number }>(sql, [scope.tenantId, scope.ownerId]))[0]?.count ?? 0);
    return {
      people: await count(
        "SELECT COUNT(*) AS count FROM people WHERE tenant_id = ? AND owner_id = ? AND merged_into IS NULL",
      ),
      companies: await count("SELECT COUNT(*) AS count FROM companies WHERE tenant_id = ? AND owner_id = ?"),
      sources: await count("SELECT COUNT(*) AS count FROM sources WHERE tenant_id = ? AND owner_id = ?"),
      facts: await count(
        "SELECT COUNT(*) AS count FROM facts WHERE tenant_id = ? AND owner_id = ? AND status <> 'removed'",
      ),
    };
  }

  close(): Promise<void> {
    return this.db.close();
  }
}

/** The text a record gave for an identifier, so the person sees what they typed, not only the key. */
function rawFor(record: ContactRecord, kind: string, value: string): string {
  const candidates =
    kind === "email" ? record.emails : kind === "phone" ? record.phones : [record.linkedinUrl ?? ""];
  return candidates.find((raw) => raw.trim() !== "" && sameIdentifier(kind, raw, value)) ?? value;
}

function sameIdentifier(kind: string, raw: string, value: string): boolean {
  const text = raw.trim();
  if (kind === "email") return text.replace(/^mailto:/i, "").toLowerCase() === value;
  if (kind === "phone") {
    const digits = text.replace(/^tel:/i, "").replace(/\D/g, "");
    return value.replace(/\D/g, "") === digits;
  }
  return true;
}
