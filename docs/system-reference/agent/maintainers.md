---
title: Maintain the agent toolchain
type: system-reference
status: active
created: 2026-12-29
---

# Maintain the agent toolchain

Use the [release procedure and package matrix](../oss-toolchain-release.md) for versions, first registration, approval and recovery. Routine DSL users start with [the CLI](README.md).

1. Check the [source quickstart](../../../AGENTS.md). Run `npm run prepublishOnly` from plugins/cli and test the same packed archive with `AURA_SKILL_CLIENT` set to codex, claude and cursor in separate clean projects via `npm run test:consumer -- /absolute/path/to/archive.tgz`. Verify help, installed Skill content, bundled schemas and templates. Directory checks do not evaluate live agents.
2. Mark changes to bundled files Unreleased until a new approved package is available. Keep CLI-only instructions executable from the installed package. Test examples with a pinned external CLI using [the procurement guide](../../../examples/procurement/README.md#test-an-external-cli-installation).
3. Use the [manual workflow](../../../.github/workflows/npm-toolchain.yml) for one authorized package and version at a time. Check package-specific stage-only trust before staging. Preserve human npm approval. A successful prepare or first manual registration does not prove OIDC staging.
4. Verify the public version, tag and digest anonymously, then install with a fresh home and cache. Record which platform build passed business tests. Track public platform compatibility separately from source-built results.
