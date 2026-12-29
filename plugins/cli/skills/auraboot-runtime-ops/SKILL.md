---
name: auraboot-runtime-ops
description: Use when operating a live AuraBoot instance — querying data, running commands, analyzing results, and handling human-in-the-loop approvals. Guides you through the aura CLI runtime commands for day-to-day operations.
---

# AuraBoot Runtime Ops

Operate a live instance: read data, run commands, review agent runs and approvals. **Reads are free; writes go through commands and may require approval.**

## Before you start

```bash
aura status && aura doctor
```

## Query and analyze

```bash
aura query <entity> -f status=OPEN -f 'amount>1000' -n 50      # JSON, pipeable
aura query <entity> --nq <named_query_code>                  # aggregations / dashboards
aura query <entity> | aura analyze "summarize by owner"      # stdin -> AI -> stdout
```

Installed domain shortcuts can extend the generic CLI. Core examples include `aura finance invoices` and `aura inventory low-stock`; use `--help` to discover what the current installation exposes.

## Run commands

```bash
aura exec <plugin>:<command_code> --set field=value --dry-run   # preview
aura exec <plugin>:<command_code> --set field=value            # execute
```

## Agents, runs, and approvals (human-in-the-loop)

```bash
aura ops agents list
aura ops runs list
aura ops approvals list                    # pending agent actions
aura ops approvals approve <pid>
aura ops approvals reject <pid> -r "reason"
aura ops audit list                        # governance / compliance trace
```

High-risk agent actions pause for approval — approve or reject them explicitly rather than widening permissions to bypass the gate.

## Resolve an uncertain write

Before retrying an uncertain write, verify tenant and actor, then correlate the trace ID with an authorized log and read back the affected record and downstream effects. Reuse the original request key only when the command supports idempotency and the payload is identical. If the outcome remains ambiguous, stop and report it. Share sanitized IDs and outcomes only, excluding tokens, raw logs and browser storage.
