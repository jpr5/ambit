# Agents

How to work in this repository, for people and coding agents alike.

## What Ambit is

A personal network database that runs on your own computer. It imports your contacts, learns from
your mail and calendar, and answers questions about the people you know through an AI client over
MCP. Everything lives in one SQLite file you own.

## Rules

**This repository is public.** Never write internal names, private repository names, links to
private documents, secrets, or anyone's real contact data into it: not in code, tests, fixtures,
commit messages or pull requests. Fixtures use invented people at `example.com`, `example.org` and
`example.net`.

**`@ambit/core` has no I/O.** No file system, network, database, clock or randomness reached
directly: everything comes in through the interfaces in `packages/core/src/ports.ts` or as an
argument. That is what lets another application embed the core. It also has no runtime-specific
imports (`bun:*`, `node:*`), so it stays plain TypeScript.

**Bun only.** The app runs on Bun and ships as compiled binaries. Use Bun's built-ins (`bun:sqlite`,
`Bun.SQL`, `Bun.secrets`, `bun test`) before adding a dependency.

**Every query runs on SQLite and Postgres.** Write `?` placeholders (never a literal `?` in SQL),
`BIGINT` for times, `ON CONFLICT ... DO NOTHING`. Every query filters on `tenant_id` and
`owner_id`. Schema changes are a new migration in `packages/store/src/migrations.ts`; never edit one
that has shipped. Run the store's tests on Postgres too: `AMBIT_TEST_POSTGRES_URL=... bun test packages/store`.

**Tests prove it works.** Test the behaviour through the real path a person or the system takes:
an import of a real-shaped file, a query against a real database. No mock-heavy tests that pass while
the real thing fails. Every bug fix gets a regression test that fails before the fix.

**Every derived fact explains itself.** A merge, a score, a suggestion or a captured fact records why
it exists and where it came from, and the person can undo it.

**Tokens live in the keychain**, through the `Secrets` port (`Bun.secrets` locally), never in the
database, a log or an error message.

**Use open source, don't build it**, when a maintained library already does the job.

## Layout

| Path | What |
| --- | --- |
| `packages/core` | `@ambit/core`: the model, normalising, matching people, relationship scores, IDs, facts. No I/O. |
| `packages/importers` | `@ambit/importers`: vCard, LinkedIn, Google Contacts and Outlook files into records the core understands. |
| `packages/store` | `@ambit/store`: the database, on SQLite or Postgres. Every query is scoped by tenant and owner. |
| `packages/connectors` | `@ambit/connectors`: mail and calendar accounts, signed in with the person's own app (loopback, PKCE, oauth4webapi). `google/` reads Gmail headers and Calendar; `microsoft/` reads mail (Mail.ReadBasic) and calendar through Graph. Shared: the loopback server, authorized calls with retries, the keychain. Tested against local fakes of each provider, never the real ones. |
| `packages/mcp` | `@ambit/mcp`: the MCP server over stdio, on the official SDK, and its tools. |
| `packages/web` | `@ambit/web`: the local view (`ambit open`). React page bundled by Bun into the binary; Hono API that answers only 127.0.0.1, its own Host and the launch's token. Browser tests run in Chromium through Playwright. |
| `packages/cli` | `@ambit/cli`: the `ambit` command. `bun run build` (`scripts/build.ts`) compiles it, with the page and its Tailwind, to `dist/ambit`. |
| `scripts/` | `build.ts` (the binary), `extension.ts` (Claude desktop extensions, packed and validated with Anthropic's mcpb tool), `extension-smoke.ts` (starts one as Claude Desktop does), `sign.ts` (signs Mac builds). |
| `fixtures/` | Invented sample files for tests, in each source's real layout. |
| `docs/` | How things work: matching, scoring, sync, using the network. |

## Giving someone a new extension

Raise the version in `packages/cli/package.json` first. Claude Desktop will not install a build over
one with the same version: it says it is already installed.

On a Mac, set `AMBIT_CODESIGN_IDENTITY` to a Developer ID certificate's name for `bun run build` and
`bun run extension`. Unsigned, every new build asks for the keychain password again.

## Before a pull request

```sh
bun install
bun run format
bun run lint
bun run typecheck
bunx playwright install chromium   # once, for the local view's browser tests
bun test
```
