/**
 * The schema, as numbered migrations that run once each, in order, on SQLite and Postgres alike.
 *
 * Never edit or renumber a migration that has shipped: add a new one.
 *
 * Every table carries `tenant_id` and `owner_id`. Rows that belong to a person also carry
 * `origin_person_id`, the person they were first recorded for, so a merge can be split again.
 */
export const MIGRATIONS: readonly {
  version: number;
  name: string;
  sql: string;
}[] = [
  {
    version: 1,
    name: "people",
    sql: `
CREATE TABLE tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants (id),
  name TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  format TEXT NOT NULL,
  label TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  record_count BIGINT NOT NULL,
  imported_at BIGINT NOT NULL,
  UNIQUE (tenant_id, owner_id, content_hash)
);

CREATE TABLE people (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  display_name TEXT,
  name_key TEXT,
  merged_into TEXT REFERENCES people (id),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX people_by_name ON people (tenant_id, owner_id, name_key);

CREATE TABLE identifiers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people (id),
  origin_person_id TEXT NOT NULL REFERENCES people (id),
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  raw TEXT NOT NULL,
  company_key TEXT,
  source_id TEXT REFERENCES sources (id),
  created_at BIGINT NOT NULL,
  UNIQUE (tenant_id, owner_id, kind, value)
);
CREATE INDEX identifiers_by_person ON identifiers (person_id);
CREATE INDEX identifiers_by_company ON identifiers (tenant_id, owner_id, company_key);

CREATE TABLE companies (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  key TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  UNIQUE (tenant_id, owner_id, key)
);

CREATE TABLE roles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people (id),
  origin_person_id TEXT NOT NULL REFERENCES people (id),
  company_id TEXT NOT NULL REFERENCES companies (id),
  title TEXT NOT NULL DEFAULT '',
  source_id TEXT REFERENCES sources (id),
  created_at BIGINT NOT NULL,
  UNIQUE (tenant_id, owner_id, origin_person_id, company_id, title)
);
CREATE INDEX roles_by_person ON roles (person_id);
CREATE INDEX roles_by_company ON roles (company_id);

CREATE TABLE facts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people (id),
  origin_person_id TEXT NOT NULL REFERENCES people (id),
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  key TEXT NOT NULL,
  status TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_ref TEXT,
  quote TEXT,
  created_at BIGINT NOT NULL,
  removed_at BIGINT,
  UNIQUE (tenant_id, owner_id, origin_person_id, key)
);
CREATE INDEX facts_by_person ON facts (person_id);

CREATE TABLE appearances (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people (id),
  origin_person_id TEXT NOT NULL REFERENCES people (id),
  source_id TEXT NOT NULL REFERENCES sources (id),
  source_ref TEXT NOT NULL,
  matched_by TEXT,
  known_since TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX appearances_by_person ON appearances (person_id);

CREATE TABLE merges (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  kept_person_id TEXT NOT NULL REFERENCES people (id),
  merged_person_id TEXT NOT NULL REFERENCES people (id),
  reason TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  split_at BIGINT
);
CREATE INDEX merges_by_kept ON merges (kept_person_id);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  subject_id TEXT,
  data TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX events_by_owner ON events (tenant_id, owner_id, created_at);
`,
  },
  {
    version: 2,
    name: "interactions, connections, tags, closeness",
    sql: `
CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  account TEXT NOT NULL,
  source_id TEXT NOT NULL REFERENCES sources (id),
  settings TEXT NOT NULL,
  state TEXT NOT NULL,
  status TEXT NOT NULL,
  last_synced_at BIGINT,
  last_error TEXT,
  created_at BIGINT NOT NULL,
  UNIQUE (tenant_id, owner_id, provider, account)
);

CREATE TABLE interactions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people (id),
  origin_person_id TEXT NOT NULL REFERENCES people (id),
  source_id TEXT NOT NULL REFERENCES sources (id),
  external_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  direction TEXT NOT NULL,
  at BIGINT NOT NULL,
  subject TEXT,
  created_at BIGINT NOT NULL,
  UNIQUE (tenant_id, owner_id, source_id, external_id, origin_person_id)
);
CREATE INDEX interactions_by_person ON interactions (person_id, at);

CREATE TABLE tags (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  key TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  UNIQUE (tenant_id, owner_id, key)
);

CREATE TABLE person_tags (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people (id),
  origin_person_id TEXT NOT NULL REFERENCES people (id),
  tag_id TEXT NOT NULL REFERENCES tags (id),
  created_at BIGINT NOT NULL,
  UNIQUE (tenant_id, owner_id, origin_person_id, tag_id)
);
CREATE INDEX person_tags_by_person ON person_tags (person_id);

ALTER TABLE people ADD COLUMN closeness TEXT;
ALTER TABLE people ADD COLUMN pinned_score BIGINT;
`,
  },
  {
    version: 3,
    name: "facts remember their status before removal",
    sql: `
ALTER TABLE facts ADD COLUMN status_before_removal TEXT;
`,
  },
  {
    version: 4,
    name: "people the user said are two people",
    sql: `
CREATE TABLE not_same (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  person_a TEXT NOT NULL REFERENCES people (id),
  person_b TEXT NOT NULL REFERENCES people (id),
  created_at BIGINT NOT NULL,
  UNIQUE (tenant_id, owner_id, person_a, person_b)
);
`,
  },
  {
    version: 5,
    name: "who knows whom, and when a researched fact was true",
    // Links keep the two people they were recorded for; a merge is followed when they are read, so
    // a split needs nothing undone here.
    sql: `
CREATE TABLE person_links (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  person_a TEXT NOT NULL REFERENCES people (id),
  person_b TEXT NOT NULL REFERENCES people (id),
  how TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_ref TEXT,
  created_at BIGINT NOT NULL,
  removed_at BIGINT,
  UNIQUE (tenant_id, owner_id, person_a, person_b)
);
CREATE INDEX person_links_by_a ON person_links (person_a);
CREATE INDEX person_links_by_b ON person_links (person_b);

ALTER TABLE facts ADD COLUMN as_of TEXT;
`,
  },
  {
    version: 6,
    name: "when each person was looked up",
    sql: `
CREATE TABLE lookups (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people (id),
  origin_person_id TEXT NOT NULL REFERENCES people (id),
  at BIGINT NOT NULL,
  findings BIGINT NOT NULL
);
CREATE INDEX lookups_by_person ON lookups (person_id, at);
`,
  },
  {
    version: 7,
    name: "pages about each person, to check again",
    sql: `
CREATE TABLE person_pages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people (id),
  origin_person_id TEXT NOT NULL REFERENCES people (id),
  kind TEXT NOT NULL,
  url TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  read_at BIGINT,
  digest TEXT,
  removed_at BIGINT,
  UNIQUE (tenant_id, owner_id, origin_person_id, url)
);
CREATE INDEX person_pages_by_person ON person_pages (person_id);
`,
  },
  {
    version: 8,
    name: "people the user removed, kept out",
    // A fingerprint of each address, never the address: enough to know it again, and no more.
    sql: `
CREATE TABLE kept_out (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  UNIQUE (tenant_id, owner_id, fingerprint)
);
`,
  },
  {
    version: 9,
    name: "people put off in the review",
    sql: `
ALTER TABLE people ADD COLUMN review_later_at BIGINT;
`,
  },
];
