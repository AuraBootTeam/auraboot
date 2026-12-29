---
name: auraboot-dsl-gitops
description: Use only when the user explicitly wants a GitOps / version-controlled DSL workflow — comparing local plugin config against a live instance and publishing changes deliberately. This is the advanced, explicit path; ordinary "create a page/model" requests use the data-modeling / ui-builder skills instead.
---

# AuraBoot DSL GitOps (advanced)

Manage an AuraBoot instance's config as version-controlled DSL. **Use this only when the user explicitly asks for YAML/DSL/GitOps/diff/publish** — otherwise author directly with `auraboot-data-modeling` / `auraboot-ui-builder`.

## Before you start

Local files can be authored offline. For live MCP discovery start with the read profile. Only use dsl-authoring for authorized creation, preview first and confirm the target tenant before writing.

```bash
# Live instance only: aura status && aura doctor
aura plugin --help
```

## Inspect desired vs live

```bash
aura dsl status              # local plugin health: counts, score, orphans, issues
aura dsl diagnose            # full diagnostic (14 checks)
# Live instance only: aura plugin diff .
```

## Review changes before any write

```bash
aura plugin validate . --agent-mode
aura dsl plan .
aura dsl drift .
aura plugin build .
```

Plan and drift use the local baseline. Compare the live diff separately. If there is no baseline, review the target and inspect `aura dsl pull --help` before adopting it. Review `aura dsl apply --help` only after confirming the tenant, conflicts, backup and explicit authorization. Publishing defaults to overwrite. Never assume an approval gate will prevent a write. Verify the resulting live state and retain recovery instructions.

## Tenant-pinned releases

Use `aura plugin deps . --dependency ../base` for declared dependencies. Repeat --dependency for candidates throughout the graph. Omit it for standalone plugins. Preview `aura plugin fix . --dry-run` and `aura plugin migrate . --dry-run` before changing files. Keep a validated migration copy via --out.

For a standalone plugin run `aura plugin plan . --expect-tenant "$AURA_TEST_TENANT"`. Inspect steps, grantDrift, blocked and planDigest. After authorization use `aura plugin apply . --expect-tenant "$AURA_TEST_TENANT" --yes --approve "$APPROVED_PLAN"` followed by `aura plugin verify . --expect-tenant "$AURA_TEST_TENANT"`. Stop on drift. Retain the reviewed digest and the private backup separately when copying data with migrate-data. Follow the CLI guide for recovery.

## Existing role grants

Review grantUpgrades.before and grantUpgrades.after for each role. Stop on grantDrift. Use --sync-role-grants only on plugin apply with the reviewed digest and explicit authorization for all grant additions and removals. Requires a tenant administrator with role management permission. Verify after applying. A partial import requires a fresh plan before retrying.

## Hand off a release

Record the CLI and platform versions, tenant, plugin version, artifact checksum, plan digest, actual changes and independent business readback. Save backup references privately. After conflicts or partial failure, read live state again and obtain approval for the revised plan. Test recovery on disposable data, comparing IDs, totals and grants. Restoring plugin definitions alone cannot undo data writes or external events.
