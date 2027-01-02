<h1 align="center">
  <img src="docs/assets/readme/wordmark.svg" width="340" alt="AuraBoot">
</h1>

<p align="center">
  <a href="https://github.com/AuraBootTeam/auraboot/stargazers"><img src="https://img.shields.io/github/stars/AuraBootTeam/auraboot?style=flat&amp;logo=github&amp;color=1675cd" alt="GitHub Stars"></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/Java-21-148149" alt="Java 21"></a>
  <a href="LICENSE.txt"><img src="https://img.shields.io/badge/license-Community_3.0-186abc" alt="Community License 3.0"></a>
  <a href="https://auraboot.com/docs/"><img src="https://img.shields.io/badge/docs-auraboot.com-161b22" alt="Documentation"></a>
  <a href="https://github.com/AuraBootTeam/auraboot/issues"><img src="https://img.shields.io/badge/community-Issues-e56832" alt="GitHub Issues"></a>
</p>

<p align="center">
  <a href="https://auraboot.com/#interactive"><img src="docs/assets/readme/en/demo.svg" width="266" alt="Try AuraBoot"></a>
  <a href="https://auraboot.com/showcase/"><img src="docs/assets/readme/en/showcase.svg" width="266" alt="Browse examples"></a>
</p>

<p align="center"><strong>English</strong> | <a href="README.zh-CN.md">简体中文</a></p>

