# Repository documentation index

User-facing documentation (guides, tutorials, API reference) lives at
[auraboot.com/docs](https://www.auraboot.com/docs) — bilingual (English / 简体中文).
This directory holds engineering-facing material that ships with the repository.

Start with the [Agent + DSL guide](system-reference/agent/README.md) for CLI-only development, testing and delivery. See the [toolchain release matrix](system-reference/oss-toolchain-release.md) for published versions.

## Directory map

| Directory | Contents |
|-----------|----------|
| [`system-reference/`](./system-reference/) | Operational and system reference material: deployment evidence, performance measurement reports, runtime behavior notes. The largest set; start from dated files for point-in-time reports. |
| [`e2e/`](./e2e/) | End-to-end test documentation: profile matrix, acceptance matrix, and test-plan notes that accompany the Playwright suites under `web-admin/tests/e2e/`. |
| [`coverage/`](./coverage/) | Coverage campaign working notes and per-module coverage evidence snapshots. |
| [`assets/`](./assets/) | Images used by the documentation (screenshots, diagrams). |
| [`api-fixtures/`](./api-fixtures/) | Shared fixtures referenced by API contract tests. |

## Feature requirements and target contracts

- [第三方 Agent 独立开发与交付专项](system-reference/oss-agent-delivery.md)

- [插件导入中断恢复](system-reference/plugin-import-recovery.md) 说明重试条件和过期记录处理方式。
- [Java Agent Harness 的职责与验收](system-reference/java-agent-harness.md)
- [AuraBoot Agent 产品定位、架构与五项业务演示](system-reference/agent-showcases.md)
- [Agent 第二阶段演进与应用发布验收](system-reference/agent-evolution-phase-two.md)
- [插件定制保护与字段删除准入](system-reference/plugin-customization-and-field-deletion.md)：Page/Dashboard 安全覆盖、菜单/Agent接管恢复、退役包装保留式接管与可选模板、旧标记迁移及普通字段删除保护。

| Topic | Reference | Status |
| --- | --- | --- |
| Announcement management | [Requirements, UX, permissions, BPM composition and implementation status](./system-reference/announcement-management.md) | S1–S8 merged; preview readiness and 60-second BPM graceful stop validated; current Core17/BPM4 regression and 8 reviewed originals, with the premature historical capture excluded; contracts, identities and limits in §18.30 and the [acceptance record](./system-reference/2026-10-25-announcement-s2-s8-testing-gate-acceptance-report.md). Related PRs merged; no production release. [Historical S1 evidence](./system-reference/2026-10-24-announcement-s1-testing-gate-acceptance-report.md) |

## Conventions

- [Standalone runtime](system-reference/standalone-runtime.md) covers startup, admission and drain semantics.
- Migration storage: [Business records and explicit infrastructure classifications](system-reference/migration-convention-storage-scopes.md).

- User engagement: [concurrent visits, tenant ownership and persistence semantics](./system-reference/user-engagement.md).
- Command form metadata: [dynamic input sources and dispatcher boundaries](./system-reference/command-input-form-sources.md).
- [Rolling Web session key changes](./system-reference/web-session-rotation.md)
- Release tooling reference: [Core Web component inputs and explicit reuse](./system-reference/core-web-component-reuse.md).

- Scheduled command delegation: [deployment bindings and execution boundaries](./system-reference/scheduled-command-bindings.md).
- Notification source delivery: [deployment descriptors and configuration boundaries](./system-reference/notification-source-bindings.md).
- Module-owned command validation: [live module registration and import metadata](./system-reference/application-module-command-lifecycle.md).
- Command consistency: [explicit transaction isolation admission](./system-reference/command-transaction-isolation.md).
- Plugin command errors: [structured rejections and localization boundaries](./system-reference/plugin-command-rejections.md).
- Original command files: [target-bound append and combined verification](./system-reference/2026-10-27-maritime-combined-files-testing-gate-acceptance-report.md).
- Query result reuse: [strict opt-out and root component verification](./system-reference/2026-10-27-maritime-query-cache-integration-report.md).
- Target scope: [successful invocation witness and scoped verification](./system-reference/2026-10-27-invocation-target-plan-integration-report.md).

- Architecture overview: start at [ARCHITECTURE.md](../ARCHITECTURE.md) (repo root), then dive into `system-reference/` for operational detail.
- Internal process documents (session handovers, plans, retrospectives) are intentionally **not tracked in this public repository** — `scripts/check-oss-no-internal-docs.sh` enforces this; they live in the team's private documentation repos.
- Documentation changes are gated by `docs.yml` / `docs-quality.yml` (markdown lint, link check, frontmatter governance via `scripts/check-docs-governance.mjs`).
- **Language policy:** API references and READMEs are English-first. Historical engineering-contract documents under `system-reference/` may be Chinese; when a contract becomes externally visible, provide an English version or summary. New externally-visible documentation should be English.

## Shared web identity primitives

- [WeChat code exchange and trusted client addresses](system-reference/wechat-code-exchange-and-client-address.md) — server-only contracts and caller-owned state, business authorization and ingress obligations.
- CRUD runtime reference: [Generated CRUD default presentation](./system-reference/crud-default-presentation.md).
- Focused browser regression: [Default CRUD regression](./system-reference/crud-regression.md), including responsive lists and the real Page Designer save/publish/runtime roundtrip.

- Open Platform HTTP audit: [capture, redaction, navigation and authorization](system-reference/open-platform-http-audit.md).

- [Platform console navigation ownership](system-reference/platform-console-navigation.md)

## Agent runtime

- [OSS Agent execution architecture and DSH evaluation](system-reference/agent-harness-evolution.md)

## Design proposals

- [Form Studio V5 interactive prototype and scenario guide](./system-reference/form-studio/README.md)
