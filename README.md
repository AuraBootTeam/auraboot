<p align="center">
  <h1 align="center">AuraBoot</h1>
  <p align="center"><strong>Build business applications with shared data models, permissions and auditable commands</strong></p>
</p>

<p align="center">
  <a href="LICENSE.txt"><img src="https://img.shields.io/badge/License-Community_3.0-blue.svg" alt="Community License 3.0 (source available)"></a>
  <a href="#"><img src="https://img.shields.io/badge/Java-21-orange.svg" alt="Java 21"></a>
  <a href="#"><img src="https://img.shields.io/badge/Spring_Boot-4.1-green.svg" alt="Spring Boot 4.1"></a>
  <a href="#"><img src="https://img.shields.io/badge/React-19-blue.svg" alt="React 19"></a>
  <a href="#"><img src="https://img.shields.io/badge/PostgreSQL-16-336791.svg" alt="PostgreSQL"></a>
  <a href="https://github.com/AuraBootTeam/auraboot/stargazers"><img src="https://img.shields.io/github/stars/AuraBootTeam/auraboot?style=social" alt="GitHub Stars"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> •
  <a href="#key-features">Features</a> •
  <a href="#architecture">Architecture</a> •
  <a href="https://auraboot.com/docs">Docs</a> •
  <a href="https://auraboot.com/demo">Demo</a> •
  <a href="https://auraboot.com/trust">Trust</a> •
  <a href="https://auraboot.com/contact?interest=feedback">Feedback</a> •
  <a href="#community">Community</a>
</p>

---

## What is AuraBoot?

A project manager marks a milestone complete. Who can do that, what changes, and where can the team check the result? AuraBoot lets you define the operation once and use it from a page or an authorized agent. Plugins add the parts specific to each customer.

