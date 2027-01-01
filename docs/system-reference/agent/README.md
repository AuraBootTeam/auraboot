---
title: Build an AuraBoot application with an agent
type: system-reference
status: active
created: 2026-12-29
---

# Build an AuraBoot application with an agent

Use **@auraboot/cli and its seven bundled Skills** for Agent + DSL development. No SDK, platform checkout or login is required to author, validate or package a configuration plugin. You need npm access for installation. Live integration requires a compatible instance and authorized test identities.

## Use pnpm in a new application directory

Use Node 22 LTS or newer and pnpm. Skip `pnpm init` for an existing pnpm project. Keep one lockfile in the project. Choose this route or the npm example below.

```sh
pnpm init
pnpm add -D -E --ignore-scripts --registry=https://registry.npmjs.org @auraboot/cli@2.0.2
pnpm exec aura --version
pnpm exec aura skills install --client codex --root .
pnpm exec aura skills check --client codex --root .
```

Prefix subsequent CLI commands with `pnpm exec`, for example `pnpm exec aura plugin init --help`. Installing the CLI does not start a platform instance.

## Start without a checkout

Use Bash, Node 22 LTS or newer and npm. Run once from a writable parent directory. Choose codex, claude or cursor for both client flags. The steps create a new project and install the Skills in that workspace.

```bash
set -eu
mkdir tickets-lab
cd tickets-lab
npm init -y >/dev/null
npm install --save-dev --save-exact --ignore-scripts --registry=https://registry.npmjs.org @auraboot/cli@2.0.2
export PATH="$PWD/node_modules/.bin:$PATH"
aura --version
aura skills install --client codex --root .
aura skills check --client codex --root .
aura skills find testing
aura skills show testing --section 'Design checks'
```

Open tickets-lab as the agent workspace. Keep package.json and the lockfile. When returning to the project run `npm ci --ignore-scripts` if dependencies are missing, then `export PATH="$PWD/node_modules/.bin:$PATH"` from tickets-lab in each shell. Confirm the version and seven installed Skills.

## Upgrade from 2.0.0 or 2.0.1

The [2.0.2 package](https://www.npmjs.com/package/@auraboot/cli/v/2.0.2) checks translations, plugin dependencies and command metadata when comparing an application with its installed version. It includes [all seven Skills](../../../plugins/cli/skills). Upgrading the CLI leaves existing project copies in place. Back up custom edits first. From the project root, use your installed client name throughout.

```bash
npm install --save-dev --save-exact --ignore-scripts --registry=https://registry.npmjs.org @auraboot/cli@2.0.2
export PATH="$PWD/node_modules/.bin:$PATH"
aura skills check --client codex --root .
aura skills update --client codex --root .
aura skills check --client codex --root .
```

Inspect the report after updating. All seven entries should be installed and up to date. Use local help for supported commands.

## Choose a task

| Goal | Start here | Evidence to request |
|---|---|---|
| Build a plugin offline | [Development](development.md) | Strict check, diagnostics, plan, bundle |
| Test a business flow | [Testing](testing.md) | Role and tenant controls, persisted outcomes, cleanup |
| Install or upgrade | [Delivery](delivery.md) | Reviewed target and plan, verification, recovery |
| Resolve a failure | [Troubleshooting](troubleshooting.md) | First failed check and sanitized reproduction |
| Integrate an external system | [HTTP and events](../../../web-admin/public/docs/open-platform-integration.html) or [optional client SDK](../../../packages/open-platform-sdk/README.md) | Scoped access, duplicate handling, trace correlation |
| Contribute code | [Source setup](../../../AGENTS.md) and [contributor guide](../../../CONTRIBUTING.md) | Focused tests and installed package checks |

Use plugin SDK packages only for code extensions that import them. Check [package availability](../oss-toolchain-release.md) separately. Maintainers can follow the [release checklist](maintainers.md).

## First task for your agent

> Work inside this project. Read the installed Skills and look up the command schema. Build the tickets example in the development guide. Report errors, warnings, proposed changes and the bundle path. Stop before contacting an instance. List what remains untested.
