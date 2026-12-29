---
name: auraboot-data-modeling
description: Use when creating or changing AuraBoot data models — models, fields, bindings, dictionaries. Guides you through the aura CLI + MCP tools to design a model, avoid code/name collisions, and validate before importing.
---

# AuraBoot Data Modeling

Design and evolve dynamic models on an AuraBoot instance. **You navigate and author config; the `aura` CLI and MCP tools do the actual writes** — never hand-edit the database or hand-roll HTTP calls.

## Before you start

Local files can be authored offline. For live MCP discovery start with the read profile. Only use dsl-authoring for authorized creation, preview first and confirm the target tenant before writing.

1. For online work, confirm the instance is reachable and you are authenticated to the right tenant:
   ```bash
   aura status        # health + connection
   aura doctor        # skills + MCP + tenant pinned + command service reachable
   ```
2. First time using any command, read its help: `aura dsl --help`, `aura plugin --help`.

## Discover before you create (avoid collisions)

Offline, use the bundled schemas and inspect local resources with `aura dsl list models`. Recheck instance capabilities before import.

- `query_dsl_capabilities` (MCP) — the canonical map of supported kinds / block types / data types. For online work call this before generating a schema so you only use real capabilities.
- `query_existing_models` (MCP) — list models already in the tenant. **Call before `create_model`** so you don't collide with an existing model code.

## Author

- Scaffold a model + fields locally:
  ```bash
  aura dsl scaffold model <model_code> --fields "name:TEXT,status:SELECT,owner:REFERENCE:sys_user"
  aura dsl inspect model <model_code>     # cross-references
  aura dsl deps <model_code>              # dependency graph
  ```
- Or create directly on the instance with the `create_model` MCP tool (defaults to `dryRun:true` — inspect the preview, then set `dryRun:false`).
- Fields need a physical binding to become real columns. Keep `fields.json` and `bindings.json` in sync (a field with no binding has metadata but no column).

## Validate before import (fix a whole batch at once)

```bash
aura plugin validate . --agent-mode
```

Returns aggregated JSON `{ ok, errorCount, errors[] }`; each error carries `code`, `message`, and where available `path` / `expected` / `agentInstruction`. Fix every error in one pass, then re-run. Do not import while `ok:false`.

## Then

Hand off to `auraboot-ui-builder` to build pages over the model, or `auraboot-workflow` to add commands.

## Check a relation end to end

Use the CLI and bundled Skills for DSL development. No SDK or repository is required. Inspect `aura schema list` and `aura schema get field --examples` before declaring a relation. Resolve both model codes, stored key and display field against the actual definitions. Check the same codes in command inputs, pages and grants with `aura plugin validate . --strict` and `aura dsl diagnose`. A JSON Schema match alone cannot prove the lookup resolves. Link two parents to separate children and verify reassignment or deletion updates only the intended total.
