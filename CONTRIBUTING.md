# Contributing to AuraBoot

Thank you for your interest in contributing to AuraBoot! This guide covers everything you need to get started.

## Code of Conduct

All participants are expected to follow our [Code of Conduct](CODE_OF_CONDUCT.md). Please read it before contributing.

---

## Development Setup

### Prerequisites

| Tool       | Version | Notes                          |
|------------|---------|--------------------------------|
| Java (JDK) | 21+     | GraalVM or Temurin recommended |
| Node.js    | 20+     | Active LTS; matches README + CI |
| PostgreSQL | 15+     | Default port 5432; Docker stack ships PG 16; pgvector required for AI features |
| Redis      | 7+      | Default port 6379              |
| pnpm       | 9+      | `npm install -g pnpm`          |
| Git        | 2.30+   |                                |

### Getting Started

```bash
# 1. Fork and clone
gh repo fork AuraBootTeam/auraboot --clone
cd auraboot

# 2. Initialize the database
./scripts/oss-reset-and-init.sh

# 3. Start the backend (Spring Boot on port 6443)
cd platform && ./gradlew bootRun

# 4. In a separate terminal, start the frontend (Vite + BFF on port 5173)
cd web-admin && pnpm install && pnpm dev:full
```

Open [http://localhost:5173](http://localhost:5173) in your browser.

**Test account:** `admin@auraboot.com` / `Test2026x`

### Verifying Your Setup

```bash
# Backend health check
curl -s http://localhost:6443/actuator/health

# Run backend tests
cd platform && ./gradlew test

# Run AI runtime regression tests (AuraBot / Agent / RAG / Intent)
cd platform && ./gradlew testAi

# Run E2E tests
cd web-admin && NO_PROXY=localhost npx playwright test
```

`./gradlew test` covers the main backend suite, but AI runtime packages are intentionally isolated behind `./gradlew testAi` because they require a heavier Spring context and additional fixtures. If your change touches AuraBot, agents, RAG, intent routing, or shared AI infrastructure, run both commands before opening a PR.

### Dependency Locking

Gradle dependency versions are pinned by `gradle.lockfile` files (one per project under `platform/`, the same way `pnpm-lock.yaml` pins front-end dependencies). If you add, remove, or bump a dependency in `platform/build.gradle`, regenerate the affected lockfiles and commit them together with your change:

```bash
cd platform && ./gradlew :compileTestJava :test --tests '<one small test>' --write-locks
```

Include every project whose dependencies you touched, e.g.
`./gradlew dependencies :platform-storage-minio:dependencies --write-locks`.
Builds fail when a lockfile does not match the declared dependencies — that is
the point: resolved versions cannot drift silently between environments.

> Regenerate from a **real build task** (compile/test), not only the
> `dependencies` report: the report resolves a superset graph and records
> entries the actual build never resolves, which then fails lock enforcement
> (that is how a phantom `testRuntimeClasspath` entry broke `./gradlew test`).
> Integration-test runtime configurations are locked best-effort; if running
> ITs reports a lock mismatch, refresh with `--write-locks` on the
> integrationTest tasks and commit.

---

## Code Style

### Java (Backend)

- Follow [Google Java Style Guide](https://google.github.io/styleguide/javaguide.html).
- Use Java 21 features (records, sealed classes, pattern matching) where appropriate.
- Use MyBatis-Plus mapper interfaces for data access. No `JdbcTemplate`.
- Always check table schema (`psql -c "\d table_name"`) before writing SQL.

### TypeScript (Frontend)

- ESLint and Prettier are configured in the project. Run `pnpm lint` before committing.
- Use TypeScript strict mode. Avoid `any` unless absolutely necessary.
- Use functional components with hooks. No class components.
- All user-facing text must be internationalized (i18n). No hardcoded strings.
- Business CRUD pages must use the DSL configuration system, not hand-coded TSX.

### Commit Messages

We use [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: add lead scoring to CRM module
fix: correct pagination parameter in dynamic controller
docs: update plugin development guide
test: add E2E tests for opportunity kanban
refactor: simplify command execution pipeline
chore: upgrade Spring Boot to 3.5.1
```

### Language Policy

| Artifact             | Language |
|----------------------|----------|
| Source code           | English  |
| Code comments         | English  |
| Git commits and PRs   | English  |
| API documentation     | English  |

---

## Pull Request Process

### CI & Validation

> **GitHub Actions runs on this repository** (public repo — Actions are free).
> Pull requests show the repository's workflow gates as checks, and pushes to
> `main` run them too. For fast local feedback before pushing, the
> self-contained gates remain available: the `scripts/check-*.sh` suite
> (boundary, scope, schema, docs), the Gradle test gates
> (`./gradlew test` / `check`), and the Playwright suites under `web-admin/tests/e2e`.
> If a CI check fails, fix the workflow or the code — either is a normal pull
> request change.

### Workflow

1. **Fork** the repository on GitHub.
2. **Create a branch** from `main` with a descriptive name:
   - `feature/add-inventory-module`
   - `fix/pagination-off-by-one`
   - `docs/update-api-reference`
   - `test/crm-lead-scoring-e2e`
3. **Make your changes** with tests and documentation.
4. **Run all tests** to ensure nothing is broken.
5. **Push** your branch and **open a Pull Request** against `main`.

For local frontend development, use `pnpm dev:full` in the foreground. For background mode, run `pnpm sync-plugins` first, then start `pnpm dev:web` and `pnpm dev:bff` as separate processes instead of `nohup pnpm dev:full`.

### PR Requirements

Every pull request must include:

1. **Description** — What changed and why. Link related issues with `Closes #123`.
2. **Test Plan** — How you verified the changes work correctly.
3. **Tests** — Backend changes need integration tests. UI changes need E2E tests.
4. **No Broken Tests** — All existing tests must pass.

### Review Process

1. A maintainer will review your PR, usually within a few business days.
2. Address feedback by pushing additional commits to your branch.
3. Once approved, a maintainer will merge your PR.

### Tips for a Great PR

- Keep it small and focused — one concern per PR.
- Test both happy path and edge cases.
- Write a clear description so reviewers understand the "why" without reading every line.
- Squash fixup commits before requesting review.

---

## Issue Guidelines

### Bug Reports

Use the [Bug Report template](https://github.com/AuraBootTeam/auraboot/issues/new?template=bug_report.yml) and include:

- A clear description of the problem
- Steps to reproduce
- Expected vs. actual behavior
- Environment details (OS, browser, Java version, AuraBoot version)

### Feature Requests

Use the [Feature Request template](https://github.com/AuraBootTeam/auraboot/issues/new?template=feature_request.yml) and describe:

- The problem you are trying to solve
- Your proposed solution
- Alternatives you have considered

---

## Plugin Development

AuraBoot's plugin system lets you extend the platform through declarative JSON configuration.

Follow the [OSS agent quick start](AGENTS.md) for a local CLI build, a
disposable plugin and isolated package tests. Inspect the target tenant and
preview changes before importing into a test instance.

See the [plugin development guide](https://docs.auraboot.com) for details.

---

## Contributor License Agreement

The AuraBoot 1.0 candidate uses the custom source-available [Community License 3.0](LICENSE.txt) for covered platform material. [Independent package licenses and prior Apache grants](LICENSE-SCOPE.md) remain unchanged. Separately proprietary code and services follow their own agreements. See [who needs to sign](CLA.md#who-needs-to-sign) for the contribution rules.

**CLA automation is paused.** For contributions that require a CLA, follow the written acceptance process in [section 8 of the CLA](CLA.md) via [our contact form](https://www.auraboot.com/contact). If you have already signed, ask the maintainer to confirm coverage. Keep signed documents and personal details out of public PRs.

Before merging, maintainers check each contribution against the latest diff.

- For company-owned work, verify company ownership and authorization to submit on its behalf. Record the scope privately so later reviews can reuse that decision while it still applies. Employees need no separate signature for covered work.
- For substantive external contributions, verify a signed CLA covering the work. In mixed PRs, review external portions separately. Check third-party permissions and notices independently.
- If ownership, authority or coverage is unclear, hold the merge. Record only the review outcome in the PR. Do not post employee records or private agreements.

**The CLA does not transfer your copyright** — you retain ownership of your work. You grant the project the rights needed to redistribute and sublicense it.

**Trivial contributions are exempt** (typo fixes, formatting). See [CLA.md § Trivial Contributions](CLA.md#trivial-contributions) for the full list.

For organizations, a Corporate CLA may be required if your employer holds rights to your work. Contact us through https://www.auraboot.com/contact.

---

## Getting Help

- [Usage FAQ](USAGE-FAQ.md) — common questions about getting started, data, plugins, AI, and ops (check here first)
- [License FAQ](LICENSE-FAQ.md) / [License FAQ (English)](LICENSE-FAQ-en.md) — questions about commercial use, modifications, SaaS boundaries
- [GitHub Discussions](https://github.com/AuraBootTeam/auraboot/discussions) — open-ended questions and ideas
- [GitHub Issues](https://github.com/AuraBootTeam/auraboot/issues) — bug reports and feature requests
- [Discord](https://discord.gg/p2fW5A2MW6) — real-time community chat
- [Security](SECURITY.md) — vulnerability disclosure (don't open a public issue)
- [Telemetry](TELEMETRY.md) — what AuraBoot does and doesn't send across the network

## Architecture & deep references

- [Architecture overview](ARCHITECTURE.md) — system layering and request flow (in this repo)
- [docs.auraboot.com](https://docs.auraboot.com) — data model, tech stack, plugin development, and the full guides

## Documentation contributions

User-facing documentation is maintained separately from this code repository and published at [docs.auraboot.com](https://docs.auraboot.com). See [engineering references](docs/README.md) and the [agent quick start](AGENTS.md) for repository-specific instructions. To propose documentation changes, open a [GitHub issue](https://github.com/AuraBootTeam/auraboot/issues) or use the [website feedback form](https://www.auraboot.com/contact?interest=feedback), and the docs team will fold it into the site.

Thank you for helping make AuraBoot better!

### Choosing an extension boundary

| Requirement | Starting point | Regression evidence |
|---|---|---|
| Models, bindings, dictionary labels or pages | Plugin DSL and `aura schema list` | Strict validation, negative fixture and browser readback |
| Authorized state change | Command and binding rules | Allowed execution, denial and unchanged data on rejection |
| External service | [Open Platform SDK](packages/open-platform-sdk/README.md) | Versioned OpenAPI, granted scope, event signature and idempotency |
| Server logic beyond declarative rules | Hybrid plugin handler behind a command | Focused Gradle tests, tenant context and command permission checks |
| Web contribution | [Plugin SDK](packages/plugin-sdk/README.md) | `node scripts/check-plugin-sdk-consumer.mjs` and host registration tests |
| Shared runtime behavior | Kernel change with a minimal failing example | Update affected schemas, CLI, SDK and runtime tests in the same change |

For a CLI contribution reproduce the failing input in plugins/cli/tests, run
`npm run build`, `npm test` and `npm run test:consumer` there. For DSL action
changes also run `node scripts/check-dsl-actions.mjs` and
`node --test scripts/command-input-source-contract.test.mjs` from the root.
Report the public reproduction, changed contract, compatibility impact and
the [acceptance checks](plugins/cli/README.md#live-acceptance) actually run.
