# Celigo AI

One-stop shop for building integrations on the [Celigo](https://www.celigo.com) platform with AI.

[![skills.sh](https://skills.sh/b/celigo/ai)](https://skills.sh/celigo/ai)

This repo contains:

- **[Skills](#skills)** -- domain knowledge for AI coding assistants (Claude Code, Cursor, Codex, and [50+ more](https://github.com/vercel-labs/skills#compatibility))
- **[MCP Prompts & Resources](#mcp-prompts--resources)** -- content served by the Celigo MCP server

## Install Skills

```bash
npx skills add celigo/ai
```

### Install specific skills

```bash
# List available skills
npx skills add celigo/ai --list

# Install one skill
npx skills add celigo/ai --skill getting-started

# Install to a specific agent
npx skills add celigo/ai --skill configuring-exports -a claude-code
```

## Install as a Plugin

This repo is also a native plugin for Claude Code, Cursor, Codex, and Grok Build, bundling all of the skills below plus the Celigo Platform MCP server.

**[Claude Code](https://code.claude.com)** -- in the app, or with the `claude` CLI:

```
/plugin marketplace add celigo/ai
/plugin install celigo@celigo
```

**[Cursor](https://cursor.com)** -- team admins can add this repo directly under Team Marketplaces. To add only the MCP server, use the one-click **Add to Cursor** link in [Connect the Celigo MCP server](docs/connect-mcp.md#one-click-setup).

**[Codex](https://developers.openai.com/codex)** -- run `codex plugin marketplace add celigo/ai`, then install **celigo** from the Plugins Directory in the ChatGPT desktop app.

**[Grok Build](https://x.ai/cli)** -- install it straight from this repo. `--trust` lets the plugin's MCP server run:

```
grok plugin install celigo/ai --trust
```

For [50+ other agents](https://github.com/vercel-labs/skills#compatibility), use the [skills install](#install-skills) above.

Installing the plugin also configures the **Celigo Platform MCP server**. It authenticates via OAuth -- the first time an agent uses it, you'll be prompted to sign in to Celigo, so no API token is required.

Each region runs its own identity provider, so the sign-in only completes against the region that hosts your account. The plugin connects to the **US** endpoint (`https://api.integrator.io/celigo-mcp`) unless you pick another region:

- **Claude Code:** enter your region's API host for **Celigo region** when the plugin asks -- `api.integrator.io` (US), `api.eu.integrator.io` (EU), `api.au.integrator.io` (AU), or `api.ca.integrator.io` (CA), exactly as written -- or change it later with `/plugin configure celigo@celigo`. From the CLI, pass it at install: `claude plugin install celigo@celigo --config api_host=api.eu.integrator.io`.
- **Cursor:** set the plugin's **Celigo region** (`CELIGO_API_HOST`) under Plugins -> Configure in the Cursor dashboard, or set a `CELIGO_API_HOST` environment variable (for example `api.eu.integrator.io`), which takes precedence.
- **Grok Build:** open `/mcps`, select **Celigo** (it shows *setup required*), and pick your region. The server doesn't start until you do, even for US. To switch regions later, set a `CELIGO_API_HOST` environment variable (for example `api.eu.integrator.io`), which takes precedence.
- **Codex:** the plugin always uses the US endpoint. For the **EU**, **AU**, or **CA**, add your region's server by hand -- see [Codex CLI](docs/connect-mcp.md#codex-cli).

The plugin connects to one region at a time. To work in accounts in more than one region, add each extra region as its own server under a different name, such as `Celigo-EU`. See [Regions](docs/connect-mcp.md#regions) for every region's endpoint.

Using Claude (claude.ai, Desktop, or mobile)? Celigo is in Claude's connectors directory for every region: **[Add to Claude](https://claude.ai/directory/connectors/celigo)**, then select **Connect** and pick your region's URL.

Using a different client -- VS Code, Windsurf, Gemini CLI, Codex CLI, or Claude Desktop's config file? See **[Connect the Celigo MCP server](docs/connect-mcp.md)** for one-click *Add to Claude*, *Add to Cursor*, and *Install in VS Code* links and copy-paste config.

## Skills

Skill how-tos show `celigo` CLI commands, but most operations map directly to the bundled Celigo Platform MCP server's tools (`list_*` / `upsert_*` / `delete_resource` / `run_flow` / `install_template`), so agents connected over MCP follow the same skills and translate the command blocks. A few admin surfaces (the local account index, stacks, on-premise agents) remain CLI/REST/UI-only, and API tokens are managed only in the UI.

| Skill | Description |
|---|---|
| [getting-started](skills/getting-started/) | Core concepts, build order, account discovery, and which skill to use |
| [configuring-connections](skills/configuring-connections/) | Credentials, auth methods, OAuth, iClients |
| [configuring-exports](skills/configuring-exports/) | Data source steps -- REST, SOAP, database, file, webhook, delta (incremental) exports |
| [configuring-imports](skills/configuring-imports/) | Data destination steps -- mappings, lookups, upsert logic |
| [building-flows](skills/building-flows/) | Pipelines wiring exports to imports -- scheduling, chaining, error management |
| [building-syncs](skills/building-syncs/) | Data Ingestion syncs -- replicating application tables into a data warehouse, with backfill and schema drift |
| [building-apis](skills/building-apis/) | Custom HTTP endpoints for synchronous external access |
| [building-tools](skills/building-tools/) | Reusable operations callable from flows, APIs, agents, and MCP servers |
| [building-mcp-servers](skills/building-mcp-servers/) | MCP endpoints exposing tools to external AI agents |
| [building-b2b](skills/building-b2b/) | EDI integrations -- trading partners, X12/EDIFACT, file definitions |
| [configuring-ai-agents](skills/configuring-ai-agents/) | LLM-powered import steps on any supported model provider |
| [configuring-filters](skills/configuring-filters/) | Expression and script filters on exports, imports, and branches |
| [configuring-guardrails](skills/configuring-guardrails/) | PII detection, content moderation, AI-based validation |
| [configuring-lookup-caches](skills/configuring-lookup-caches/) | In-memory key-value stores for fast lookups and dedup |
| [configuring-topics](skills/configuring-topics/) | Event Streams topics -- publish once, consume in several flows; retention, messages, listener positions |
| [managing-users](skills/managing-users/) | Workspace users -- invitations, permissions, MFA/SSO, access levels |
| [managing-end-users](skills/managing-end-users/) | MCP end users, groups, roles, and capability grants |
| [managing-integrations](skills/managing-integrations/) | Integration containers, cloning, and lifecycle management (ILM) across environments |
| [managing-file-storage](skills/managing-file-storage/) | Celigo Storage files and folders, Storage Query, and the hosted SFTP server for partners |
| [managing-api-tokens](skills/managing-api-tokens/) | Inbound API tokens -- scoping, rotation, revoke/delete lifecycle |
| [managing-network-policies](skills/managing-network-policies/) | IP allow and deny lists for API tokens, MCP servers, and sign-in |
| [managing-stacks](skills/managing-stacks/) | Bring-your-own compute for hooks and connector wrappers (server or AWS Lambda) |
| [managing-on-premise-agents](skills/managing-on-premise-agents/) | Secure connectivity to private systems behind a firewall |
| [using-marketplace-templates](skills/using-marketplace-templates/) | Install Templates and Integration Apps; copy prebuilt flows |
| [troubleshooting-flows](skills/troubleshooting-flows/) | Diagnosing failures, partial errors, stuck jobs, empty runs |
| [writing-mappings](skills/writing-mappings/) | Mapper 2.0, Transformation 2.0, lookups, response mapping |
| [writing-handlebars](skills/writing-handlebars/) | Dynamic template expressions for mappings, URIs, SQL, filters |
| [writing-settings-forms](skills/writing-settings-forms/) | Settings forms that collect settings on integrations, flow groups, flows, exports, imports, connections, and iClients |
| [writing-scripts](skills/writing-scripts/) | JavaScript hooks -- preSavePage, preMap, postMap, postSubmit |
| [writing-sql](skills/writing-sql/) | SQL for RDBMS exports/imports across Snowflake, Postgres, MySQL, and more |

### Choosing the CLI or the MCP server

Both reach the same integrator.io account, and most skills work on either:

- **The Celigo Platform MCP server** has nothing to install: chat clients such as Claude, Cursor, and VS Code sign in with OAuth and call its tools. It covers the everyday build-and-fix loop -- connections, exports, imports, flows, integrations, scripts, APIs, tools, AI agents, guardrails, lookup caches, MCP servers, EDI profiles, file definitions, Celigo Storage files, templates, and users, plus running flows and reading and triaging their errors and execution logs.
- **The [Celigo CLI](#celigo-cli)** suits agents with a shell. It adds the local file-tree workflow (`celigo pull`, `diff`, `push`, `promote`, `lint`), the account index (`celigo account snapshot|search|dependencies|lint`), and every domain the deployed MCP server has no tools for.

The deployed MCP server has no tools today for syncs, Event Streams topics, network policies, end users and their groups and roles, Storage Query and the hosted SFTP file server, stacks, on-premise agents, test runs of flows, tools and APIs, integration and flow clones, integration revisions and snapshots, connection pings and debug logs, export and import invokes, processor runs (Handlebars, filters, file parsers), notifications, long-runtime alerts, event reports, and recycle-bin restores and purges other than Celigo Storage files. For those, use the CLI, the integrator.io REST API, or the UI; API tokens are managed only in the UI. Where a skill has a `references/mcp.md`, it says what the server can and can't do for that skill.

## Slash Commands

The plugin bundles slash commands for Cursor and Claude Code -- skills-backed helpers. The authoring ones work without a connected account; `/celigo-troubleshoot` reads the account through the CLI or the MCP server when either is connected:

| Command | Description |
|---|---|
| `/celigo-plan-integration` | Plan a new integration from requirements (design + build order) |
| `/celigo-handlebars` | Author or debug a Handlebars expression |
| `/celigo-sql` | Write SQL for an RDBMS export/import |
| `/celigo-mapping` | Build a field mapping (Mapper 2.0) |
| `/celigo-review-config` | Review a pasted resource config against best practices |
| `/celigo-troubleshoot` | Diagnose a failing, partial, empty, or stuck flow and say what to fix (read-only until you ask) |

## MCP Prompts & Resources

The [`mcp/`](mcp/) directory contains prompts and resources served by the Celigo MCP server via the MCP protocol's `prompts/list`, `prompts/get`, `resources/list`, and `resources/read` endpoints, and the server's [`instructions`](mcp/instructions.md). Newer server builds also serve the [skills](#skills) themselves, at `skill://celigo/<name>/<path>` and through a `get_skill` tool; the deployed server serves the prompts and resources only — see [`mcp/README.md`](mcp/README.md).

### Prompts

| Prompt | Description |
|---|---|
| [getting-started](mcp/prompts/getting-started.md) | Orientation for the Celigo MCP server -- core concepts, build order, tool inventory |
| [plan-new-integration](mcp/prompts/plan-new-integration.md) | Plan a new integration from requirements |
| [review-flow-config](mcp/prompts/review-flow-config.md) | Review an existing flow configuration |
| [troubleshoot-flow](mcp/prompts/troubleshoot-flow.md) | Diagnose a failing or misbehaving flow |
| [diagnose-connection](mcp/prompts/diagnose-connection.md) | Troubleshoot connection issues |
| [audit-account-health](mcp/prompts/audit-account-health.md) | Audit account health and find issues |
| [writing-handlebars](mcp/prompts/writing-handlebars.md) | Write Handlebars template expressions |
| [writing-sql](mcp/prompts/writing-sql.md) | Write SQL for RDBMS exports and imports |

### Resources

| Resource | URI |
|---|---|
| [Account Architecture Model](mcp/resources/account-architecture.md) | `celigo://resources/account-architecture` |
| [Account Settings Reference](mcp/resources/account-settings.md) | `celigo://resources/account-settings` |
| [API Reference](mcp/resources/api-reference.md) | `celigo://resources/api-reference` |
| [Connector Catalog](mcp/resources/connector-catalog.md) | `celigo://resources/connector-catalog` |
| [Error Patterns](mcp/resources/error-patterns.md) | `celigo://resources/error-patterns` |
| [Glossary](mcp/resources/glossary.md) | `celigo://resources/glossary` |
| [Handlebars Helper Catalog](mcp/resources/handlebars-helpers.md) | `celigo://resources/handlebars-helpers` |
| [Recycle Bin Reference](mcp/resources/recycle-bin.md) | `celigo://resources/recycle-bin` |
| [Tool Usage Guide](mcp/resources/tool-usage-guide.md) | `celigo://resources/tool-usage-guide` |

### Adding MCP content

See the [MCP README](mcp/README.md) for the frontmatter schema and how the Celigo MCP server consumes these files.

## Celigo CLI

The skills reference the [Celigo CLI](https://www.npmjs.com/package/@celigo/celigo-cli) for examples. Install it with:

```bash
npm install -g @celigo/celigo-cli
```

API and UI alternatives are noted where applicable.

## Links

- [Celigo Documentation](https://docs.celigo.com)
- [Celigo Developer Guide](https://developer.celigo.com)
- [Agent Skills Specification](https://agentskills.io)
- [Skills Directory](https://skills.sh)

## License

[MIT](LICENSE)
