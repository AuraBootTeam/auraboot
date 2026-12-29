---
title: Troubleshoot an agent workflow
type: system-reference
status: active
created: 2026-12-29
---

# Troubleshoot an agent workflow

Start at the first failed step. Save the CLI version, working directory relative to the project, exit code and sanitized diagnostics.

| Symptom | Next check |
|---|---|
| Missing command or Skill | Run `command -v aura`, `aura --version` and `aura skills check --client codex --root .` from the installation root. Match your client. Check local help before following main. |
| Schema accepts the file but strict validation fails | Inspect path, expected and agentInstruction. Check resourceDirs, physical bindings, command input codes and permissions. Run `aura dsl diagnose` in the plugin. |
| Button renders but nothing changes | Run `aura diagnose page <code> -d .` and `aura diagnose command <code> -d .`. Inspect the actual command request, targetRecordPid and persisted value after reload. |
| An upgrade works only for administrators | Compare grantDrift and grantUpgrades, recheck member scope and follow [grant review](delivery.md). |
| Generated checks refuse to run | Check plugin version, generated file integrity, selection flags and actor mapping. Regenerate in a new output directory and review the diff. |
| Tenant mismatch, conflict or uncertain write | Stop. Verify actor and target. Read back effects before any retry. Correlate X-Trace-Id using `aura trace <id> -d . --log <authorized-log>`. Keep raw logs private. |
| API passes but UI is unverified | Check browser dependencies, session identity, routes and translated labels. Report browser coverage as unrun until [tested](testing.md). |

Escalate with a minimal fixture, expected and actual outcomes, and the first failing command stripped of credentials. Never attach browser state, private backups or raw authorization headers.
