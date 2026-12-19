# Ambit

Know the people you know, on your own computer.

Ambit is a personal network database. It imports your contacts, learns from your mail and calendar,
remembers what you tell it about people, and answers questions about your network through any AI
client that speaks [MCP](https://modelcontextprotocol.io): "who do I know at Example Robotics?",
"brief me on my 2 pm", "who have I lost touch with?". Everything lives in one SQLite file you own.

**Status: early development.** Nothing is released yet. What exists today: importers for vCard,
LinkedIn (both the full and the reduced export), Google Contacts and Outlook; the engine that
matches people across them; and relationship scoring. The rest is being built in the order below.

## What it will do

- **Import** LinkedIn exports, Google Contacts, Outlook contacts and vCard files.
- **Learn** from Gmail, Google Calendar and Microsoft 365, reading message headers only by default,
  through your own OAuth grant.
- **Match** the same person across every source, and explain every merge so you can undo it.
- **Score** how strong each relationship is, with a documented formula you can tune.
- **Remember** what you tell your AI client ("Sam's birthday is March 3"), with where it came from,
  and let you remove any of it in one click.
- **Answer** through an MCP server for Claude Desktop, Claude Code and other clients.
- **Show** your network in a local view: browse people, follow the graph, review what was captured.

## Roadmap

| Release | What |
| --- | --- |
| v0.1 | File imports, matching people, the SQLite store, read-only MCP tools, CLI, export, backups |
| v0.2 | Gmail and Google Calendar, relationship scores, notes and tags, facts captured from conversation |
| v0.3 | Microsoft 365, meeting briefs, reconnect suggestions, the local view, a Claude desktop extension |

## How it is built

TypeScript on [Bun](https://bun.sh), shipped as one compiled binary per platform. SQLite through
`bun:sqlite`, Drizzle for queries and migrations, the official MCP TypeScript SDK, zod, Hono, and
React for the local view. `@ambit/core` has no I/O and no runtime-specific imports, so other
applications can embed it.

| Package | What |
| --- | --- |
| [`packages/core`](packages/core) | The model, normalising, matching people across sources, relationship scores, IDs and facts |
| [`packages/importers`](packages/importers) | vCard, LinkedIn, Google Contacts and Outlook files into records the core understands, recognised by their contents |

How people are matched: [docs/matching.md](docs/matching.md). How relationships are scored:
[docs/scoring.md](docs/scoring.md).

## Develop

```sh
bun install
bun test
bun run typecheck
bun run lint
```

Working rules for people and coding agents are in [AGENTS.md](AGENTS.md).

## License

[Elastic License 2.0](LICENSE), with an additional use grant and limitation: you may run Ambit for
your own or your organization's network, but not offer it, or anything built from it, as a paid
hosted or managed service. See [LICENSE](LICENSE) for the exact terms.
