# Purchase requests

This OSS plugin links suppliers, purchase requests, lines and notification records. These fixtures require a checkout. Start at the repository root using the [source setup](../../AGENTS.md) or [an external CLI](#test-an-external-cli-installation). For your own project without a checkout, use the [business acceptance guide](../../docs/system-reference/agent/testing.md). Use a disposable business tenant with permission to install plugins and create test members. Set AURA_API_URL to the API origin, AURA_TEST_TENANT to the exact decimal tenant ID and AURA_TOKEN to its installer JWT in a private environment. Use HTTPS or loopback.

## Install and inspect

```bash
app=examples/procurement
aura plugin validate "$app" --strict --json
aura diagnose page pofx_supplier_list -d "$app"
aura diagnose command pofx:approve_request -d "$app"
aura doctor --development --expect-tenant "$AURA_TEST_TENANT"
aura plugin plan "$app" --expect-tenant "$AURA_TEST_TENANT"
```

Review the target, new permissions and changes. Use the reviewed planDigest as APPROVED_PLAN only when authorized to install. Choose a new tenant if the namespace already exists with different roles.

```bash
aura plugin apply "$app" --expect-tenant "$AURA_TEST_TENANT" --yes --approve "$APPROVED_PLAN"
aura plugin verify "$app" --expect-tenant "$AURA_TEST_TENANT"
POFX_ALLOW_WRITE=yes node examples/procurement/with-members.mjs
```

The runner creates two unique members, signs in separately and checks tenant and grants. It suspends both accounts in cleanup and verifies suspension. If interrupted, review active sample members before retrying. To supply existing test identities instead, set POFX_BUYER and POFX_REVIEWER to JWTs for members assigned only pofx_buyer and pofx_reviewer respectively, then run `POFX_ALLOW_WRITE=yes node --test examples/procurement/acceptance.test.mjs`. Records remain for inspection.

| Operation | Expected evidence |
|---|---|
| Buyer creates supplier and request | Supplier display value resolves on the request |
| Submit without a line | HTTP 422, still draft |
| Add three items at 1.25 and two at 2.50 | Both subtotals and parent total of 8.75 read back |
| Reviewer creates supplier or buyer approves | HTTP 403, unchanged data |
| Submit, reject, resubmit, approve | Four notice records, final state approved, repeat approval returns 422 |
| Send twice to the local HTTP receiver | Four distinct events for this request, no duplicate IDs, approved totals in cents |

## Generate API and browser tests

Install web-admin dependencies and Chromium as in the [CLI guide](../../plugins/cli/README.md). Set PLAYWRIGHT_BASE_URL to the web origin and PW_STORAGE_DIR to the private directory containing a signed-in admin.json for the same tenant. When HOME is isolated, point PLAYWRIGHT_BROWSERS_PATH at an installed Chromium cache or install the matching browser in that home. Use Chinese UI labels. Open `/p/pofx_supplier` to inspect the list.

```bash
aura test generate examples/procurement --model pofx_supplier --out web-admin/.aura-tests
aura test run examples/procurement --model pofx_supplier --out web-admin/.aura-tests --yes
```

Run these tests serially in a quiet tenant. They write unique supplier names and check required input and persisted values. Copy generated files elsewhere to customize them with Node or Playwright. To check sensitivity, change the expected count increase from one to two in a copy and run it with `node --test`. Expect a failed assertion after one successful create.

## Integrate a receiver

Use a read-only integration identity for AURA_TOKEN. Configure an authorized RECEIVER_URL and a separate RECEIVER_TOKEN. Run `node examples/procurement/report.mjs` to send all visible notices as JSON POSTs containing requestId and state. The receiver must persist Idempotency-Key, reject conflicting duplicates and return 2xx on a replay. The script prints aggregates by state and delivery count. It stops on the first failed request. Retry only with deduplication enabled.

The sample demonstrates state transitions through command APIs. The list pages provide CRUD navigation. It does not enforce a post-approval freeze on new lines or implement a financial ledger. Both roles can create informational notices for side effects. Recheck authoritative request state before any consequential downstream action. The local test receiver keeps deduplication state only for the test lifetime.

## Generate the two-role scenario

After installing this plugin, run these commands from the OSS checkout root with the CLI built locally. The member helper needs installer credentials and the same private browser state as the supplier example.

```bash
aura test generate examples/procurement --model pofx_request --out web-admin/.aura-tests/approval
POFX_ALLOW_WRITE=yes node examples/procurement/with-members.mjs --generated
```

The helper creates separate buyer and reviewer accounts, runs the generated tests and suspends both members. For existing members export AURA_TEST_AUTHOR and AURA_TEST_REVIEWER as their respective JWTs and run `aura test run examples/procurement --model pofx_request --out web-admin/.aura-tests/approval --yes`. Each runner creates its own supplier, request and two lines. Approval uses scoped command API calls. Playwright additionally opens the list and checks the same record and localized final state after reload. Use --api on both generate and run to omit the browser.

To exercise just the multi-level reference chain, select pofx_line with --api and a separate output directory. The generator resolves the supplier before the request and the request before the line. The original hand-written acceptance test also covers the external notification receiver.

## Procure to pay with seven business identities

Run from the matching OSS checkout. The small starter above stays unchanged. The full builder extends it with order, receipt, inspection, return, stock movement, payable and payment models. To inspect all generated files without a server, choose a new directory and a fresh namespace.

```bash
(cd plugins/cli && npm ci && npm run build)
node --input-type=module -e "import {build} from './examples/procurement/build-full.mjs'; build('./purchase-demo','pudemo')"
node examples/procurement/check-changes.mjs
node scripts/audit-dsl-coverage.mjs --out /tmp/aura-coverage.json
```

The offline checks mutate a line formula, restore it and trace three changes. The process graph is an offline fixture. The live example uses state transition commands for review, approval and payment.

Use a disposable test tenant with member administration and plugin installation enabled. Set AURA_API_URL, AURA_TEST_TENANT and AURA_TOKEN privately. For a second-tenant denial check also set AURA_REPLAY_TENANT and AURA_REPLAY_TOKEN for a different tenant on the same server with command execution permission. Without those variables the report marks this check skipped. Use the matching OSS backend with the policy endpoints. No bank, mail or external workflow provider is needed.

```bash
AURA_PROCUREMENT_WRITE=yes node examples/procurement/rehearse.mjs
```

This command auto-approves plans for a randomly named new plugin and its upgrade. It also installs a separate policy probe and removes its three policies after checking the uninstall preview. It creates and signs in seven synthetic accounts and verifies suspension on cleanup. Records, plugin identities and suspended accounts remain in the test tenant. If interrupted, inspect active fixture members. Keep the printed ns for inspection.

| Stage | Checks |
|---|---|
| Buyer | Supplier, request, missing lines denied, quantity 10 at 20.00, calculated subtotal and header 200.00 |
| Reviewer and director | Threshold 100, early approval denied, independent review, unauthorized final approval denied, director approval |
| Warehouse and quality | Two deliveries of 6 and 4, two inspections, one returned unit, two stock movements totaling 9 |
| Finance, director and cashier | Payable of 18000 cents, early payment denied, separation of approval and payment, repeated payment denied, zero balance |
| Local HTTP receiver | Two identical deliveries yield one record, conflicting duplicate returns 409 |
| Upgrade | At minute 35 the 60-minute deadline has one warning. The 30-minute deadline is breached with two actions. Old version returns 409. Payment data is unchanged and the final plan is empty. |

For browser readback install the web dependencies, Chromium and admin storage state as above. Set PLAYWRIGHT_BASE_URL and PW_STORAGE_DIR and replace the example namespace with the ns returned by the rehearsal.

```bash
node examples/procurement/readback.mjs pp123abc
```

The browser checks 13 persisted records across ten lists after reload, including the approved request and paid payment. The API runner orchestrates operations, reads back records, reconciles quantities and calculates the payable and balance. Threshold routing is advisory. The high-value path is executed and the lower-value rule is evaluated separately. The application has no scheduled escalation, production stock ledger, payment gateway or concurrency guarantee. Do not use the example role grants or synthetic payment command for real funds.

## Repeatable award and allocation tests

Use the seven-identity setup above with both test tenants. The second tenant must not contain the generated plugin. To inspect a generated fixture offline in a fresh directory, run the following from the OSS root after building the CLI.

```bash
node --input-type=module -e "import {build} from './examples/procurement/build-full.mjs'; build('./purchase','awardqa','1.0.0',true)"
node plugins/cli/dist/index.js --json plugin validate ./purchase --strict
node plugins/cli/dist/index.js --json test generate ./purchase --api --suite ./purchase/award-suite.json --out ./award-checks
```

Review award-suite.json alongside the [JSON Schema](../../plugins/cli/templates/business.schema.json), award-checks/suite.json and the generated Node test. The final true enables sandbox-only delete commands, a hard-delete award parent and a deliberately failing command. Never import this variant into a shared or production tenant.

For end-to-end acceptance the following command builds a fresh namespace, installs it, runs the entire purchase cycle and executes the suite with temporary identities. It verifies two successful runs and two expected failures before reporting completion. The normal purchase records remain for browser inspection.

```bash
AURA_PROCUREMENT_WRITE=yes node examples/procurement/rehearse.mjs --award-suite
```

The suite covers two suppliers bidding on four materials. Each award joins the supplier and material. Allocations and parcels are two nested levels. The numeric rule selects joint approval at 100 and either approver at 99. The application checks that decision against the configured entry command. Transition commands implement both voting orders, serial review, return and resubmission, withdrawal and alternate approval. The two races compare simultaneous requests with serial control runs of each command. One request must succeed and one must return HTTP 409.

For rollback, the first allocation write is valid and a second has an invalid quantity. The runner requires the side-effect error, the original parent and the same child PID inventory. For a separate test failure the rehearsal expects 11 units instead of the actual 10 and checks all five inventories against their baselines. After upgrade the old suite must reject the rule version with no writes. The browser readback command above verifies the main purchase records after these tests.

Cleanup uses one generated text marker per fixture, stores returned PIDs in memory and verifies them before deletion. A soft-deleted allocation retains its storage row. The separate disposable award parent exercises native nested cascade deletion. Ordinary errors trigger cleanup. If execution is killed, inspect and dispose of the test tenant. Avoid replaying with reused actor credentials on a different deployment.

## Test an external CLI installation

Follow the [npm quickstart](../../docs/system-reference/agent/README.md) in a separate directory or install the approved CLI archive in an empty project. Point AURA_CLI_PROJECT at the absolute project root containing node_modules, return to the repository root and keep the external CLI on PATH. Set these variables in
the shell used for the rehearsals above. The example fails on a missing,
linked or mismatched package. Unset both to resume source development.

```bash
export AURA_CLI_PROJECT=/absolute/path/to/consumer
export AURA_CLI_VERSION=2.0.2
node examples/procurement/check-changes.mjs
```

The offline check does not verify live compatibility. Use the authorized
tenant and write controls above for the award suite and browser readback.
