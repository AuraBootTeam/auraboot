---
title: Review and deliver a plugin
type: system-reference
status: active
created: 2026-12-29
---

# Review and deliver a plugin

From the plugin directory use auraboot-dsl-gitops for release steps and auraboot-runtime-ops for readback. Obtain the target API origin, exact tenant ID and installer credentials privately. Use a compatible test instance. Start MCP with the read profile and authorize authoring separately.

```bash
set -eu
: "${AURA_TEST_TENANT:?set a disposable tenant ID}"
aura doctor --development --expect-tenant "$AURA_TEST_TENANT"
aura plugin diff .
aura plugin plan . --expect-tenant "$AURA_TEST_TENANT"
```

Stop on a tenant mismatch, unexpected live changes, blocked plan or grant drift. Review dependencies, migrations, grantUpgrades.before and grantUpgrades.after. Resolve local role changes with the owner. A changed plugin definition may leave existing grants untouched. Record the planDigest and backup location. Rehearse recovery before risky changes.

Only after approval of this tenant, version and exact plan set APPROVED_PLAN to the reviewed digest. For a standalone install run the following in the same shell.

```bash
aura plugin apply . --expect-tenant "$AURA_TEST_TENANT" --yes --approve "${APPROVED_PLAN:?review the plan first}"
aura plugin verify . --expect-tenant "$AURA_TEST_TENANT"
```

For existing grant changes explicitly authorize all additions and removals before adding `--sync-role-grants` to apply as a tenant administrator with role management permission. Verify as a freshly authenticated affected member. Test both allowed and revoked operations. On conflict or partial failure inspect live state and review a fresh plan before retrying.

## Hand off the result

- Identify the source revision, CLI and platform versions, plugin ID and version, artifact digest, tenant identifier and approved plan digest.
- Separate offline validation, import, [business tests](testing.md), browser results and recovery. Label each passed, failed, blocked or unrun. Include sanitized trace IDs and any retained fixtures.
- Document restoration order and who holds the backup. Test a restore on disposable data and compare record IDs, totals and grants. Reverting definitions alone cannot reverse payments or external events. See [lifecycle limits](../../../plugins/cli/LIFECYCLE.md).