[Try the project demo](#quick-start) · [Report a problem](https://github.com/AuraBootTeam/auraboot/issues/new/choose) · [Community License 3.0](LICENSE.txt) (source available)

![Project progress and milestones in the RC14 project delivery example](https://auraboot.com/screenshots/showcase/auraboot-1.0/P14.png)

You declare your business in six first-class concepts: **Model**, **Page**, **Command**, **Permission**, **Process**, **Plugin**. The platform turns those declarations into the database schema, the REST API, the rendered UI, the audit log, and — when the operation declares its risk and idempotency — a surface that AI agents can call safely.

| You are choosing between... | Pick this if... | Limit |
|---|---|---|
| **A visual data-app builder** | You need a department tool by Friday and a database UI is the goal | Cross-module governance, AI-safe operations, long-lived industry verticals |
| **A packaged business suite** | You want a working ERP/CRM out of the box and your processes fit its defaults | Deep non-standard processes, custom verticals, runtime-level AI execution |
| **AuraBoot** | The business is complex, the lifecycle is years, and operations must be governed and AI-callable | Higher learning curve than a pure form builder; not a same-quarter accounting replacement |

Full positioning rationale: [auraboot.com/docs/positioning](https://auraboot.com/docs/positioning/). Architecture: [`ARCHITECTURE.md`](ARCHITECTURE.md).

### The six concepts (one card each)

- **Model** — entities, fields, relations; drives schema, APIs, default pages
- **Page** — DSL composition of blocks; business CRUD is contract-rendered, never hand-coded
- **Command** — the only write path; multi-stage pipeline applies authz, entitlement, validation, state guard, audit, events, side effects
- **Permission** — five layers: RBAC + ReBAC + organizational scope + ABAC + field-level
- **Process** — a typed integration contract for product-owned workflow applications, with each business mutation resolving back to a Command
- **Plugin** — declared manifest of contributions; industry verticals ship as plugin packages with isolated resources and declared dependencies

## Product Preview

| Dashboard | Page Designer |
|---|---|
| ![AuraBoot dashboard](docs/assets/screenshots/dashboard.png) | ![AuraBoot page designer](docs/assets/screenshots/page-designer.png) |

| Command Pipeline | AuraBot Trace |
|---|---|
| ![AuraBoot command pipeline](docs/assets/screenshots/command-pipeline.png) | ![AuraBoot AuraBot trace](docs/assets/screenshots/aurabot.png) |

## Public Demo Path

- **[Follow the project walkthrough](https://auraboot.com/showcase/project-progress)** with fictional customer data. No AI provider key is required.
- **[1.1 RC1 downloads](https://github.com/AuraBootTeam/auraboot/releases/tag/v1.1.0-rc.1)** include a Linux amd64 Core foundation archive. For the project example, use the full source below. The archive does not include the full demo.
- **Trust posture:** [auraboot.com/trust](https://auraboot.com/trust) documents published release licensing, trademark boundaries, security contact, and SOC 2 readiness position. AuraBoot does not claim SOC 2 Type I or Type II certification today.

## Key Features

### DSL Engine
Define models, fields, commands, pages, and formulas in declarative JSON. A single model definition creates the database table, REST endpoints, form validation, and list/detail pages with no code generation step.

Use [model mutation policies](docs/system-reference/model-mutation-policy.md) to protect immutable history and require command authorization for creation or deletion.

See [model-driven condition editing](docs/system-reference/web/model-driven-condition-editor.md) for typed model selectors, nested conditions, field comparisons, and authoritative trial explanations.


### 20+ Stage Command Pipeline
Every data operation flows through a unified pipeline: schema validation → permission check → state machine → field mapping → handler → side effects → webhooks → audit. Fully configurable per command through DSL.

### Visual Designers
- **Page Designer** — Visual DSL composition with forms, tables, charts, dashboards, and reusable blocks
- **Automation Designer** — Event-driven automation rules with triggers, conditions, and actions

### AI-Assisted Workflows
- **AuraBot** — In-app AI assistant for natural language queries, data operations, and guided workflows
- **Agent Control Plane (ACP)** — Orchestrate AI agents with skills, tools, and memory
- **ChatBI** — Ask questions about your data in natural language, get charts and tables back
- **RAG Knowledge Base** — Upload documents (PDF, DOCX, MD, CSV), vector-indexed for AI retrieval
- **Multi-LLM** — OpenAI, Anthropic, Zhipu GLM, MiniMax, and more through a unified provider interface

### Application Composition
Independent products such as CRM, BPM, and EDU compose exact runtime, plugin, migration, configuration, typed Web-route, registry, and asset contributions through a versioned application manifest. Product source is not copied into this repository or loaded through an ad-hoc runtime micro-frontend.

### Plugin System
PF4J-based plugin architecture. The repository ships platform plugins plus clearly separated public examples such as asset management, HR essentials, project management, and inventory. Examples demonstrate the DSL and plugin SDK; they are not packaged business suites and are not part of the core-only runtime. Independent applications such as CRM, BPM, and EDU live in their own repositories.

### Multi-Tenant RBAC
Row-level tenant isolation, role-based access control at resource/operation/data levels, and a complete permission system with menus, routes, and API-level enforcement.

### Notifications & Integration
Multi-channel notifications (email, in-app, webhook), event bus for cross-module communication, and webhook dispatch for external integrations.

## Quick Start

> **Mainland China · Linux AMD64** — [中文安装指南](https://auraboot.com/docs/zh-CN/getting-started/installation) · [English guide](https://auraboot.com/docs/getting-started/installation). For the eight-project sample, use the [RC1 setup instructions](DEPLOY.md#rc1-project-demo-from-guangzhou-tcr). The small setup archive pulls digest-pinned images anonymously from Guangzhou TCR. For the separate [Compose-only path](DEPLOY.md#pull-only-deployment-no-source-checkout-no-build), set `REGISTRY=ccr.ccs.tencentyun.com/aurabootteam` and `TAG=v1.1.0-rc.1`. The [Gitee mirror](https://gitee.com/auraboot/auraboot) carries the RC1 Git tag. Source builds still need external dependencies.

### Reviewing 1.1 locally

To try the project, choose `auraboot-1.1.0-rc.1-source.tar.gz` and `source.sha256` from the [RC1 release](https://github.com/AuraBootTeam/auraboot/releases/tag/v1.1.0-rc.1) or use the pinned Git checkout below. The automatic GitHub source archives omit the Git metadata required for this path. The project runs without a model key. The Linux `platform-artifacts.tar` download is for Core evaluation only. Neither route includes a configured delivery agent. Some original attachments retain 1.0 labels. See the RC1 release notes for the applicable Community License 3.0 scope.

**v1.1.0-rc.1 is a public prerelease.** Check the SHA-256 supplied with the
source archive before extracting it. From its root, start at the Python command
in the Docker block below. Skip the Git checkout steps, which pin the same revision.
Use a fresh directory, isolated ports and empty volumes for each evaluation.
For the separate Linux amd64 foundation archive, follow its bundled
[installation guide](distribution/application/native-install.md). That archive
does not include the project demo. Do not mix installers or data across versions.

### Public evaluation

For a reproducible first trial, use the exact source revision and scope in the
[public beta candidate guide](https://auraboot.com/docs/release-notes/candidate)
and [project-delivery tutorial](https://auraboot.com/docs/getting-started/project-delivery).
AuraBoot 1.1 RC1 is a public **pre-release**. The steps below pin its source and build locally.
Do not substitute a floating container image or the latest development branch.

### Docker (recommended)

Host prerequisites: Git, curl, Python 3.8+ and Docker Compose v2. The public initialization uses Python and HTTP; host Node.js is not required. Prepare a new local evaluation once; keep its private configuration and data on later starts.

```bash
git clone https://github.com/AuraBootTeam/auraboot.git
cd auraboot
git fetch origin 8fea2fdf57757db9a6abaa49292fe64adcb9b9ab
# Pin the source used for the 1.1 RC1 walkthrough.
git checkout --detach 8fea2fdf57757db9a6abaa49292fe64adcb9b9ab
# New empty local evaluation only; refuses existing configuration or data.
python3 scripts/prepare-quickstart-env.py --file .env --new-local-evaluation
docker compose --profile full up --build -d
docker compose ps
# Wait for backend to be healthy. Run once on this empty installation.
bash scripts/project-delivery-demo.sh
```

Source Compose runs the Core kernel. Agent-required plugins use the separately verified full application assembly; they are not imported into this Core first-use route.

The `full` profile starts PostgreSQL + the Spring Boot backend + the Node BFF/SSR frontend. Wait for the backend to be healthy before initialization. Download/build time depends on your machine and network; the 120s health-check start period is not an installation-time guarantee.

**Initialize once.** The demo script invokes `scripts/quickstart.sh --project-delivery` for you. Compose alone creates no administrator or menus. Initialization preserves existing administrator passwords but uses `OVERWRITE` for configuration. Never use it to upgrade or repair an existing instance.

> **Windows:** use Docker Desktop with its WSL2 backend and run the bash commands in WSL Ubuntu. Check `git`, `curl` and `python3` first; do not paste bash scripts into PowerShell/cmd. The current candidate qualification targets Linux amd64, so these Windows instructions are not an independently verified Windows installation claim. Native Windows-host deployment is not supported by the bash lifecycle tooling.

Then open [http://localhost:3000](http://localhost:3000) and log in:

| | |
|---|---|
| **Email** | `admin@auraboot.com` |
| **Password** | `Test2026x` (change immediately on first login) |

Open **Project delivery → Projects** and select **华辰制造 · 供应链协同平台**. Complete **核心功能联调** and check that the milestone count changes from **2/4 to 3/4**. Update progress from **68% to 72%** separately. Reload the project, check the history and open the PDF attachment.

The example creates eight projects and 32 milestones. On later visits just sign in. For a platform-only setup, run `./scripts/quickstart.sh` instead of the demo script on a fresh installation.

CRM, BPM, EDU, and other applications are installed and released independently through the application-composition contract.

If local PostgreSQL is already using port 5432, keep your local service running and start AuraBoot with a different host port:

```bash
POSTGRES_PORT=15432 docker compose --profile full up --build -d
```

#### Registry deployment prerequisites

On **Linux AMD64**, the three RC1 images are available from GHCR with tag
`v1.1.0-rc.1` (also `1.1.0-rc.1`). Use the [pinned Compose file and setup helpers](DEPLOY.md#pull-only-deployment-no-source-checkout-no-build)
for a new local evaluation. The project example above includes additional sample data.
The RC1 images require an explicit version tag. For Guangzhou TCR, follow the [Linux AMD64 instructions](DEPLOY.md#rc1-project-demo-from-guangzhou-tcr). ARM64 remains unverified.

### Manual Setup

**Prerequisites:** Java 21+, Node.js 20+, PostgreSQL 15+ (Docker stack ships 16), Redis 7+, pnpm 9+

**Start local services first** — `oss-reset-and-init.sh` connects to local PostgreSQL and Redis. Brew/apt-installed services do **not** auto-start:

| OS | Command |
|---|---|
| macOS (Homebrew) | `brew services start postgresql@16 redis` |
| Linux (systemd) | `sudo systemctl start postgresql redis` |
| Windows | See the [installation guide](https://auraboot.com/docs/getting-started/installation/) |

The script preflights both endpoints and aborts with a clear message if either is unreachable.

#### Recommended: one-shot script

The `oss-reset-and-init.sh` script handles **everything**: DB reset, backend startup, `/api/bootstrap/setup`, frontend startup, plugin import, and storage state generation. Use this for a clean, working environment.

```bash
git clone https://github.com/AuraBootTeam/auraboot.git
cd auraboot
./scripts/oss-reset-and-init.sh
```

When the script exits successfully, the system is fully bootstrapped and both backend (`http://localhost:6443`) and frontend (`http://localhost:5173`) are running in the background (logs at `/tmp/aura-backend.log`, `/tmp/aura-web.log`, `/tmp/aura-bff.log`).

#### Advanced: stepwise (for debugging individual layers)

Use this when you need to inspect a single layer in isolation — e.g. to attach a debugger to the backend or rebuild plugins without restarting the dev session.

```bash
# 1. Reset DB only — backend + frontend stay stopped, /setup wizard handles bootstrap
./scripts/oss-reset-and-init.sh --no-bootstrap

# 2. Start the backend (Spring Boot, port 6443) in a dedicated terminal
cd platform
./gradlew bootRun

# 3. Start the frontend (Vite + BFF, port 5173) in another terminal
cd web-admin
pnpm install
pnpm dev:full

# 4. Open http://localhost:5173/setup in a browser to drive the bootstrap wizard
```

`pnpm dev:full` is the default foreground developer entrypoint. If you need the frontend in background mode, run `pnpm sync-plugins` once and then start `pnpm dev:web` and `pnpm dev:bff` separately.

### Development preview · quotation, views and approvals

The following examples require newer source than **1.1 RC1**. For the published RC1 walkthrough, follow [Docker](#docker-recommended) above. To try these examples, use a separate checkout and a fresh Docker project. Do not reuse an existing database or .env file. Stop any other evaluation using the same ports first.

```bash
git clone https://github.com/AuraBootTeam/auraboot.git auraboot-delivery-preview
cd auraboot-delivery-preview
git checkout --detach b965c35ecdb517e6c4d832788c6f82996cfcc8bd
export COMPOSE_PROJECT_NAME=auraboot-delivery-preview
python3 scripts/prepare-quickstart-env.py --file .env --new-local-evaluation
docker compose --profile full up --build -d --wait
bash scripts/project-delivery-demo.sh
```

On the fresh demo administrator’s home, open **客户交付** to explore eight projects. Follow the linked quotation to its six delivery items. Drag **需求与流程梳理** to **进行中** on the board, reload, then filter **报价驾驶舱** by **应用搭建** (two items, CNY 48,000, 24 person-days). The rule center includes the acceptance routing and deadline tables. Live workflow tasks and overdue reminders require the separate Aura BPM runtime. Evaluating a rule does not create an approval.

**Optional workflow showcase.** Start from a separate empty local Aura BPM sandbox after its normal bootstrap and configuration import. The Core-only image does not include a workflow engine. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` for that sandbox and use this checkout’s plugins directory as seen by the backend (read-only mount for containers). Run once, instead of the plain demo command.

```bash
BACKEND_URL=http://127.0.0.1:6443 PLUGINS_PATH="$PWD/plugins" bash scripts/project-delivery-demo.sh --with-approval
```

Open **交付验收** from the administrator home. Submit the CNY 120,000 high-risk draft with its attached PDF. Check the enhanced route and the two-hour SLA in the monitor. Sign in separately as `delivery-lin` with the sandbox password, review the record, approve and reopen the history. To observe reminders, leave the task pending until its configured deadline. No history or reminders are pre-generated. Use an isolated evaluation password only. If setup fails midway, keep the receipt and start with a new sandbox.

### Verify Your Setup

```bash
# Backend baseline tests
cd platform
./gradlew test

# AI runtime regression tests (AuraBot / Agent / RAG / Intent)
./gradlew testAi

# Frontend E2E smoke
cd ../web-admin
NO_PROXY=localhost npx playwright test
```

If you are working on AI features, run both `test` and `testAi`. The AI stack lives in core, but its regression suite is split into a dedicated Gradle task so it can run with a heavier test profile without slowing every default backend run.

## Tech Stack

| Layer | Technology |
|---|---|
| Language | Java 21, TypeScript |
| Backend | Spring Boot 4.1, MyBatis-Plus, PF4J |
| Frontend | React 19, Tailwind CSS 4, React Router 7, Vite 8 |
| Database | PostgreSQL 15+ (with pgvector) |
| Cache | Redis 7+ |
| Application composition | Versioned manifests, immutable artifacts, typed Web contributions |
| AI | Multi-provider LLM integration (OpenAI, Anthropic, Zhipu, etc.) |
| Testing | JUnit 5, Playwright, JaCoCo |
| Observability | OpenTelemetry, Sentry, structured logging |
| Deployment | Docker, Docker Compose |

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                        Frontend (React)                         │
│  Page Designer │ Automation Designer │ Plugin SDK │ AuraBot    │
└──────────────────────────┬──────────────────────────────────────┘
                           │ BFF (Express)
┌──────────────────────────▼──────────────────────────────────────┐
│                     Spring Boot Backend                         │
│                                                                 │
│  ┌─────────────┐  ┌──────────────┐  ┌────────────────────────┐ │
│  │  DSL Engine  │  │  AI Core     │  │  App Composition       │ │
│  │  Model       │  │  AuraBot     │  │  Artifact Lock         │ │
│  │  Field       │  │  ACP         │  │  Typed Web Routes      │ │
│  │  Command     │  │  ChatBI      │  │  Assets / Config       │ │
│  │  Page        │  │  RAG / KB    │  │  Plugin API            │ │
│  │  Formula     │  │  Multi-LLM   │  │                        │ │
│  └──────┬──────┘  └──────────────┘  └────────────────────────┘ │
│         │                                                       │
│  ┌──────▼──────────────────────────────────────────────────┐   │
│  │              20+ Stage Command Pipeline                  │   │
│  │  LOAD → VALIDATE → PERMISSION → STATE → LOCK → HANDLER │   │
│  │  → EFFECT → SIDE_EFFECT → WEBHOOK → AUDIT → COMPLETED  │   │
│  └─────────────────────────────────────────────────────────┘   │
│         │                                                       │
│  ┌──────▼──────┐  ┌──────────────┐  ┌────────────────────────┐ │
│  │  Plugin FW  │  │  RBAC        │  │  Notification          │ │
│  │  (PF4J)     │  │  Multi-Tenant│  │  Email/Webhook/In-App  │ │
│  └─────────────┘  └──────────────┘  └────────────────────────┘ │
└──────────────────────────┬──────────────────────────────────────┘
                           │
              ┌────────────▼────────────┐
              │  PostgreSQL  │  Redis   │
              └─────────────────────────┘
```

## Project Structure

```
auraboot/
├── platform/                 # Spring Boot backend
│   └── src/
│       ├── main/java/        #   Application source
│       └── test/java/        #   Integration tests
├── web-admin/                # React frontend + BFF
│   ├── app/                  #   Application source
│   └── tests/                #   E2E and API tests
├── plugins/                  # Platform plugins and public examples
│   ├── core-meta/            #   Core platform metadata
│   ├── platform-admin/       #   Core administration
│   ├── showcase/             #   Platform capability showcase
│   └── asset-management/     #   Public example (not core runtime)
├── distribution/application/# Application schemas, resolver, and ownership contract
├── docs/                     # Code-coupled fixtures only; user docs at auraboot.com/docs
├── scripts/                  # Build, seed, and CI scripts
├── docker/                   # Docker configuration
└── docker-compose.yml        # One-command infrastructure
```

## Documentation

Full user documentation lives at **[auraboot.com/docs](https://auraboot.com/docs)** —
getting started, core concepts, guides, use cases & industry solutions, API
reference, plugin development, and deployment.

This repository keeps code-coupled references, verification evidence and test
fixtures; the documentation site is the single source of truth for user-facing
docs. See [OSS performance and tracing](docs/system-reference/oss-web-performance-and-tracing.md)
for the instrumentation contract and reproducible measurements. A high-level system overview lives in [`ARCHITECTURE.md`](ARCHITECTURE.md).

## Community & Enterprise

| Capability | Community (Free) | Enterprise |
|---|:---:|:---:|
| DSL Engine + Page Designer | ✓ | ✓ |
| 20+ Stage Command Pipeline | ✓ | ✓ |
| AI Copilot (AuraBot) | ✓ | ✓ |
| Application Composition Contract | ✓ | ✓ |
| Plugin System + CLI | ✓ | ✓ |
| Multi-Tenant RBAC | ✓ | ✓ |
| Agent Orchestration (ACP) | ✓ (core orchestration, `agent-control-plane` plugin) | ✓ (advanced governance) |
| IM (Real-time Messaging) | — | ✓ |
| CRM / ERP application suite | — | ✓ |
| Mobile Apps (iOS + Android) | — | ✓ |
| Priority Support + SLA | — | ✓ |

For enterprise licensing, use the [AuraBoot contact form](https://auraboot.com/contact).

## Community

- [Website feedback form](https://auraboot.com/contact?interest=feedback) — Product feedback, bug reports, licensing questions, and private notes
- [GitHub Discussions](https://github.com/AuraBootTeam/auraboot/discussions) — Ask questions and share ideas
- [GitHub Issues](https://github.com/AuraBootTeam/auraboot/issues) — Report bugs or request features
- [Discord](https://discord.gg/p2fW5A2MW6) — Community chat only; use the website form for feedback that needs follow-up

## Contributing

We welcome contributions of all kinds — bug fixes, features, documentation, and plugin development. See [CONTRIBUTING.md](CONTRIBUTING.md) for the development setup, coding standards, and PR process.

## Security

To report a security vulnerability, please email [security@auraboot.com](mailto:security@auraboot.com). Do not open a public issue. See [SECURITY.md](SECURITY.md) for our full security policy.

## License

**AuraBoot 1.1 (v1.1.0-rc.1)** is available under the custom,
source-available [Community License 3.0](LICENSE.txt). It is not an OSI
open-source license. A review branch is not a published stable release.
The published [RC11](https://github.com/AuraBootTeam/auraboot/releases/tag/v1.0.0-rc.11)
retains its original Apache terms and assets.

- **Free business customization** — Commercial use, internal development,
  customer delivery, multi-tenant industry SaaS and private business code
  are permitted while retaining the official platform branding.
- **Branding** — Community retains the platform logo, name, platform brand
  theme and attribution. Business page titles, models, layout, field colors
  and built-in light/dark mode remain configurable.
- **Standard** — Perpetual internal-use white-label for a named using entity;
  no per-application, node or environment charge and no mandatory renewal.
- **Business** — Customer delivery and industry-product operation in the
  agreed scope. Annual acquisition-period expiry does not cancel rights
  already formed for delivered customers or launched products. Same-product
  subscriber growth has no incremental white-label fee.
- **Extensions** — Internal builders, domain configuration and original
  extensions are permitted. Using restricted platform code to operate a
  competing generic development platform for third parties is not.
- **Preserved licenses** — Independent packages, third-party components and
  previously granted Apache rights keep their terms. See [scope](LICENSE-SCOPE.md)
  and [NOTICE](NOTICE); white-label does not remove legal notices.

Read the [中文 FAQ](LICENSE-FAQ.md) / [English FAQ](LICENSE-FAQ-en.md).
Implementation, integration, training, hosting and support are separately
agreed services. [Contact](https://auraboot.com/contact) for a named order;
website promotion prices are not signed contracts.

<p align="center">Built with care by the <a href="https://github.com/AuraBootTeam">AuraBoot Team</a></p>
