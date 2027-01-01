# Changelog

All notable changes to `@auraboot/cli`. Format follows [Keep a Changelog](https://keepachangelog.com/) and the project uses [Semantic Versioning](https://semver.org/).

## 2.0.2 — Independent application delivery

- Include translations and plugin dependencies in application delivery checks.
- Improve command metadata handling and upgrade comparisons for existing applications.
- After upgrading, run `aura skills check --client codex --root .` in your project. Use `claude` or `cursor` for those clients.

## 2.0.1 — Agent workflow guidance

- Back up local edits, then run `aura skills update --client codex --root .` and `aura skills check --client codex --root .` from your workspace after upgrading. Substitute claude or cursor as needed.
- Add an npm quickstart and expand all seven Skills with relation, approval, access, recovery and readback checks.

## 2.0.0 — Agent development and delivery

### Breaking
- New sample plugins generate model-prefixed field codes and uppercase permission namespaces. Existing files are unchanged. Command scaffolding leaves state transitions to authors who can specify a valid target or rules.
- Workbench action errors now block validation and packaging. For command.execute use reload instead of refresh.
- Local init, build, validate and plan support versioned JSON reports. JSON init runs without prompts.
- **Removed top-level `aura mcp-server` command.** The MCP stdio server is now invoked via the subcommand `aura mcp serve`. There is **no alias and no deprecation warning** — this is a hard rename per the AuraBoot dev-stage breaking-change rule. Any existing Cursor / Claude Code / Codex configuration that points to `aura mcp-server` must be updated to `["mcp", "serve"]`.

### Added
- Trace field, command and permission changes with `plugin impact`. Treat removed field limits as migration risks during tenant-bound delivery.
- Generate multi-role API suites with `test generate --suite`, including approval branches, permission checks, competing writes, rollback and fixture cleanup.
- Document all 29 resource lifecycles and support numeric rule and SLA evaluation with a matching backend.
- Add fourteen resource schemas, generated reference and approval scenarios, and explicit synchronization of reviewed plugin role grants.
- Discover individual Skill sections, generate API and Playwright checks, and diagnose page, command and trace failures.
- Review safe DSL patches, migrate legacy copies and resolve versioned dependencies. Preview tenant-bound releases, verify live grants and recover text backfills using a private journal.
- Machine mode provides one versioned JSON result for each one-shot invocation.
- Inspect bundled DSL schemas and capabilities via `aura schema list/get/export` or the read-only `query_dsl_schema` tool. Configure editor associations with `plugin init --ide`.
- Check local references using `plugin validate --strict` and explicitly declared dependency directories. Generate offline cases with `aura test plan` and the auraboot-testing Skill.
- Check the target with `doctor --development --expect-tenant` before a live import.
- `aura mcp serve` subcommand starts the AuraBoot MCP stdio server.
- Multi-tenant pin: the server now refuses to start unless the current JWT carries a `tenantId` claim, preventing AI writes against the wrong tenant.
- Local audit log at `~/.aura/mcp-audit.log`: every tool invocation records timestamp, tenant, duration, and success/error.
- New read-only MCP tools for write-tool context: `query_dsl_capabilities`, `query_existing_models`, `query_page_schemas`, `describe_command_pipeline`.
- `ApiClient.put<T>(path, body)` and `ApiClient.delete<T>(path)` helpers (paving the way for write tools in W2).
- `aura skills update` as a named alias for the idempotent Skills installer, so stale client copies can be refreshed explicitly.
- Streamable HTTP callers can narrow the server's MCP profile per request with `x-aura-tools`; the startup profile remains a non-widenable capability ceiling.

### Fixed
- Generated table columns carry dictionary references. Import validates the extended manifest inputs locally and stops on conflicts by default.
- MCP sessions preserve exact numeric tenant identity and refuse ambient reauthentication on revocation.
- `aura dsl scaffold model/pages` now emits importable flat V4 list/form/detail pages, canonical lower-case field types, working menu/page links and create navigation, and idempotently upserts page keys.
- Published tarballs now include the validation schemas and DSL registry, so `aura plugin validate` no longer silently skips structural or enum checks outside the monorepo.
- Publish completion links now use the plugin's first visible menu path instead of a hard-coded sample URL.

### Internal
- Refactored MCP server to use a central `ToolRegistry` (`src/mcp/registry.ts`) so each tool is one file under `src/mcp/tools/read/` (and, in W2, `src/mcp/tools/write/`). Behavior of the original 6 read tools is unchanged.
- Centralized every agent-native mutation endpoint in `WRITE_ROUTES` and added a structural gate that prevents MCP write tools from opening their own transport or embedding mutation paths.
- Aligned shipped plugin fixtures and the validation schema for lowercase `modelType`, page `recordSource`, permission `policySchema`, and capability resource directories; unsupported localized command descriptions now live in `extension.localizedDescriptions`.
