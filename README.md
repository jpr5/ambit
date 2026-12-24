# Ambit

Know the people you know, on your own computer.

Ambit is a personal network database. It imports your contacts, matches the same person across every
source, learns who you are in touch with from your mail and calendar, and answers questions about
your network through any AI client that speaks [MCP](https://modelcontextprotocol.io): "who do I know
at Example Robotics?", "what do I know about Sam?", "who haven't I talked to in a while?". Everything
lives in one SQLite file you own.

**Status: early development.** No release yet; build it from source. What works today:

- **Import** vCard files, LinkedIn's `Connections.csv` (the full export, and the reduced one LinkedIn
  sends after December 20, 2026), and Google Contacts and Outlook CSV. Ambit recognises the format.
- **Match** the same person across sources, and say why: same email, same LinkedIn profile, same name
  at the same company. Merges can be split again. [How matching works](docs/matching.md).
- **Import a Google Takeout export** of your mail and calendar: a year of headers and meetings,
  with no app to register.
- **Learn from mail and calendar** with no setup through Claude's Gmail, Google Calendar and
  Microsoft 365 connectors, or with Ambit's own background sync of Gmail and Google Calendar, or
  Microsoft 365 and Outlook.com: who you write to, who
  writes back, who you meet. Never a message body. [What it reads and how](docs/sync.md).
- **Score** each relationship from recent, frequent, two-way contact, say what each score rests on,
  and suggest people who have gone quiet. Pin a score or say someone is never to be suggested.
  [How scoring works](docs/scoring.md).
- **Capture** what you tell your AI client about people ("Sam's birthday is March 3"). It is held for
  you to confirm or remove, and a removed fact stays removed. Tag people and add notes.
- **Brief** you before a meeting: who is coming, how well you know them, what you last talked
  about, what is new with them, and who else you know that knows them.
- **Find** who to see in a place, who could introduce you to a company or a person, who knows whom,
  who you know on an event's guest list, and who could help with something. [How](docs/network.md).
- **Keep research**: when your AI client looks someone up, what it finds stays on their page with the
  web page and date it came from, for you to confirm. Fill in everyone you met lately, or everyone
  you emailed this year, a batch at a time, and refresh them on a schedule.
- **Review** what was captured in your browser, by asking your AI client or with `ambit open`: browse people, confirm or remove
  what was captured a person at a time (with Undo), tag people, and split a wrong merge. The page is
  served on this computer only, behind a one-time link.
- **Ask** from the command line, or from Claude and other MCP clients.
- **Remove** a person and everything about them, for good: no later sync or import adds them again.
- **Export** to JSON, CSV or vCard, everyone or only those you choose, and **back up** daily.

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

Connect your mail and calendar, then ask who you are closest to and who has gone quiet:

```sh
./dist/ambit connect google --client-file ~/Downloads/client_secret.json   # see docs/sync.md
./dist/ambit top
./dist/ambit reconnect
./dist/ambit brief                 # everyone in your next meeting
./dist/ambit open                  # browse and review in your browser
```

Run `ambit --help` for every command.

Your database lives in your system's app data folder (`ambit where` shows it), or wherever `--db`
or `AMBIT_DB` points.

## Use it from Claude

Ambit's MCP server gives your AI client tools to read your network: `search_people`, `get_person`,
`people_at_company`, `network_summary`, `strongest_relationships`, `reconnect_suggestions`,
`people_tagged`, `facts_to_review`, `upcoming_meetings`, `meeting_brief`, `people_in_place`,
`search_knowledge`, `mutual_contacts`, `find_introductions`, `match_guest_list`, `people_to_look_up`, `read_page` (one public web page) and `mail_coverage`. It also gives it a few tools that write, each marked as such
for your client: `remember_fact`, `add_note`, `tag_person`, `set_closeness`, `save_research`,
`check_pages`, `link_people` and `import_contacts`, which only add and
hold what they add as captured for you to review, and `forget_fact`, which a client should ask you
about first. With `record_mail_and_meetings` and the `catch_up` prompt, Claude can keep Ambit current
from your mail and calendar through its own connectors. While it runs, accounts connected to
Ambit's own sync update in the background.

**Claude Desktop, as an extension:** build the bundle for your computer and open it with Claude
Desktop (or drag it onto **Settings → Extensions**):

```sh
bun run extension darwin-arm64   # or darwin-x64, win32-x64; with no name, all three
open dist/ambit-*-darwin-arm64.mcpb
```

The extension serves the same database as the `ambit` command, so import and connect accounts with
the command and ask from Claude. CI builds each bundle and starts it the way Claude Desktop does;
until there is a release, the bundles are on each CI run's page.

**Claude Desktop, by hand:** add this to `claude_desktop_config.json`, with the full path to your binary:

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
| v0.1 | File imports, matching people, the store, read-only MCP tools, CLI, export, backups (built) |
| v0.2 | Gmail and Google Calendar, relationship scores, reconnect suggestions, notes and tags, facts captured from conversation (built) |
| v0.3 | Meeting briefs, the local view, Microsoft 365, the Claude desktop extension, and trips, introductions, guest lists and research (built); signed binaries and a first release (next) |

Nothing is released yet: build from source.

## How it is built

TypeScript on [Bun](https://bun.sh), shipped as one compiled binary. The database is SQLite through
`bun:sqlite`, with the same schema running on Postgres through `Bun.SQL`. The MCP server follows the
MCP specification over stdio. `@ambit/core` has no I/O and no runtime-specific imports, so other
applications can embed it.

| Package | What |
| --- | --- |
| [`packages/core`](packages/core) | The model, normalising, matching people, relationship scores, IDs and facts. No I/O. |
| [`packages/importers`](packages/importers) | vCard, LinkedIn, Google Contacts and Outlook files into records the core understands |
| [`packages/store`](packages/store) | The database: people, identifiers, roles, facts, merges and splits, interactions, scores, tags, export and backups |
| [`packages/connectors`](packages/connectors) | Signing in to mail and calendar accounts on your own computer, and syncing them: Google and Microsoft 365 |
| [`packages/mcp`](packages/mcp) | The MCP server and its tools, on the official MCP SDK |
| [`packages/web`](packages/web) | The local view `ambit open` serves: React, TanStack Router and Query, Tailwind, Hono |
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