**v1.0.0 license** · Platform-owned code is source-available under [Community License 3.0](./LICENSE.txt), not an OSI-approved license. Gitee may show Apache-2.0 from the historical `LICENSE-LEGACY-2.0.txt` file. [Terms by version and commercial scope](https://auraboot.com/license/).

## An enterprise application platform for developers and AI agents

**Build the common parts once. Keep the business logic yours.** Define a model and AuraBoot gives you a list, forms and detail pages. A developer or an AI agent can change those definitions. When a customer needs a new operation, add a command or a plugin without rebuilding the application.

[Install locally](#quick-start) · [Developer guide](https://auraboot.com/docs/)

![Delivery planning on a board, a timeline and a quotation dashboard](docs/assets/readme/en/board-1.webp)

## What you can build

A delivery team can plan work, approve changes and review costs in one application. The same building blocks work for service requests, customer follow-up and equipment inspections.

| What the team needs | What you define |
| --- | --- |
| A usable first version | Models, fields and relationships drive default pages. Refine the layout in the designer. |
| Different views for each role | Use a table, board, calendar or Gantt chart over the same records. |
| A decision people can explain | Rules select a route. Approval tasks assign responsibility. An SLA sets a deadline. |
| A reliable action | A business command checks access and applies the operation. Automation can react to events. |
| Multiple tenants | Scope access by tenant, organization and role. Follow operations in the audit log. |
| A reusable application | Package pages, commands and components as plugins. Keep customer-specific logic in extensions. |

## A delivery project in five screenshots

Follow a **CNY 120,000** quote (budget **CNY 128,000**) across **six items** and **62 person-days**. These are screenshots of a configured English example. The local sample includes Chinese business data, even with English menus.

**Who owns the next step?** Each card represents a delivery item. Open the same data on a timeline to spot overlapping work.

![Delivery items grouped by status](docs/assets/readme/en/kanban.png)

<details>
<summary>See the schedule for these items</summary>

![Gantt schedule for the delivery team](docs/assets/readme/en/gantt.png)

</details>

**Where does the money go?** Open the quote to compare effort, rates and amounts. The dashboard groups the same items by category.

![Quote with line items and totals](docs/assets/readme/en/quote.png)

<details>
<summary>Open the full dashboard</summary>

![Totals, breakdown and individual delivery items](docs/assets/readme/en/dashboard.png)

</details>

<details>
<summary>Filter to two items • CNY 48,000 / 24 person-days</summary>

![Dashboard after selecting one delivery category](docs/assets/readme/en/filtered.png)

</details>

[Explore the quotation](https://auraboot.com/showcase/complex-quotation/) · [Approval and routing](https://auraboot.com/showcase/rules-approval/) · [Deadlines and reminders](https://auraboot.com/showcase/sla/)

[Models and pages](https://auraboot.com/showcase/model-pages/) · [Linked charts](https://auraboot.com/showcase/component-dashboards/) · [Reports](https://auraboot.com/showcase/component-reports/) · [Automation](https://auraboot.com/showcase/automation/)

## Architecture

A **model** defines the records. A **page** presents them. A **command** decides what an operation can do, subject to **permissions**. A **process** coordinates people over time. A **plugin** packages these definitions and any custom code.

![Architecture diagram showing entry points, business operations and data](docs/assets/readme/en/board-2.webp)

Consider accepting a delivery. A page button and an authorized agent can call the same command. That gives the server one place to reject an unauthorized action, apply a budget rule and record the outcome. Hiding a button alone cannot enforce that policy.

The delivery demo runs on Core. **Live approval tasks and SLA reminders require Aura BPM**. Evaluating a rule alone creates no task. CRM and other application suites are separate installations.

Java 21 · Spring Boot · React · PostgreSQL　|　[Architecture](ARCHITECTURE.md) · [Performance and tracing](docs/system-reference/oss-web-performance-and-tracing.md)

## Two ways to use AI

**Build an app.** Ask a coding agent to add a delivery date while preserving existing records. Skills explain the conventions. The agent edits the DSL, then the CLI checks the result and shows the proposed changes. Review the plan before importing. Reopen an existing record to check its amount and status.

**Work inside the app.** Ask an agent to draft a delivery task. Review the assignee and date before confirming, then reopen the task list. This path requires a configured model, tools and access to the target records.

![Developer workflow and business agent workflow, illustrated](docs/assets/readme/en/board-3.webp)

[Set up the CLI and Skills](docs/system-reference/agent/README.md) · [See a draft](https://auraboot.com/showcase/agent-draft/) · [Check an action](https://auraboot.com/showcase/agent-action/)

## Extend an application

For a delivery check, start with a button bound to a command. Add a custom component to show the checks together. Connect an existing system through events or an API. When the next project needs the same workflow, distribute the workspace as a plugin.

![Illustration of a delivery check extension on a quotation](docs/assets/readme/en/board-4.webp)

Try the following **offline** after the [CLI setup](docs/system-reference/agent/README.md). In a fresh project directory, inspect the schema and create a configuration plugin.

```bash
aura schema list
aura schema get command --examples
aura --agent-mode plugin init tickets --ide --non-interactive --plugin-id com.acme.tickets \
  --namespace tickets --display-name Tickets --plugin-type config
```

Generate pages and commands from the sample model. Validate and build the bundle in `dist/`. This does not install it on a server.

```bash
cd tickets
aura dsl scaffold commands tickets_sample
aura dsl scaffold pages tickets_sample
aura --agent-mode plugin validate . --strict
aura --agent-mode dsl diagnose
aura test plan .
aura --agent-mode dsl plan .
aura --agent-mode plugin build .
ls dist
```

[Plugin tutorial](docs/system-reference/agent/development.md) · [Integration APIs](packages/open-platform-sdk/README.md) · [Extension examples](https://auraboot.com/showcase/extensions/)

## Quick Start

**Choose one route.** The [browser demo](https://auraboot.com/#interactive) uses simulated data and resets on refresh. Use a fresh directory and a separate workspace for each local route.

- **Explore delivery**. Run the two Docker commands below and choose the official demo. Complete a milestone, refresh, then update progress separately and reopen its history.
- **Build a Tickets app**. [Jump to project creation](https://auraboot.com/docs/getting-started/installation/), choose a blank workspace and sign back in after import to see Tickets.

|Goal|Where to start|
|---|---|
|Try locally and keep changes|Use the two Docker commands below. Choose the sample project or an empty workspace. No host Node.js or global Aura CLI required.|
|Build a business plugin|Use an existing instance. [Install the CLI and Skills in your project](docs/system-reference/agent/README.md) and run `pnpm exec aura` locally.|
|Change platform code|Use the separate source build below. Allow time for dependency downloads and compilation on the first run.|
|Verify a native foundation package|[Verification steps](distribution/application/native-install.md) require an existing candidate and its receipt. The candidate excludes sample data and has no public download.|

The [browser demo](https://auraboot.com/#interactive) resets on refresh. To save changes, use the local project demo. No model key is required.

Run in a new, empty directory with an unused Compose project name. Use Linux AMD64 containers, Docker Compose v2 with `--wait`, curl and a free port 3000.

```bash
curl -fsSL https://auraboot.com/install/1.0.0-3/compose.yaml -o compose.yaml &&
docker compose up -d --wait
```

Open [localhost:3000](http://localhost:3000), create your administrator account and choose the project delivery example (Chinese records) or a blank workspace. Restart with `docker compose up -d --wait`. For local trials only. Do not use for upgrades.

### Create a local application

Use Node.js 22+, npm, Linux AMD64 containers and Docker Compose v2 with `--wait`. Start in an empty directory in Bash or Zsh (WSL2 on Windows). The local install pins pnpm before Corepack can pick a different version. Check for `9.15.9` before creating the project.

```bash
npm install --prefix .auraboot-tools --ignore-scripts --no-audit --no-fund pnpm@9.15.9
export PATH="$PWD/.auraboot-tools/node_modules/.bin:$PATH"
pnpm --version
pnpm create auraboot my-app
cd my-app
pnpm check
pnpm bundle tickets
pnpm dev
```

Open the printed URL, create an administrator and choose a blank workspace named `Huachen`. Keep this terminal open. Set the same origin for login and import. Replace 3000 if you changed the port. Enter the administrator email and password at the CLI prompts.

```bash
export AURA_API_URL=http://127.0.0.1:3000
pnpm exec aura login --tenant Huachen
pnpm exec aura plugin import plugins/tickets --target "$AURA_API_URL" --dry-run
```

Check the target, workspace and 20 resources before applying to this fresh trial.

```bash
pnpm exec aura plugin import plugins/tickets --target "$AURA_API_URL" --yes
```

Sign out and back in to see Tickets. If you see 401, log in again with the workspace name. Use `pnpm stop` to stop the project and retain data.

<details>
<summary>Build from source</summary>

**Build the stable release locally.** Install Git, Docker Compose v2 with `--wait`, Python 3.8+, Bash and curl. Windows users can use WSL2. Start in a fresh directory with free ports 3000 and 15432. Run once only. This imports sample data and can overwrite configuration. Never reuse an existing database.

```bash
git clone --depth 1 --branch v1.0.0 https://github.com/AuraBootTeam/auraboot.git auraboot &&
cd auraboot &&
test "$(git rev-parse HEAD)" = "808dbab8230b43b67ed6d95a89fccf72dc0230c4" &&
python3 scripts/prepare-quickstart-env.py --file .env --new-local-evaluation &&
docker compose --profile full up --build -d --wait &&
bash ./scripts/project-delivery-demo.sh
```

Open [localhost:3000](http://localhost:3000) with `admin@auraboot.com` / `Test2026x` and change the password immediately. Open the Huachen project, complete one pending milestone and reload. The completed count should move from **2/4 to 3/4**. On later visits, just sign in.

After a successful install, restart from the project directory with `docker compose --profile full up -d`. Do not repeat initialization.

</details>

<details>
<summary>Alternative · install from a verified release archive</summary>

1. From the [stable release](https://github.com/AuraBootTeam/auraboot/releases/tag/v1.0.0), download **auraboot-1.0.0-source.tar.gz** and **source.sha256** into an empty directory. GitHub's automatic archives omit the resource manifest. Keep `.auraboot-source.json` after extraction.
2. Use Bash, curl, Python 3.8+ and Docker Compose v2 with fresh volumes and free ports. Keep preview databases separate. On Windows use WSL2. Stop on any error.

```bash
(
set -e
if command -v sha256sum >/dev/null; then sha256sum -c source.sha256; else shasum -a 256 -c source.sha256; fi
test ! -e auraboot-1.0.0
tar -xzf auraboot-1.0.0-source.tar.gz
cd auraboot-1.0.0
python3 scripts/prepare-quickstart-env.py --file .env --new-local-evaluation
docker compose --profile full up --build -d
docker compose --profile full ps
)
```

Wait until the backend is healthy. Run this **once on the empty instance** in the same shell. It overwrites configuration. Never use it to upgrade or repair an installation.

```bash
cd auraboot-1.0.0 && bash scripts/project-delivery-demo.sh
```

</details>

[Installation guide](https://auraboot.com/docs/getting-started/installation/) · [Project walkthrough](https://auraboot.com/docs/getting-started/project-delivery/) · [Native foundation package without demo](distribution/application/native-install.md)

## Community and support

[Report an issue](https://github.com/AuraBootTeam/auraboot/issues/new/choose) · [Contribute](CONTRIBUTING.md) · [Report security issues privately](SECURITY.md) · [Discuss implementation or support](https://auraboot.com/contact/)

## License

AuraBoot uses [Community License 3.0](LICENSE.txt). It is **source-available, not OSI open source**. Commercial use, customer delivery and industry SaaS are allowed subject to the license, including retention of the official logo, name, brand theme and attribution. Operating a competing generic development platform with restricted code is prohibited.

White-label rights require a separate agreement. Standard covers internal use by a named entity. Business covers customer delivery and industry products within the agreed scope. Independent SDK packages, third-party notices and previously granted rights retain their own terms.

[License scope](LICENSE-SCOPE.md) · [FAQ](LICENSE-FAQ-en.md) · [Notices](NOTICE) · [Plans and services](https://auraboot.com/pricing/)
