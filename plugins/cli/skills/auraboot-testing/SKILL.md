---
name: auraboot-testing
description: Derive and run AuraBoot plugin acceptance checks from DSL, using API readback, negative controls and Playwright.
---

# Test an AuraBoot plugin

## Design checks

1. From the plugin directory run `aura plugin validate --strict` and `aura test plan .`. The JSON lists candidate checks only. Inspect the referenced field, command and page with `aura schema get field --examples` and the corresponding resource files. Add explicit business rules for legal and illegal transitions, ownership, references and side effects. Never infer a transition from enum order.
## Live acceptance

2. For live tests use a disposable tenant you can write to. Run `aura doctor --development --expect-tenant "$AURA_TEST_TENANT"` as installer. Stop on a mismatch. Preview with `aura plugin import . --dry-run`. Confirm conflicts and scope before applying. Use separate low-privilege test identities for business operations.
3. Give each run a unique name. Record an initial count and record identifiers through the API. For every permission, run the same valid input under authorized and ungranted identities. Verify denial and unchanged data through an independent read. Treat login failures separately. Never retry a non-idempotent command blindly.
4. In Playwright locate controls by role and accessible name. Submit an empty form, assert the required message and no write, create a record, edit it, apply an allowed transition and reload. Compare the persisted ID and status, visible labels and actions. Try the forbidden transition directly through the command API. Save a stable screenshot and review it for raw codes.
## Evidence and cleanup

5. Record each pass, failure, skip and blocker separately with client and platform versions. Keep credentials and browser storage private. Suspend run-owned test members and dispose of the isolated fixture according to the operator's retention policy. Never delete shared data.

For a runnable example see `web-admin/scripts/test-agent-delivery.mjs` and the CLI README in the OSS checkout. Adapt its selectors and assertions to your DSL.

## Generated checks

Run `aura test generate . --api` for a create command with required text fields. Use --model to choose a model. Review .aura-tests/create.test.mjs. With AURA_API_URL, AURA_TOKEN and AURA_TEST_TENANT set for an authorized disposable tenant, use `aura test run . --api --yes`. Add --playwright to both commands for a Chinese list page with a create toolbar. Use a trusted output directory with @playwright/test installed, PLAYWRIGHT_BASE_URL and PW_STORAGE_DIR/admin.json. Run customized copies directly with their native test runner. The CLI rejects changed output.

Use `aura diagnose command <code> -d .` for role, input and field checks. Correlate an X-Trace-Id with `aura trace <id> -d . --log <authorized-log>`. Keep raw logs private.

## Relations and approvals

Choose a model explicitly with `aura test generate . --model <model> --api`. Review the generated command sequence before accepting writes. AURA_TEST_AUTHOR supplies the creator JWT. Add a distinct AURA_TEST_REVIEWER for approval graphs. Pin AURA_TEST_TENANT and run `aura test run . --model <model> --api --yes`. With --playwright the generated case drives the command API and checks the persisted state in the browser. Use separate output directories for different models. Cycles or ambiguous paths require a hand-written fixture.

## Multi-role acceptance

For multiple approvals or nested references, start from templates/business.schema.json in the CLI package. Use an isolated tenant. Run `aura test generate . --api --suite award-suite.json --out ./checks --json`. Check every role, create and delete command, transition, rollback fixture and cascade target in checks/suite.json. Include distinct controls for both voting orders, alternate approvers, stale versions and unrelated data. Use synthetic scalar values and fixture aliases only.

Set AURA_TEST_ACTORS from a private role-to-token map and supply AURA_API_URL, AURA_TEST_TENANT, AURA_REPLAY_TENANT and AURA_REPLAY_TOKEN. Keep credentials out of files and logs. Verify the plugin version and perform authorized writes with `aura test run . --api --suite award-suite.json --out ./checks --yes --json`. Confirm summary.remaining is zero, compare independent records, repeat, and retain the summaries. Distinguish normal cleanup from interrupted runs. See examples/procurement/README.md in the OSS checkout for the full rehearsal.

## Check a purchase order without a checkout

From a project with a local CLI install, inspect `node_modules/@auraboot/cli/templates/business.schema.json` for suite inputs. The repository example is optional. For a purchase order receive 6 then 4 units, return 1 and assert net stock 9. Compare the actual payment to the agreed invoice in integer minor units. Test wrong-role denial with valid input, a duplicate approval and a second tenant. Require unchanged persisted data after each refusal. Repeat with new run IDs and report skipped browser or tenant checks explicitly.
