# Ambit

Know the people you know, on your own computer.

Ambit is a personal network database. It imports your contacts, matches the same person across every
source, and answers questions about your network through any AI client that speaks
[MCP](https://modelcontextprotocol.io): "who do I know at Example Robotics?", "what do I know about
Sam?". Everything lives in one SQLite file you own.

**Status: early development.** No release yet; build it from source. What works today:

- **Import** vCard files, LinkedIn's `Connections.csv` (the full export, and the reduced one LinkedIn
  sends after December 20, 2026), and Google Contacts and Outlook CSV. Ambit recognises the format.
- **Match** the same person across sources, and say why: same email, same LinkedIn profile, same name
  at the same company. Merges can be split again. [How matching works](docs/matching.md).
- **Ask** from the command line, or from Claude and other MCP clients.
- **Export** to JSON, CSV or vCard, and **back up** daily.

## Get started

You need [Bun](https://bun.sh) 1.4 or later.

```sh
git clone https://github.com/jpr5/ambit && cd ambit
bun install
bun run build                      # makes dist/ambit, a single binary

./dist/ambit import ~/Downloads/Connections.csv ~/Downloads/contacts.vcf
./dist/ambit people
./dist/ambit person "Sam Rivera"
./dist/ambit at "Example Robotics"
```

Run `ambit --help` for every command: `merges`, `merge`, `split`, `export`, `backup`, `restore`,
`where`.

Your database lives in your system's app data folder (`ambit where` shows it), or wherever `--db`
or `AMBIT_DB` points.

## Use it from Claude

Ambit's MCP server gives your AI client four read-only tools: `search_people`, `get_person`,
`people_at_company` and `network_summary`.

**Claude Desktop:** add this to `claude_desktop_config.json`, with the full path to your binary:

```json
{
  "mcpServers": {
    "ambit": { "command": "/full/path/to/ambit", "args": ["mcp"] }
  }
}
```

**Claude Code:**

```sh
claude mcp add ambit -- /full/path/to/ambit mcp
```

Any other MCP client: run `ambit mcp`; it speaks MCP over stdio.

## Roadmap

| Release | What |
| --- | --- |
| v0.1 | File imports, matching people, the store, read-only MCP tools, CLI, export, backups (here, apart from a release) |
| v0.2 | Gmail and Google Calendar, relationship scores in the store, notes and tags, facts captured from conversation |
| v0.3 | Microsoft 365, meeting briefs, reconnect suggestions, the local view, a Claude desktop extension |

Relationship scoring already exists in the core: [how it works](docs/scoring.md).

## How it is built

TypeScript on [Bun](https://bun.sh), shipped as one compiled binary. The database is SQLite through
`bun:sqlite`, with the same schema running on Postgres through `Bun.SQL`. The MCP server follows the
MCP specification over stdio. `@ambit/core` has no I/O and no runtime-specific imports, so other
applications can embed it.

| Package | What |
| --- | --- |
| [`packages/core`](packages/core) | The model, normalising, matching people, relationship scores, IDs and facts. No I/O. |
| [`packages/importers`](packages/importers) | vCard, LinkedIn, Google Contacts and Outlook files into records the core understands |
| [`packages/store`](packages/store) | The database: people, identifiers, roles, facts, merges and splits, export and backups |
| [`packages/mcp`](packages/mcp) | The MCP server and its tools |
| [`packages/cli`](packages/cli) | The `ambit` command |

## Develop

```sh
bun install
bun test
bun run typecheck
bun run lint
```

The store's tests also run on Postgres when `AMBIT_TEST_POSTGRES_URL` names an empty database they
may wipe. Working rules for people and coding agents are in [AGENTS.md](AGENTS.md).

## License

[Elastic License 2.0](LICENSE), with an additional use grant and limitation: you may run Ambit for
your own or your organization's network, but not offer it, or anything built from it, as a paid
hosted or managed service. See [LICENSE](LICENSE) for the exact terms.
