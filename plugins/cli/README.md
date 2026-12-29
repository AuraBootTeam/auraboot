# @auraboot/cli

AuraBoot Plugin CLI — scaffold, validate, build, and publish plugins.

## Installation

Requires Node.js 20 or newer. This minimum includes the patched HTTP transport dependency.

```bash
set -eu
mkdir tickets-lab
cd tickets-lab
npm init -y >/dev/null
npm install --save-dev --save-exact --ignore-scripts --registry=https://registry.npmjs.org @auraboot/cli@2.0.1
export PATH="$PWD/node_modules/.bin:$PATH"
aura --version
aura skills install --client codex --root .
aura skills check --client codex --root .
aura skills find testing
aura skills show testing --section 'Design checks'
```

Start in an empty parent directory using Bash and Node 22 LTS or newer.
Keep the project bin directory on PATH when you enter your plugin. In a new
shell repeat the PATH export from tickets-lab. Use claude or cursor for other
clients. For Agent + DSL development the CLI includes the Skills, schemas,
templates and MCP server. No SDK, source checkout or login is required offline.

Continue with the [offline walkthrough](https://github.com/AuraBootTeam/auraboot/blob/main/docs/system-reference/agent/development.md).
The guide on main can be newer than your package. Check local help and skills show.
Back up edits before reinstalling project Skills after a version change.

### Build from source

```bash
# From the repository root
cd plugins/cli
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm test
npm run test:consumer
node dist/index.js skills list
```

The consumer check packs the current build and installs it in a temporary
project using the public npm registry and an empty home. It requires no
AuraBoot service or login. Run the build first after changing sources.
Use the installed aura binary or invoke node with the absolute dist/index.js
path. For local work use the bundled schemas. Verify live capabilities before import.

### Install a verified local archive

From an empty project, install the CLI tarball from the release rehearsal. Use
Node 22 LTS or newer for this workflow. Check the archive digest against the
approved manifest first. The CLI includes all seven Skills, MCP, schemas and
templates. Back up customized Skill files before reinstalling them.

```bash
npm install --ignore-scripts --save-dev /absolute/path/auraboot-cli-2.0.1.tgz
./node_modules/.bin/aura skills install --client codex --root .
./node_modules/.bin/aura skills check --client codex --root .
./node_modules/.bin/aura schema list
```

Use `claude` or `cursor` instead of `codex` for those layouts. Updating the CLI
does not update copies in your project. Repeat install and check after upgrades.
Run MCP with `aura mcp serve`. See LICENSE.txt and NOTICE for distribution terms.

### Local automation

Use `--agent-mode` or `--format json` with `plugin init`, `plugin validate`,
`plugin build` and `dsl plan`. These commands emit one JSON document with
`schemaVersion: 1`, `command`, `ok`, counts, `errors` and `warnings`.
Init skips prompts and returns targetDir. Build returns outputFile. Plan keeps
its top-level baseline and change fields. Inspect exit status and stdout together.
A failure returns a nonzero status. Workbench error paths start at /pages in
the merged resource tree. Read expected and agentInstruction before retrying.

## Commands

### `aura ops runs`

Use the signed-in initiator's session. The server checks agent installation and permissions.
For a running plan, request a pause and poll until the next step boundary.

```sh
aura --agent-mode ops runs progress "$RUN_PID"
aura ops runs pause "$RUN_PID"
aura ops runs progress "$RUN_PID"
# Only after WAITING_USER
aura ops runs instruction "$RUN_PID" < instruction.txt
aura ops runs resume "$RUN_PID"
aura ops runs progress "$RUN_PID"
```

An accepted request can still be pending. Progress follows resumed runs. For a subsequent
change, explicitly use the current `runPid` from progress. Supply an instruction via UTF-8
standard input (1–2000 characters). Approval decisions use the existing approval flow.

### `aura plugin validate [dir]`

Validate plugin configuration with 3-layer checks.

```bash
aura plugin validate .
aura plugin validate ../pcba-base
aura plugin validate . --agent-mode   # aggregated JSON for AI agents
```

Add `--agent-mode` (or `--format json`) to emit a single aggregated report —
`{ ok, errorCount, warningCount, errors[], warnings[] }` — so an AI agent can fix
a whole batch of problems in one pass, then retry. Each entry carries `code`,
`message`, and (where the validator provides them) `path`, `expected`, and an
imperative `agentInstruction`. Exit code is non-zero when there are errors.

**Validation layers:**
1. **Structural** — JSON schema validation (plugin.json, models, fields, etc.)
2. **Semantic** — Cross-reference integrity, namespace consistency, executionConfig
3. **Governance** — i18n coverage, circular dependencies, permission completeness

### `aura plugin init [name]`

Create a new plugin from an interactive template.

```bash
aura plugin init my-plugin
```

Generates a complete plugin directory with:
- `plugin.json` manifest
- `config/models.json`, `fields.json`, `bindings.json`
- `config/commands.json`, `pages.json`
- `config/permissions.json`, `roles.json`, `menus.json`
- `config/dicts.json`, `i18n.json`

### `aura plugin build [dir]`

Build and package a plugin into a single JSON file.

```bash
aura plugin build . --output dist
```

Options:
- `-o, --output <dir>` — Output directory (default: `dist`)

### `aura plugin publish [dir]`

Publish a plugin to the AuraBoot platform.

```bash
aura plugin publish . --target http://localhost:5173
aura plugin publish . --target http://localhost:5173 --user admin@auraboot.com --password Test2026x
```

Options:
- `-t, --target <url>` — Target platform URL (default: `http://localhost:5173`)
- `-u, --user <email>` — Login email (or `AURA_USER` env var)
- `-p, --password <password>` — Login password (or `AURA_PASSWORD` env var)
- `--yes` — Skip confirmation prompts

`aura plugin import` and `aura plugin publish` include business capability declarations
from `config/capabilities.json` in the extended manifest sent to the existing platform
importer. Names, included permission codes, tiers and sensitivity are preserved.
Importing a declaration does not assign roles or grant capabilities to members;
role selection, record scope and parameterized policy rules remain separate operations.

### `aura plugin diff [dir]`

Compare local plugin configuration vs remote platform state.

```bash
aura plugin diff . --target http://localhost:5173
```

Options:
- `-t, --target <url>` — Target platform URL (default: `http://localhost:5173`)
- `-u, --user <email>` — Login email
- `-p, --password <password>` — Login password

### `aura mcp serve`

Start the AuraBoot MCP stdio server so Cursor / Claude Code / Codex can use AuraBoot tools directly from the IDE.

The server refuses to start unless the current session has a tenant pinned (see `aura login`). Every tool invocation is logged to `~/.aura/mcp-audit.log`.

**Cursor** — `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

```jsonc
{
  "mcpServers": {
    "auraboot": {
      "command": "aura",
      "args": ["mcp", "serve"],
      "env": {
        "AURA_API_URL": "http://localhost:6443",
        "AURA_TOKEN": "${env:AURA_TOKEN}"
      }
    }
  }
}
```

**Claude Code** — `claude mcp add auraboot --command aura --args "mcp serve"` or `~/.claude/mcp_servers.json`:

```jsonc
{ "auraboot": { "command": "aura", "args": ["mcp", "serve"] } }
```

After editing the config, fully quit and relaunch Cursor / Claude Code — the MCP server list is read once at process start.

Ready-made copies live in [`examples/cursor.mcp.json.example`](./examples/cursor.mcp.json.example) and [`examples/claude-code.mcp_servers.json.example`](./examples/claude-code.mcp_servers.json.example).

The server REFUSES to start if the JWT carries no `tenantId` claim. Run `aura login --tenant <name>` first so writes always land on the intended tenant. Every tool invocation is journaled to `~/.aura/mcp-audit.log` so you can review what an AI session actually did.

**Tool profiles** — the server exposes a **minimal default** and requires high-risk
capabilities to be enabled explicitly (mirrors NocoBase's `x-mcp-packages`). Select
a profile with `aura mcp serve --profile <name>` or the `AURA_MCP_PROFILE` env var:

| Profile | Tools | Use when |
|---|---|---|
| `read` (default) | the 10 read/discovery tools | querying, dashboards, analysis |
| `dsl-authoring` | `read` + `create_model` / `create_page_schema` / `create_command` | building models & pages |
| `full` | everything, incl. `import_plugin` / `rollback_import` | trusted deploy / rollback sessions |

**Tools** (15 total: 10 read + 5 write, all writes default to `dryRun:true`):

| Tool | Tier | Purpose |
|---|---|---|
| `query_entity` | read | Fetch records from any entity model with filters / sort. |
| `run_named_query` | read | Run a NamedQuery for aggregations / dashboards. |
| `list_agents` / `list_tools` | read | Inspect the ACP agent registry. |
| `dispatch_agent` | read | Hand a task off to an agent (Professional license). |
| `ask_aurabot` | read | Forward a natural-language question to AuraBot. |
| `query_dsl_schema` | read | List bundled names or retrieve one versioned schema or capability. |
| `query_dsl_capabilities` | read | Canonical map of supported kinds / blocks / data types — call before generating any schema. |
| `query_existing_models` | read | List models in tenant; call before `create_model` to avoid collisions. |
| `query_page_schemas` | read | List V2 page schemas; call before `create_page_schema`. |
| `describe_command_pipeline` | read | The 20+4-stage pipeline reference (no HTTP, pure docs). |
| `create_model` | author | Create a dynamic model (dryRun-safe). |
| `create_page_schema` | author | Create a V2 page schema (dryRun-safe). |
| `create_command` | author | Create a command definition (dryRun-safe). |
| `import_plugin` | admin | Import a plugin config bundle. |
| `rollback_import` | admin | Roll back a prior plugin import. |

### `aura mcp serve --http` (remote agents)

Serve MCP over **Streamable HTTP** instead of stdio, so a remote agent (or a
hosted / multi-tenant deployment) can connect over the network:

```bash
aura mcp serve --http --port 7878 --profile read
```

**Auth: static token + tenant header.** Each request carries
`Authorization: Bearer <aura-token>`; the tenant is resolved **per request** from
that JWT (the multi-client analogue of the stdio server's startup tenant pin) —
no OAuth flow, reuses your existing CLI token. Requests without a valid
tenant-bearing token get `401`. The server runs stateless: a fresh, profile-scoped,
audited tool registry is built per request against that caller's token, so
different callers never share tenant state. `--profile` / `AURA_MCP_PROFILE` scope
the maximum tool set exactly as for stdio. A caller can add
`x-aura-tools: read|dsl-authoring|full` to narrow its own request below that
server ceiling; a request that tries to widen the ceiling is rejected with
`403`, and an invalid profile is rejected with `400`.

Client config (any MCP client that supports Streamable HTTP), pointing at the URL
with the `Authorization` header set to a token from `aura login`.

### `aura mcp list / add / remove / test / tools`

Manage *external* MCP server connections (the CLI as a client of other servers — distinct from `aura mcp serve` which makes AuraBoot itself a server).

```bash
aura mcp list
aura mcp add slack --transport sse --url http://localhost:3001
aura mcp test slack
aura mcp tools slack
```

### `aura init`

One-shot onboarding for a workspace: install the end-user Skills into your agent
clients **and** wire up the AuraBoot MCP server config, in one command.

```bash
aura init                                   # all clients, under cwd
aura init --client claude,cursor --root .   # explicit clients + root
```

Writes the `mcpServers.auraboot` entry into `.cursor/mcp.json` (Cursor) and
`.mcp.json` (Claude Code), merging with any existing servers. Codex (TOML config)
is reported as a manual step. Then run `aura doctor` to verify.

### `aura doctor`

Verify the setup end to end:

```bash
aura doctor            # human-readable
aura doctor --agent-mode   # JSON: { ok, checks: [{ name, ok, detail }] }
```

Checks: **skills** installed & fresh, **credentials** present, **tenant** pinned,
**backend** reachable (`/actuator/health`). Exits non-zero if any check fails;
offline checks (skills) still report correctly when the backend is down.

### `aura skills`

Install AuraBoot's **end-user Skills** into your agent client (Claude Code / Cursor / Codex).
Skills are the discovery + workflow layer: they tell your agent *when* to use AuraBoot and
*in what order*, and route everything through the `aura` CLI. They never execute writes
themselves — the platform stays the sole authority on permissions.

```bash
aura skills list                                  # the 7 bundled skills
aura skills install                               # into all clients under cwd
aura skills install --client claude --root .      # just Claude Code, explicit root
aura skills update --client claude --root .       # refresh stale copies (install alias)
aura skills check                                 # installed / stale / not-installed
aura skills remove --client cursor
```

Clients and their skill directories:

| Client | Directory |
|---|---|
| `claude` | `.claude/skills/` |
| `cursor` | `.cursor/skills/` |
| `codex` | `.agents/skills/` |

Bundled skills: `auraboot-data-modeling`, `auraboot-ui-builder`, `auraboot-workflow`,
`auraboot-permissions`, `auraboot-runtime-ops`, `auraboot-dsl-gitops`. Add `--agent-mode`
to `list` / `check` for JSON output. `update` is a named alias for the idempotent
installer and overwrites stale bundled copies. Restart the agent client after
install or update so it re-scans the skills directory.

### `aura dsl plan / apply / drift` (desired-state reconciler)

Manage a plugin's DSL as version-controlled desired state. `plan` fingerprints
every resource and diffs it against the last-applied baseline
(`<plugin>/.aura/dsl-state.json`), producing a create / update / destroy plan
with a **risk level**:

| Risk | Meaning |
|---|---|
| `L0` | no changes |
| `L1` | create-only (new resources) |
| `L2` | updates to existing resources |
| `L3` | destroys (deleted/dropped resources) |

```bash
aura dsl plan .                 # what would change vs last apply (+ risk level)
aura dsl plan . --agent-mode    # JSON: { pluginId, hasBaseline, create[], update[], destroy[], riskLevel, changed }
aura dsl drift .                # exit 1 if local DSL drifted from last apply
aura dsl apply . --dry-run      # show the plan without publishing
aura dsl apply .                # publish to the instance, then record the new baseline
aura dsl apply . --yes          # required to approve an L3 (destructive) plan
```

`plan` / `drift` / `apply --dry-run` are fully local. `apply` (without `--dry-run`)
publishes to a reachable instance and needs a running backend; L3 plans are
refused unless `--yes` is passed, aligning with the platform approval gate. A live
`pull` (fetch instance → baseline) and live drift-vs-instance are the next step.

## Plugin Directory Structure

```
my-plugin/
  plugin.json              # Plugin manifest
  config/
    models.json            # Model definitions
    fields.json            # Field definitions
    bindings.json          # Model-field bindings
    commands.json          # Command definitions
    pages.json             # Page schema definitions
    permissions.json       # Permission definitions
    roles.json             # Role definitions
    menus.json             # Menu definitions
    dicts.json             # Dictionary definitions
    i18n.json              # i18n resources
```

Both flat file mode (single JSON array per resource type) and directory mode (one JSON file per resource) are supported.

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `AURA_TOKEN` | JWT for non-interactive auth; bypasses login and `~/.aura/credentials.json` | — |
| `AURA_API_URL` | Overrides backend base URL for all API commands | resolved from `~/.aura/config.json` |
| `AURA_USER` | Login email (used only when `AURA_TOKEN` is not set) | `admin@auraboot.com` |
| `AURA_PASSWORD` | Login password (used only when `AURA_TOKEN` is not set) | `Test2026x` |
| `AURA_DEBUG` | When non-empty, prints a stderr debug line confirming `AURA_TOKEN` is active | — |
| `AURA_MCP_PROFILE` | MCP tool scope for `aura mcp serve`: `read` / `dsl-authoring` / `full` (overridden by `--profile`) | `read` |

Credential priority: `--token` flag > `AURA_TOKEN` env var > `~/.aura/credentials.json` > interactive login.

Example (CI / `reset-and-init.sh`):

```bash
export AURA_TOKEN=$(curl -s -X POST http://localhost:6443/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@auraboot.com","password":"Test2026x"}' \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['jwt'])")

aura status
aura plugin publish plugins/showcase --yes
```

## Development

```bash
cd plugins/cli
pnpm install
pnpm build       # Compile TypeScript
pnpm lint        # Type-check without emitting
npx tsx src/index.ts plugin validate ../pcba-base  # Run directly
```

### Optional backend agent module

`aura status` reports `installationState` independently of service health. An
optional `not_installed` agent is not a backend/auth failure. AI commands perform
schema-v1 application capability discovery before dispatching or opening a stream;
unknown discovery (including legacy 404, authentication/network errors or an
unsupported version) refuses AI actions with a retryable explanation.

Both stdio and HTTP MCP discovery intersect the existing profile with the verified
assembly. Base/unknown assemblies omit `ask_aurabot`, `dispatch_agent`, `list_agents`
and `list_tools`; their handlers also recheck before execution. Generic queries,
DSL authoring and local/external MCP list/add/remove/test/tools remain available.
Only backend MCP push/pull synchronization requires the installed agent. Profiles,
tenant pinning and backend authorization retain their existing authority; an
installed module does not grant any of them. Reconnect after changing assemblies
so the tool list is rediscovered; actions do not reuse persistent installation facts.

## Offline DSL contracts

Use Node 22+ for live tenants with numeric 64-bit IDs. A runtime that cannot
recover the original decimal digits rejects an unsafe ID. Keep tenant IDs as
strings in automation. From the [OSS quick start](../../AGENTS.md), run these
commands in the generated plugin.

```bash
aura schema list
aura schema get field --examples
aura schema get block.table
aura schema get action.command.execute
aura schema get enum.BlockType
aura schema export --dir ./exported
aura --agent-mode plugin validate . --strict
aura test plan .
```

Schema commands and test plans emit JSON. Use the draft-07 schema for a
single resource, or the exported array schemas for config files. Add
`--ide` to plugin init for local VS Code associations. Export to a new
directory. Existing schema files are protected from replacement. Components
and dispatcher surfaces can return capability data only. An empty examples
array means the catalog has no curated example. In MCP use
`query_dsl_schema` with an optional name for the bundled snapshot and
`query_dsl_capabilities` to check the connected instance.

Structural validation cannot determine whether a referenced field is bound
or a permission exists. Use strict checks and pass each declared local
dependency with `--dependency ../path` to validate, build and import. The
directory is for resolution only. Install dependencies separately in version
order. For commands or blocks outside the catalog consult the runtime contract.
Test plan emits candidate cases with `executed: false`. See the
[testing Skill](skills/auraboot-testing/SKILL.md) for behavioral checks.

## Live acceptance

Use an authorized disposable OSS instance with two distinct test tenants,
a local backend, web and BFF, and the core-meta, platform-admin, page-manager
and org-management plugins installed. No additional sandbox service is needed.
Use the existing [deployment](../../DEPLOY.md) and [web test profiles](../../docs/e2e/).
Supply secrets through a private launcher. Never put them in arguments, reports,
source files or browser screenshots. The following names form the configuration
template. Use absolute paths outside the checkout.

| Variable | Value |
|---|---|
| AURA_API_URL | Bare backend origin on localhost or 127.0.0.1 |
| PLAYWRIGHT_BASE_URL | Local web origin for the same stack |
| AURA_TEST_TENANT, AURA_TOKEN | Source tenant decimal ID and installer JWT, also allowed to manage synthetic members |
| AURA_REPLAY_TENANT, AURA_REPLAY_TOKEN | Second disposable tenant ID and installer JWT |
| PW_STORAGE_DIR | Private browser state directory containing admin.json for the source tenant |
| AURA_EVIDENCE_ROOT | New directory under a private existing parent for this run |
| AURA_SECOND_TOKEN | Separate tenant token for MCP, may use the replay token |
| AURA_TEST_MODEL | Model visible only in the source tenant, e.g. a separately installed tickets_sample |

For ordinary development only the target and its login are needed. Run
`aura doctor --development --expect-tenant "$AURA_TEST_TENANT"` before
import. Check health, tenant, plugin management permission, platform version
and registry version. This is a read-only compatibility check. It cannot prove
that every runtime feature or specific operation is authorized.
Use `aura plugin import . --dry-run` to check the local plugin and server
validation result. The displayed counts are local inputs. Review the live
diff and conflict policy separately. With explicit approval, use
`aura plugin import . --yes`. The default import strategy stops on conflict.
Publish is separate and defaults to overwrite.

Run from the repository root after building the CLI, installing the workspace
with pnpm and provisioning Chromium. Use the existing auth project only when
its fixture credentials and tenant match the source. Otherwise supply a
storage state from the authorized test session. Keep authentication state
outside the evidence directory.

```bash
(cd web-admin && pnpm exec playwright test --project=auth --no-deps --workers=1 -g 'authenticate as admin')
(cd web-admin && pnpm exec tsx scripts/test-agent-delivery.mjs)
(cd plugins/cli && npm run test:mcp:live)
node scripts/check-plugin-sdk-consumer.mjs
(cd scripts/ci && python3 -B -m unittest test_open_platform_canary_tools.ReceiverTests)
```

The delivery script creates a unique plugin in both tenants, tests a required
field, submits and edits a ticket, verifies denial with a temporary member,
and suspends that member. It checks the same artifact in the replay tenant,
upgrades only version and title, forces a conflict, then reimports the original
artifact. MCP creates and suspends a separate member. Preserve the tenant and
run namespace on failure. Retire the disposable tenants through their owner
after review. Never run these fixtures against a shared customer database.

For SDK integration run the following with a fresh evidence directory. The
local event fixture requires the isolated E2E backend's loopback receiver
allowance. Keep production network policy unchanged. A failed webhook check
must remain visible even when SDK calls succeed.

```bash
out="$(mktemp -d)"
sh scripts/ci/prepare-open-platform-sdk.sh "$PWD" "$out/sdk"
(cd web-admin && pnpm exec playwright test tests/e2e/settings/open-platform.golden.spec.ts \
  --project=chromium --no-deps --workers=1 --retries=0 \
  -g 'publishes a real model contract|pins a real NamedQuery|persists resource and query grants')
```

## Handoff and recovery

Collect the versioned manifests under the generated namespace's dist directory,
release.json (SHA-256 and dependencies), checks.json, acceptance.json, the
reviewed screenshot and this procedure. Keep fixture-backup.json private.
The test's backup is a synthetic row comparison only. Record the CLI and
platform versions, source revision, test client, and deployment-specific
backup reference. Verify each digest against the approved release inventory
before import. Rebuild from the matching source when using directory import.
The replay script shows how to submit the verified bytes directly.

Stop on an unexpected conflict, missing grant or changed tenant. Freeze writes,
capture import history and compare versions, permissions and row IDs. Only
for the rehearsed metadata-only change with unchanged data, restore the
approved previous manifest using overwrite_safe after verifying ownership.
For schema changes, data loss or destructive migrations use the operator's
tested data and metadata restore procedure. Restore into an isolated target
first. Recheck allowed and denied commands, persisted values, labels and
cross-tenant visibility before reopening writes. Do not assume import rollback
restores application data.

### Run the complete local regression

After installing dependencies and preparing the two tenants, the source-only
model and browser session above, export the table variables. Configure the
existing Playwright profile to point at the same backend and BFF. For example,
set BACKEND_URL, BE_PORT, BFF_PORT, PG_DB and PW_SKIP_WEBSERVER=1 when using
an already running local stack. From the repository root use a private, fresh
output folder for each run.

```bash
out="$(mktemp -d)"
AURA_SKILL_CLIENT=codex AURA_EVIDENCE_ROOT="$out/codex" bash scripts/check-agent-delivery.sh
# Optional offline check of a second installation layout
(cd plugins/cli && AURA_SKILL_CLIENT=claude npm run test:consumer)
```

The complete script writes to both test tenants. The script
stops on failure. Check steps.tsv for step name, exit code and seconds and
review the private logs before sharing any extracts. Compare completed.png
with ordinary.png. The client variable selects a Skill installation layout.
This check does not start an agent client.

### Load only the guidance needed

```bash
aura skills find
aura skills find workflow
aura skills show testing --section 'Design checks'
aura skills install --client codex --only testing,workflow
aura skills check --client codex --only testing,workflow
```

Find returns a short description, section names and SHA-256 for each match.
Show returns one guide or section. Install, update, check and remove accept the
same selection. Unknown selections fail before writing. Omit --only for all.

| Skill | Use for |
|---|---|
| auraboot-data-modeling | Model, field, relation and dictionary design |
| auraboot-ui-builder | Pages, blocks, widget and action selection |
| auraboot-workflow | Commands and execution rules |
| auraboot-permissions | Roles and grants |
| auraboot-testing | Acceptance design, live checks and cleanup |
| auraboot-dsl-gitops | Review and delivery of versioned changes |
| auraboot-runtime-ops | Queries, operations and approvals |

### Machine protocol

For one-shot commands use `--json`, `--agent-mode`, `--format json` or
AURA_AGENT_MODE=1. Read exactly one JSON document on stdout. Check
schemaVersion, command, ok, exitCode, errors and warnings. Existing named
fields stay at the top level, standalone arrays go under data and text-only
results under text. Diagnostics can appear on stderr. Keep both streams
private. The shell rejects machine mode. Supply login credentials via the
environment and specify --tenant if needed. Explicitly confirm plugin import
and publish writes with --yes. MCP serve retains native JSON-RPC framing.

### Repair, diagnose and test

Use `aura plugin fix . --dry-run` to inspect file-relative patches and unresolved items. Use --safe after review. A missing dictionary reference with a known binding and a command action with unambiguous refresh IDs are supported. Boolean refresh, explicit conflicts and invalid results require manual review. Preview `aura plugin migrate . --dry-run` and write a validated copy with `aura plugin migrate . --out ../upgraded`. This handles recognizable legacy V1–3 page wrappers and renamed workflow identifiers. Unknown formats stop the write. Re-run strict validation and verify an empty second preview.

```bash
aura diagnose page pofx_supplier_list -d examples/procurement
aura diagnose command pofx:approve_request -d examples/procurement
aura trace "$TRACE_ID" --log "$AURA_BACKEND_LOG" -d examples/procurement
aura test generate examples/procurement --model pofx_supplier --out web-admin/.aura-tests
aura test run examples/procurement --model pofx_supplier --out web-admin/.aura-tests --yes
```

Use the X-Trace-Id from a response. CLI exec also records a private receipt under ~/.aura/traces when available. Log matching reports selected identifiers, status and failing phase. Keep the raw log private. Tests require the installed purchase example, a quiet test tenant, AURA_API_URL, AURA_TOKEN, AURA_TEST_TENANT, PLAYWRIGHT_BASE_URL and PW_STORAGE_DIR/admin.json. Use --api alone for Node or --playwright alone for Chromium. Output defaults to .aura-tests. Use a trusted project with @playwright/test for browser checks. Both modes create rows. The generator selects the first supported create command with required text inputs. The browser path needs a Chinese list toolbar and menu. Select --model for related records and approval scenarios as described below. Use hand-written fixtures for custom controls. The OSS checkout includes examples/procurement/README.md with this complete workflow.

### Versioned delivery

Use a dedicated business tenant, AURA_API_URL and AURA_TOKEN. A configured CLI session also works. AURA_API_URL overrides --env. The optional --target must agree with the configured origin. Pass --expect-tenant for the live reconciliation path. The legacy diff without that flag retains its original comparison behavior.

```bash
aura plugin deps . --dependency ../base
aura plugin diff . --dependency ../base --expect-tenant "$AURA_TEST_TENANT"
aura plugin plan . --dependency ../base --expect-tenant "$AURA_TEST_TENANT"
# After review, set APPROVED_PLAN to the accepted planDigest.
aura plugin apply . --dependency ../base --expect-tenant "$AURA_TEST_TENANT" --approve "$APPROVED_PLAN" --yes
aura plugin verify . --dependency ../base --expect-tenant "$AURA_TEST_TENANT"
```

Declare dependencies by ID or objects with pluginId and a semver version range. Repeat --dependency for local candidates and transitive dependencies. The resolver prefers the highest compatible combination and rejects missing or unused dependencies and cycles. Platform bounds require read access to /actuator/info. Review changes and risks, including permission expansion. An apply dry run returns the plan. The digest binds origin, tenant, versions, desired manifests and exported state. A changed plan needs fresh review.

Each changed plugin is imported as a whole in dependency order and read back. Unchanged plugins are skipped. A multi-plugin release can partially commit. If a step fails, run verify and review a new plan. Deletes, role metadata changes, live grant drift, downgrades and risky field migrations are blocked. Same-version changes are limited to explicitly approved grant synchronization. Add optional fields in a new version before copying historical data. Verification compares known exported resources, declared values and live role grants. The server adds defaults and omits some metadata such as permission module. Unsupported resource families fail closed. Run business checks to establish runtime behavior.

### Reversible text backfill

For small, quiet datasets, use an authorized identity with full unmasked access to the intended rows. Select two bound text fields on one model and a dedicated update command accepting only the destination with no business side effects. Review all command hooks first. The source is preserved. Only empty (null or absent) destinations with non-null sources are eligible. Supply dependency directories if needed.

```bash
args=(. --model customer --from legacy_name --to label --command demo:set_label
      --backup "$PRIVATE_DIR/customer.json" --expect-tenant "$AURA_TEST_TENANT")
aura plugin migrate-data "${args[@]}" --dry-run
# Store the reviewed backupDigest separately as APPROVED_BACKUP.
aura plugin migrate-data "${args[@]}" --yes --approve "$APPROVED_BACKUP"
# Recovery only, after verifying the original digest and release.
aura plugin restore-data "${args[@]}" --dry-run
aura plugin restore-data "${args[@]}" --yes --approve "$APPROVED_BACKUP"
```

The new 0600 journal contains plaintext row IDs, versions and source values. Protect it like the original data. Each update uses expectedVersion and reads back the record through the list API. Restoration clears only matching copies at the expected version. Stop for manual review on concurrent changes. This is a compensating operation. It does not revert schema changes or external effects. Use a fresh backup path on every retry. The OSS rehearsal runs with AURA_UPGRADE_WRITE=yes, AURA_REPLAY_TENANT and AURA_REPLAY_TOKEN in addition to the first tenant credentials via `node scripts/test-agent-upgrade.mjs` from the checkout root. It installs synthetic plugins and retains synthetic data in the first tenant.

### Extended contracts

`aura schema get <name> --examples` accepts the singular contract name or resource key below. Use `aura schema export --dir ./contracts` for the corresponding array schemas. The MCP query tool uses the same catalog. Source files live in config or at the declared resourceDirs path.

| Contracts | Manifest keys |
|---|---|
| agentDefinition, agentTemplate | agentDefinitions, agentTemplates |
| automation, capability | automations, capabilities |
| conditionFragment, decisionDefinition, eventPolicy | conditionFragments, decisionDefinitions, eventPolicies |
| dashboard, pageContribution, savedView | dashboards, pageContributions, savedViews |
| fieldMask, notificationTemplate | fieldMasks, notificationTemplates |
| rule, slaConfig | rules, slaConfigs |

The file aliases saved-views, page-contributions, notification-templates and sla are accepted. Choose a single source per family. See the [lifecycle audit](LIFECYCLE.md) for the 29 families, update strategies, readback and uninstall limits. The current OSS backend accepts numeric rules and deadline policies. Inline DRL or plugin-relative ruleContentFile requires a workflow provider supporting validation and evaluation. Calendar, suspend and BPM-specific rule bindings need the BPM importer.

### Related and approval scenarios

Use `aura test generate . --model <model> --api` with a specific model. The generator orders required PID references, builds text, dictionary and numeric inputs, and follows the initial state through submission and approval. A return transition exercises rejection and resubmission. It checks has_children, line multiplication, parent sums, denied approval and repeated approval. Ambiguous create commands, cyclic required references and unsupported aggregate formulas fail before writes.

Set AURA_API_URL, AURA_TEST_TENANT and AURA_TEST_AUTHOR. For approval cases supply AURA_TEST_REVIEWER with distinct permissions. Use `aura test run . --model <model> --api --yes`. Add --playwright to both commands to run a separate scenario and verify the reloaded record in the browser. See the procurement example for fixture setup. Use a fresh --out for each scenario.

### Approve role changes

For an existing plugin-owned custom role, review the exact before and after permission codes in each grantUpgrades entry. Confirm the tenant, plugin PID, version and role identities. If the change is authorized, use the plan digest with the matching backend.

```bash
aura plugin apply . --expect-tenant "$AURA_TEST_TENANT" --approve "$APPROVED_PLAN" --yes --sync-role-grants
aura plugin verify . --expect-tenant "$AURA_TEST_TENANT"
```

The server requires administrator status and role management permission. It compares live grants to the prior import snapshot under a tenant lock. Additions and removals preserve retained bindings. A batch failure rolls back all grant and snapshot changes for that plugin. Plugin import and grant synchronization are separate commits. If the import already succeeded, review a fresh plan and retry the outstanding grants at the installed version. Ordinary imports preserve existing tenant authorization. Manual changes, system and default roles and scoped policy changes require separate review. Never clear drift by blindly overwriting tenant permissions.

To rehearse with a synthetic plugin and existing session, set AURA_UPGRADE_WRITE=yes and run `node scripts/test-agent-role-upgrade.mjs` in a disposable tenant with AURA_API_URL, AURA_TEST_TENANT and AURA_TOKEN. The fixture suspends its test member and leaves the plugin for inspection.

### Trace a procurement change

```bash
aura plugin validate ./next --strict --json
aura plugin impact ./next --against ./previous --json
aura plugin plan ./next --expect-tenant "$AURA_TEST_TENANT" --json
```

Strict validation checks computedFields, transition guards and side-effect conditions without executing expressions. Use bound fields, #qty, #payload.qty or #payload['qty']. Guards use declared payload inputs when provided. Use parentheses, arithmetic, comparisons, boolean operators, ternaries and explicit defaults such as (#qty ?: 0) * price. Methods and functions are unavailable. Errors give the resource pointer and a zero-based UTF-16 offset. The portable checker uses declared types and explicit optionality. Runtime data, numeric precision and dynamic division still require tests.

Impact compares two local versions of the same plugin. It traces changed or removed fields, commands and permissions through explicit references. Each affected target includes a shortest path with before/after JSON pointers. A single edge means direct use. Declare external consumers under metadata.integrations with a unique id, commandCode, modelCode and fields. Tenant-pinned plan and diff use exported snapshots and the proposed declarations. Use both local versions to include removed integration metadata. Dynamic lookups, other plugins and external code require separate review.

### Evaluate installed policies

POST /api/plugins/{pluginId}/rules/{ruleCode}/evaluate with a tenant bearer token, command execution permission and a JSON body containing version and numeric facts. Numeric operators are gt, gte, eq, lt and lte. The result contains matched and the selected string value. POST /api/plugins/{pluginId}/sla/{slaKey}/evaluate with the same body plus startedAt and optional asOf in UTC. DURATION uses integer minutes. RULE selects minutes from a numeric rule. The response includes dueAt, deadlineMinutes, breached and reached warnings. Evaluation is synchronous and does not send notifications. Check the installed version on 409, tenant and key on 404, and facts or time range on 422. See examples/procurement in the OSS checkout for a complete rehearsal.

### Generate multi-role business tests

Use an isolated, disposable tenant. Start with the [suite schema](templates/business.schema.json) and the procurement award example in the OSS checkout. The generator resolves the command graph from local config files. Declare actors, fixture aliases and expected paths explicitly. No credentials belong in the input, plugin or output directory.

```bash
aura plugin validate ./purchase --strict --json
aura test generate ./purchase --suite ./purchase/award-suite.json --api --out ./checks --json
aura test run ./purchase --suite ./purchase/award-suite.json --api --out ./checks --yes --json
```

Review checks/suite.json and checks/create.test.mjs before authorizing writes. Use a trusted directory. A changed file blocks execution. Set AURA_API_URL, AURA_TEST_TENANT and AURA_TEST_ACTORS privately. The latter is a JSON object mapping full role codes to distinct scoped JWTs. Supply AURA_REPLAY_TENANT and AURA_REPLAY_TOKEN for another tenant on the same server where these models are absent. The runner checks identities, relevant operation grants and numeric branch results before creating data. Use plugin verify separately to compare deployed declarations. A successful CLI run returns counts under summary.

| Input | Meaning |
|---|---|
| roles | At least two plugin roles. Each exercised command needs one authorized role among the selected roles. Model read checks support explicit read grants, self visibility for another creator and denied reads. |
| rows | Give each fixture a unique id, model and values. PID references use another fixture id. Provide all non-text inputs. Leave a text input of length at least 12 for the generated run marker. Each model needs one create and one delete command. |
| path, route | Ordered state transition codes and optional numeric rule with an input field and result-to-entry mapping. Model joint and alternative approvals as explicit states and permissioned edges. Include both voting orders and separate serial controls. |
| race, stale, replay | Two simultaneous commands sharing a version, a stale-version command and a repeated create with a clientRequestId. Provide serial paths for both race commands before the race row. |
| rollback, protectedField | A sandbox-only transition with a failing create_record side effect and a fixed initial field whose client override must be ignored. |
| checks | Compare a named row's persisted field to a scalar value before cleanup. |
| cascade, nativeCascade, unrelated | A graph for child-first deletion, an optional separate hard-delete parent with declared cascadeDelete edges and an independent control row. Keep these groups disjoint. |

The runner checks live PID references, sums after child deletion, native cascade outcomes and denied mutations. Finally it removes tracked rows in reverse order after matching their PID and marker. Soft-deleted rows can remain in physical storage. Forced termination, timeouts and lost create responses can interrupt cleanup. Inspect the disposable tenant in those cases. A failed test never justifies deleting unrelated data.
