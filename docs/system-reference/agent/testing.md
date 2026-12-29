---
title: Test business behavior
type: system-reference
status: active
created: 2026-12-29
---

# Test business behavior

In the plugin directory run `aura test plan .`. This lists candidate checks. Use `aura skills show testing --section 'Generated checks'` to select a generator. For a supported create command try `aura test generate . --api`. If several models match, supply `--model` with the exact code. Review the generated command, input and cleanup before running it. Run customized copies using their native runner.

Use a disposable authorized tenant with the reviewed plugin installed via [delivery](delivery.md). Confirm the endpoint, tenant and actor. Supply AURA_API_URL, AURA_TEST_TENANT and AURA_TOKEN privately for the simple create case. Only after authorizing writes run `aura test run . --api --yes` with the same selection. For approvals use separate author and reviewer identities. For nested references or multiple voters use the **Multi-role acceptance** section of auraboot-testing and the installed templates/business.schema.json. Write explicit fixtures for ambiguous paths.

## Purchase order acceptance card

For a seven-role workflow, capture initial IDs and totals and use a unique run marker. Keep the fixture quantities and currency units explicit.

| Exercise | Independent observation |
|---|---|
| Submit empty, add lines, reject, resubmit and approve | Empty fails without a write. Read status, line totals and notification IDs after each transition. |
| Receive 6 and 4, return 1, pay an invoice of 18000 cents | Net inventory increases by 9. Paid amount is 18000 cents and outstanding balance is zero. |
| Repeat a valid operation as a denied role and read from another tenant | Confirm the expected denial, unchanged record and no visibility outside the tenant. A failed login is inconclusive. |
| Race two approvals on one version and induce a controlled fixture failure | One approval wins. Verify the loser has no extra effect. Read parent and children after rollback. |
| Remove only run-owned fixtures and repeat | Compare ID sets with the baseline, including unrelated records. Report leftovers even on assertion failure. |

For UI coverage install Playwright, its browser and private storage state for the intended user. Submit an invalid form, check for no write, complete a valid operation, reload and compare visible labels, available actions and persisted IDs. Keep screenshots free of sensitive data. Report API and browser checks separately.

The [full procurement walkthrough](../../../examples/procurement/README.md#procure-to-pay-with-seven-business-identities) uses repository fixtures and additional runtime prerequisites. A CLI-only project can apply the same assertions to its own plugin.
