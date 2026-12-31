# Working with AuraBoot from this repository

For **Agent + DSL applications**, start with [the published CLI and seven bundled Skills](docs/system-reference/agent/README.md). No SDK is required. Use the installed CLI's help and schemas for its version. Follow [development](docs/system-reference/agent/development.md), [business tests](docs/system-reference/agent/testing.md) and [delivery](docs/system-reference/agent/delivery.md). For errors use [troubleshooting](docs/system-reference/agent/troubleshooting.md). Package maintainers have a separate [release checklist](docs/system-reference/agent/maintainers.md).

For source work use this checkout alone. Start with the offline path for plugin work. A running
instance and credentials are needed only for live discovery, integration and
acceptance. Run shell examples in Bash from the repository root.

## Build the CLI and try a disposable plugin

Use Node 22 LTS or newer and npm with public registry access. The CLI build copies the sibling schemas.
Keep the whole checkout for source tests, including platform test fixtures.

```bash
set -eu
repo="$PWD"
(cd plugins/cli && npm ci --ignore-scripts --no-audit --no-fund && npm run build && npm test)
# Exercise the installed package outside this repository.
(cd plugins/cli && npm run test:consumer)
# For interactive development, point this shell at the same CLI build.
aura() { node "$repo/plugins/cli/dist/index.js" "$@"; }
demo="$(mktemp -d)"
cd "$demo"
aura skills install --client codex --root .
aura skills check --client codex --root .
aura schema list
aura schema get command --examples
aura --agent-mode plugin init tickets --ide --non-interactive --plugin-id com.acme.tickets \
  --namespace tickets --display-name Tickets --plugin-type config
cd tickets
aura dsl scaffold commands tickets_sample
aura dsl scaffold pages tickets_sample
aura --agent-mode plugin validate . --strict
aura test plan .
aura --agent-mode dsl diagnose
aura --agent-mode dsl plan .
aura --agent-mode plugin build .
ls dist
cd "$repo"
```

Use claude or cursor as the client when appropriate. A shell function is local
to this shell. For MCP clients configure the absolute Node executable and
absolute dist/index.js followed by mcp serve. See [CLI](plugins/cli/README.md).
Inspect the JSON body as well as exit status. The generated sample
should have no diagnostic messages. For explicit state transitions, supply a
target or rules. Confirm permission codes against the target before import.

## Choose the next check

- **Plugin authors** — compare [golden-path](plugins/golden-path/README.md).
  Use DSL for CRUD. Inspect [schemas](plugins/schemas) and the
  [action catalog](plugins/schemas/dsl-action-catalog.json). Workbench
  command.execute uses args.command and args.reload. Table actions have a
  different format. Keep field bindings, command inputs, permission codes,
  menu routes and translations consistent. Run node scripts/check-dsl-actions.mjs
  at the repo root after changing in-tree actions.
- **Integrators** — start with the [SDK](packages/open-platform-sdk/README.md)
  and [HTTP and event guide](web-admin/public/docs/open-platform-integration.html).
  Test scoped access, request correlation, duplicate delivery and rejection.
  Keep credentials outside source, logs and bundles.
- **Contributors** — see [CONTRIBUTING](CONTRIBUTING.md). Run focused Gradle
  tests for backend changes. For a configured test instance use the
  [Web profiles](docs/e2e/) from web-admin, e.g. pnpm test:oss.
  Verify both allowed and denied operations and read records back after reload.

## Before handing off

Use [deployment instructions](DEPLOY.md) for an isolated test instance. Verify
the URL, tenant and identity with `aura doctor --development --expect-tenant "$AURA_TEST_TENANT"`.
See the [live acceptance procedure](plugins/cli/README.md#live-acceptance) for the two-tenant replay. Start MCP with
the read profile. Grant dsl-authoring only for authorized creation. Preview
writes first. Compare live plugin diff separately from the local baseline plan.
Do not publish, overwrite or remove data without explicit authorization.

Record the source revision, tool versions, artifact digest, tested scenarios,
failures and unrun checks. Include install and recovery instructions. An
offline bundle alone proves neither successful import nor working UI.
See the [delivery matrix](docs/system-reference/oss-agent-delivery.md).

## Continue from a sample to a release

- Run `aura skills find testing` and `aura skills show testing --section 'Generated checks'` for executable tests. The [purchase example](examples/procurement/README.md) covers two roles, rejection, resubmission, computed totals and delivery to a receiver.
- Use `aura plugin fix . --dry-run` for repair proposals and `aura plugin migrate . --dry-run` for version changes. Review unresolved items before writing.
- Follow the [versioned delivery guide](plugins/cli/README.md#versioned-delivery) for dependency resolution, tenant checks, drift review, approved apply, readback, data copy and recovery. Keep journals, tokens and browser storage private.

## Related records and role upgrades

For reference chains and approval checks choose --model explicitly in test generate and test run. Follow the [two-role fixture](examples/procurement/README.md#generate-the-two-role-scenario). For existing roles, review [grant changes](plugins/cli/README.md#approve-role-changes) and require explicit authorization before adding --sync-role-grants. Stop on grantDrift.

## Design proposals

See the [Form Studio interactive design and review scenarios](docs/system-reference/form-studio/README.md) for the V5 candidate.
