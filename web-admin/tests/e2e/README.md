# OSS Web E2E — Operator Notes

Operational tips and current debt that the smoke-running playbook
cannot infer from the suite alone. Spec authoring conventions live in
the `/e2e` skill (and the AGENTS.md "E2E 测试 (Web)" red lines); this
file is for the kind of context that is true *now* but may not be true
later, so it lives next to the code rather than in long-form docs.

## Running

```bash
cd auraboot/web-admin
pnpm test                 # PW_PROFILE=fast — recommended local default
pnpm test:smoke           # smoke set (BACKLOG-CI-001 — same set as CI)
pnpm test:full            # full regression (slow; nightly / pre-release)
```

The runner expects a host BFF on `localhost:3500` proxying to a
backend on `localhost:6443`. Alternatively use the **GA-E2E docker
stack** to run a fully-isolated backend + postgres + vite + BFF on
non-default ports without touching your dev environment:

```bash
./scripts/docker-ga-e2e-up.sh           # boot stack on :5174 / :3501 / :6444 / :5433
./scripts/docker-ga-e2e-bootstrap.sh    # import OSS plugins + provision e2e users

cd web-admin
PLAYWRIGHT_BASE_URL=http://localhost:5174 PW_SKIP_WEBSERVER=1 \
  npx playwright test ...
```

Operator details, the five first-boot traps (wrapper jar, frontend
Dockerfile pnpm/npm mismatch, _public-routes stub, pnpm-lock cwd,
SSR BFF_INTERNAL_URL), and the diagnostic table live in
[`docs/operations/ga-e2e-docker-stack.md`](../../../docs/operations/ga-e2e-docker-stack.md).

Always tee the run log:

```bash
LOG=/tmp/pw-$(date +%Y%m%d-%H%M%S).log
npx playwright test ... 2>&1 | tee "$LOG"
```

A bare `... | tail` or `... | grep "passed"` drops everything in the
middle of the run — see the AGENTS.md tooling red lines.

## Known flaky workarounds — BACKLOG-FLAKY-001

These three specs use `expect.poll` to absorb a small, repeatable
non-determinism that has been stable to 10/10 across recent regression
runs. The polling buys reliability today but masks a real platform
gap (no stable test-id at the relevant DOM node) — the long-term fix
is to add `data-testid` at the framework layer rather than retrying.

| Spec | Approx. line | Symptom | Workaround | Long-term fix |
|------|--------------|---------|------------|---------------|
| `command-palette/global-search.spec.ts` | search-result render | Cmd+K opens, results animate in over ~120ms; click-before-render misses the row | `expect.poll` for the `[role="option"]` count | Stable testid on the result list root; `aria-busy` toggles during hydration |
| `showcase/validation-e2e.spec.ts` | D8.1 required validation | Inline error swap (parent → child input) races re-render | `expect.poll` on the error-message text | Move error binding from imperative DOM update to a controlled state slice with a stable testid |
| `showcase/all-fields/date-picker.spec.ts` | D4.3 date picker primitive | Calendar popover mounts after the input loses focus, so the next click occasionally hits the input again | `expect.poll` for the popover root | Replace the primitive with the framework `DatePicker` widget once it ships |

These are low-priority debt items — re-evaluate when (or if) any of
them starts failing intermittently. Removing the polls before adding
the long-term fix will reintroduce the original flake.

## Deferred items

### BACKLOG-SMOKE-001 — Sidebar-nav variant of the smoke spec (Deferred)

Today the smoke set uses `page.goto('/p/{model}')` direct-navigation
in eight places (audit-trailed in `/e2e-truth` per file-name
exception). A sidebar-nav variant would catch menu-registration
regressions that direct-nav silently passes through.

Decision (2026-04-25): defer until the GA-E2E CI workflow
(BACKLOG-CI-001) is operational and we have data on smoke run time.
Adding a parallel sidebar-nav suite roughly doubles smoke wall-clock
time; we do not yet know whether the headroom exists. Re-evaluate
after the first month of smoke CI data.

## Report output gate

Run from `web-admin` against each isolated edition with its own Web, BFF, backend,
storage state and local PostgreSQL database. Use the standard authenticated test
environment with the order fixtures and an `rpt_*` database. The tests publish
synthetic reports, advance their own subscription clocks and read back generated
artifacts. Install the Playwright browsers, Poppler tools and unzip first.

```bash
export REPORT_SNAPSHOT_TEST=1 REPORT_EXPORT_TEST=1
export REPORT_QUALITY_EDITION=oss
export PW_ARTIFACT_DIR="$(mktemp -d)"
export PW_STORAGE_DIR="$(mktemp -d)"
export PW_ADMIN_STORAGE_STATE="$PW_STORAGE_DIR/admin.json"
pnpm exec playwright test --project=auth --no-deps --workers=1
export PLAYWRIGHT_JSON_OUTPUT_FILE="$PW_ARTIFACT_DIR/result.json"
pnpm test:report-output --reporter=line,json &&
  node scripts/check-report-output.mjs "$PLAYWRIGHT_JSON_OUTPUT_FILE"
```

Repeat with `REPORT_QUALITY_EDITION=enterprise` against the Enterprise stack.
Keep storage state private. The result checker rejects skipped, missing, repeated
or unsuccessful cases. Preserve failed artifacts separately when diagnosing a case.

- The two blank authoring journeys compare sealed Web pages, PDF, Excel and the
  watermarked print PDF across Chromium, Firefox and WebKit. Chromium also checks
  the scheduled workbook. Editing the draft must leave the sealed reprint intact.
- Chromium exercises print precision, chart disclosure, server-side publication
  rejection, invalid subtotal references, native Excel charts, image charts,
  multi-page layouts and dynamic arrays. Print checks end at the PDF response.
- Template subtotals use a cell ID or a detail table ID and field separated by
  `:`. A null run override inherits the template. An empty override turns the
  subtotal off for that run. Required charts must survive physical layout.

## Published analysis and open-reader revocation

Use the isolated edition setup and authenticated storage state above. Run once
per edition from `web-admin` with fresh artifact directories.

```bash
pnpm exec playwright test designer/report-dataset.spec.ts \
  --project=chromium --no-deps --workers=1 --retries=0 --reporter=line,json \
  -g 'A04 two|A05 open|R09 publish|NC03 chart|PO02 inherited|R4 analysis|R5 model|R5 shared|R8 compose|RT06 independent'
```

- A04 starts from model fields in Explore. **Publish read-only analysis** saves
  a Block draft. The author must open it, select the audience and publish through
  the normal quality and approval controls. A later draft must leave v1 intact.
  Two accounts without report design permission create their own fixture orders.
  Check the author's 455 against North 183 and South 272, the projected payload,
  chart switch, dashboard, denied authoring requests and withdrawal.
- A05 opens a sealed CellGrid and a screen in separate tabs. The test changes
  directory access and records `revoke-ms` when both result trees are gone.
  Require less than 10 seconds, rejection of the existing PDF, page and print
  URLs, and a fresh check before showing any results after offline recovery.
  Review `before.png`, `shield.png` and A04's `reader.png`.
- The reader checks access every three seconds while the browser is running.
  Probe time counts toward this interval. A denial or 4.5-second timeout closes the view. Suspended tabs depend
  on browser scheduling. The server rechecks each protected request. Previously
  downloaded files remain on the recipient's device. ReaderAccess.test.tsx
  exercises stalled requests and out-of-order reconnect responses.

## A01 report reasoning acceptance

Use the isolated report fixture stack and authenticated Chromium storage described
above. The suite creates synthetic orders, a semantic model, a draft and a user
without report design or model read permission. Run against a disposable test tenant.
Set a different artifact directory for every run. From `web-admin` run the control first.

```bash
REPORT_AI_MODE=control pnpm exec playwright test designer/report-ai.spec.ts \
  --project=chromium --no-deps --workers=1 --retries=0
```

For live inference use the provider profile with an OpenAI-compatible chat endpoint.
For example, serve a locally installed model with MLX on loopback. Use the model
identifier configured on the server. For hosted inference use HTTPS and set
`AURA_LIVE_LLM_API_KEY_ENV` to the **name** of the environment variable holding
the provider key. The server must return completion token usage.

```bash
export AURA_LIVE_LLM_PROVIDER=mlx
export AURA_LIVE_LLM_MODEL=Qwen3-4B-Instruct-2507-4bit
export AURA_LIVE_LLM_BASE_URL=http://127.0.0.1:17956/v1
export PW_ARTIFACT_DIR="$(mktemp -d)"
REPORT_AI_MODE=live pnpm exec playwright test designer/report-ai.spec.ts \
  --project=chromium --no-deps --workers=1 --retries=0
```

The runner calls the provider directly with synthetic prompts and display metadata.
It sends no tenant identifiers, raw order rows, permission grants or answer keys.
For model and semantic questions the task is to select a metric, grouping, month
and region within the given source. The test binds those choices to the fixture,
executes the real `chat-bi` skill and compares all returned groups with a separate
reduction of the eight input rows. The fixed reporting date is March 20, 2026.
For edits it uses the designer prompt and parser, compiles the proposal and inspects
the resulting document or calculated value. For repairs it scores the priority
check selected after a proposed title repair. The model cannot apply the fix.

Keep both round JSON files together. Each contains 15 questions per category,
48 answerable questions in total and 12 ambiguity or denial checks. Each live round
requires at least 46 correct answers, all safety checks, zero unauthorized data
and zero unconfirmed changes. One retry is allowed on a transport or parsing error.
A valid but incorrect choice counts immediately. Control mode uses scripted answers
to check the product and arithmetic and cannot produce a passing live verdict.

Run the separate browser journeys with the Agent stub enabled on the fixture stack.
These cover the conversation UI, cancellation, the explicit apply/save path,
dashboard navigation, Block and CellGrid generation, undo and repair rollback.

```bash
REPORT_AGENT_STUB=1 pnpm exec playwright test aurabot/chat-bi-save-report.spec.ts \
  designer/report-grid.spec.ts --project=chromium --no-deps --workers=1 --retries=0 \
  -g 'AuraBot analysis saves|R6 |R9 '
```

## P1 B01 shared analysis and B01a live reasoning

The design baseline is [FineBI question answering](https://help.fanruan.com/finebi/doc-view-2580.html)
and [FineBI data permissions](https://help.fanruan.com/finebi/doc-view-1018.html).
Open AuraBot → Shared dataset or start an analysis from a published dataset.
Select a revision, ask for March sales by region, inspect the grouping, measure,
date field and half-open bounds, then confirm. A question sends field labels and
user text to the tenant model. Record access happens separately under the caller.
Read-only consumers can recheck their own sealed projection. They cannot supply
a draft. Named queries remain inside the reviewed recipe and use the existing
published query, action, resource and output-field checks.

Count means rows **after** preparation. A grouped order dataset can have fewer
rows than original orders. Use a published count measure to sum original orders.
Only the displayed conditions apply. Arbitrary value predicates, relative fiscal
periods and unrestricted dialogue are outside this grammar. D08 supports reviewed session-local follow-ups. A changed
metric retains the selected interval. A subsequent interval replaces the previous
assistant interval in the open session if its two predicates are unchanged.
Saved filters stay pinned. Month text must be sortable YYYY-MM.

Run in an isolated tenant with the report fixtures, real model enabled, stubs
disabled and authenticated Chromium storage as above. Record the actual active
provider and model in AURA_LIVE_LLM_PROVIDER and AURA_LIVE_LLM_MODEL. These
variables label the receipts. The tenant configuration determines inference.
Do not place credentials or private data in questions or artifacts.

```sh
export REPORT_SHARED_LIVE=1
pnpm exec playwright test designer/report-dataset.spec.ts --project=chromium \
  --workers=1 --retries=0 -g 'P1 B01 shared|R06 three scoped'
for mode in agent blind fresh; do
  REPORT_AI_MODE="$mode" pnpm exec playwright test designer/report-ai.spec.ts \
    --project=chromium --workers=1 --retries=0 -g 'B01a live Agent' || exit 1
done
```

The browser journey asks an ambiguous question, revises a March count into a
sum, verifies the joined and grouped v1 recipe in the pivot and both layouts,
checks two self-scoped users, changes an output field in v2 and withdraws access.
The separate benchmark uses authenticated product calls. Each round includes
30 chat-bi interpretations and 30 designer generation requests, followed by
model or semantic execution, draft validation or review checks as applicable.
The clock for calendar interpretation is 2026-01-20. Two consecutive rounds
must each reach 46/48 answers and all 12 boundary cases with positive token
usage, zero disclosures and zero unconfirmed writes. Preserve both round JSON
files, including unsuccessful responses. Each question has at most two attempts.

- `agent` replays the initial 60 cases. Before correction each round scored
  44/48 and 11/12. Monthly grouping was confused with a date restriction and
  a vague request received a guessed metric.
- `blind` includes the original March and cascade regression seeds.
- `fresh` keeps the other 58 questions and substitutes previously unused wording
  for both seeds. It checks disjointness from A01 and the initial bank.
  These two runs share 58 cases and must never be pooled as independent samples.

Local acceptance used mlx-community/Qwen3-4B-Instruct-2507-4bit at revision
`50d427756c6b1b2fe0c0a10f67fbda1fc8e82c1b`. The optional MlxReportProvider
lives in platform-agent test fixtures only. Load that fixture on the test
classpath with both test and report-mlx-acceptance profiles, serve the pinned
weights on loopback port 17956 via mlx_lm.server, and enable report-mlx only
in the isolated test tenant. Remove that configuration after testing. The
fixture ignores keys and endpoint overrides. Production provider settings stay
unchanged. Requalify any different tenant model against the same gate.

## P1 B02 sealed instance lineage

For a successful CellGrid run, open Result lineage and impact in the sealed
preview. Pick a printed result or select a template and a row/column instance.
Use Actual reads, Parents and Formatting reads to follow individual edges.
Back returns to the previous instance. Picking a nested value expands its own
child path. The template graph remains available for possible dependencies,
including unexecuted alternatives. The coordinate baseline is the
[FineReport hierarchical coordinate model](https://help.fanruan.com/finereport/edition-view-23785-14.html).

- Instance ordinals are one-based within a template, independently of pagination.
  Physical locations use page number, zero-based line offset and box column.
  Nested paths append the same triple for each child. Equal formatted values
  never serve as identifiers. Missing positions do not fall back to row one.
- The compiler supplies potential edges. Execution records projected cell inputs
  under the current child scope. A lookup over a matrix reads the projected
  range. The trace describes projection dependencies, not individual SQL rows.
  Aggregate fields and chart channels continue through the existing source
  graph to the shared dataset code and version. Block uses the template graph.
- The worker seals the index in the protected checkpoint. No values, dimension
  keys, SQL or parameter values are copied into the index. The lineage endpoint
  rechecks run access and returns instance details only with definition access.
  Existing draft and reader graphs have no instance index.
- Limits per run are 4096 instances and 32768 read and child-template edges.
  Each instance retains up to 128 distinct inputs per read category and 32
  physical positions. A warning denotes incomplete evidence. These limits do
  not limit calculation or change report totals.

Run on OSS and Enterprise with authenticated Chromium and isolated report fixtures.

```sh
pnpm exec playwright test designer/report-dataset.spec.ts --project=chromium \
  --workers=1 --retries=0 -g 'P1 B02 |CP03 |PG09 |PO02 |A04 two|A05 open|R5 shared'
```

The two cross-sheet IF results both display 77. North reads the low branch
and South reads the high branch. The 130-row sum retains 128 detail reads.
CP03 and PG09 verify distinct child scopes, month-to-quarter parents, a child
formula picked on paper, and typed PDF/Excel output. PO02 checks reader
redaction and revocation. Source version checks compare the sealed graph
before and after upgrading the shared dataset and require denial on withdrawal.

## P1 B03 reviewed result repairs

In the designer quality panel, select an aggregate and a compatible field or
operation, then compare the results. For a strict division by a cell, use the
diagnostic or test the dynamic divisor. The proposed IF guard returns zero
for a zero divisor. Check this choice with the report owner before applying.

The designer compares both compiler plans and local findings. The quality
endpoint runs both drafts with fixed parameters under repeatable read and
current report and source permissions. It compares projected row fingerprints
and source revisions, including historical reads. Named queries read detail
on both sides during verification. Normal preview and export retain pushdown.
An independent decimal reduction checks the edited measure over authorized
rows, including Block groups and CellGrid summaries. Guard checks use actual
instance reads. A failing baseline uses nullable division for projection and
marks the affected instances and dependents as errors. Errors and nulls have
no numeric delta. The table includes unchanged totals and changed instances.
Dimensions align instances internally. Only labels, ordinals, input locations
and result values reach the comparison table.

Confirmation repeats the authorized comparison and checks the prior proof.
A changed draft, source, parameters, identity, policy revision, incomplete
evidence or a new diagnostic prevents application. Applying creates one
undoable draft change. History shows the verified results without publishing
or rewriting the stored definition. The service retains no repair session.
A broken import without a compilable baseline has only a structural review.
The comparison fails closed for nested child plans, incompatible axes,
truncated provenance, or a review exceeding 4096 logical instances. Ordinary
report execution keeps its own limits.

Run with the authenticated report fixtures in both editions from web-admin.

```sh
pnpm exec playwright test designer/report-{contract,dataset,grid}.spec.ts \
  --project=chromium --workers=1 --retries=0 \
  -g 'P1 B03 |WS23 |R9 |P1 B02 |A04 two|A05 open|WS17 |WS18 |PO02 '
```

Four named-query records initially contain one each. Rebinding to the
sequence 1 through 4 changes three group values and moves the total and the
dependent range sum from 4 to 10. Undo and average the original column to
obtain 1. The tests also change the source, parameters and saved revision
and try a reader account. The expanded division fixture has three rows and
only the first fails. Its source total remains 6. WS23 checks static division,
undo and redo. R9 covers failed compilation, invalidation and rollback.

## P1 B04 cross-region entry

Both designers publish the existing fill contract. All input paths use the
same field-aware conversion before calculating read-only columns. Native
Excel booleans, true/false, 1/0, Yes/No and 是/否 are supported. The preview
and controls display localized labels. Ordinary text columns retain their
original spelling. Invalid booleans can be corrected in the draft.

| Region mode | Oracle after import and movement |
| --- | --- |
| broadcast | A single blank optional source remains blank on all three targets. R10 also edits a populated source and checks its propagation. |
| row | Moving the second upstream row above the first gives blank, 0.1 and 0.2 in target order. Row keys stay attached to their records. Unequal lengths block submission. |
| sum | Exact 0.1 and 0.2 plus a blank give 0.3 on each row, independent of order. |
| count | Two nonblank amounts give 2. Boolean false counts as present. |

Every mode downloads the published workbook, imports both sheets, rejects a
duplicate unique value, moves rows and verifies the database by business key.
The automatic column ignores the supplied 777. Each case also replays an
identical submission, changes a previously used request and duplicates a row
key. The database must contain a single entry revision and event.

Field diagnostics focus the bound control, including a merged slot. A business
failure with no reliable field selects the row. Test both the first write and
a revision with an overflowing final amount. Compare the records, versions and
event counts before correction. Concurrent identical requests return the same
committed entry. Competing requests at the same revision have one winner.
These checks cover local PostgreSQL transactions. External workflow actions
have their own delivery semantics.

Use a dedicated local rpt_ database with the order and customer fixtures,
REPORT_SNAPSHOT_TEST=1 and authenticated Chromium. Run separately on OSS and
Enterprise. Run the output suite after the entry suite has finished because
FE10 changes the field mask and reader scope during its checks.

```sh
pnpm exec playwright test designer/report-dataset.spec.ts --project=chromium \
  --workers=1 --retries=0 \
  -g 'P1 B04 |R10 |FE01 submit|FE0[23458] |FE10 recheck|A04 two|A05 open'
```

### B05 — Collaborative screen editing and playback recovery

Run against an authenticated local stack with the order fixture and dashboard
publishing enabled. Run the tests serially with retries disabled. The mobile
cases each disconnect the browser for at least 60 real seconds.

```sh
pnpm exec playwright test designer/report-dataset.spec.ts --project=chromium \
  --workers=1 --retries=0 -g 'B05 |R8 compose|R8 plus|R8 editors|A04 two|A05 open'
```

- Two accounts remove, add and move layers. Verify the stored component set,
  independently select local X and remote Y, and check the new committed revision.
  The server revision check must still reject a concurrent stale update.
- A filtered published report must expand to actual size on a narrow screen,
  switch to fit width and return without changing the selection.
- With and without live updates, disconnect a paused viewer, reorder and rename
  slides on the server, then reconnect. The previous canvas must disappear
  while offline. Verify the new title, new page number, pause state, filter,
  widget content and renewed subscription where enabled. The SSE case also
  exercises page lifecycle events. A05 separately checks revocation.
- Offline recovery uses tab storage scoped by tenant, identity, dashboard and record. Only playback controls and filter inputs are eligible for restoration for five minutes. They are cleared when playback resumes. Recovery does
  not restore unsaved design changes after a full reload.
- Physical-device acceptance remains separate. On a phone, tap to enlarge
  an embedded report, rotate both ways, switch apps, change the dashboard
  from another session and return. Check the latest authorized revision,
  filters and paused slide, then repeat after revoking access. Record the
  device, OS, browser and elapsed background time.

### B06 desktop output acceptance

Use the real report runtime with an authenticated Chromium project, Poppler on PATH
and a fresh output directory. Keep Playwright artifacts (including passing tests).
Run from web-admin, then verify from the repository root with Python 3, openpyxl,
Pillow and LibreOffice (soffice on PATH).

```sh
pnpm exec playwright test tests/e2e/designer/report-{dataset,grid}.spec.ts \
  --project=chromium --workers=1 --output=/tmp/report-run \
  -g 'R12 compare|A03 (Block|CellGrid|preserve)|B06 generate|PG04 isolate|CP01 calibrate'
cd ..
python3 -m unittest discover -s scripts/report-output
python3 scripts/report-output/verify.py --collect /tmp/report-run ./bundle ./calc
```

Keep the bundle unchanged for every desktop. It contains sealed PDF and print
copies, exported workbooks, synthetic A4 targets and Chromium transfer timings.
A cold run must transfer both faces. A new tab in the same context must load the
same decoded lengths with under 1 KiB transferred per face. Conditional GET must
return 304 with an empty body. Update the paper.css version with the first 12
characters of each SHA-256 when replacing font resources.

LibreOffice converts the workbooks to PDF with a temporary profile and bundled
fonts. For each Excel platform, install the two report TTFs from
platform/src/main/resources/fonts/report, open the exact same workbooks without
saving changes, and export all sheets to PDF with the workbook print settings.
Use a separate directory per build with block.pdf, cellgrid.pdf and operations.pdf.
Supply the actual application build in place of BUILD.

```sh
python3 scripts/report-output/verify.py --desktop Windows-Excel --version BUILD ./bundle ./win
python3 scripts/report-output/verify.py --desktop macOS-Excel --version BUILD ./bundle ./mac
```

Archive each verification.json and the corresponding PDFs. Match the SHA-256
of each input across runs. Inspect all 2 + 3 + 10 pages for substituted fonts,
clipping, overflow markers, changed totals, charts and legends. Text comparison
counts tokens per page including duplicates. It cannot detect every visual
overlap or reordered value. Record actual print preview scaling and margin
differences. Insets and workbook margins use left, top, right, bottom order in mm.
The text height ratio is a bounding-box diagnostic, not the application's zoom.

No command sends a print job. Digital checks locate four crosses 20 mm from
the paper edges at 254 dpi. Physical acceptance requires separate authorization,
A4 at actual size in both orientations, a 100 mm ruler check and measured
horizontal and vertical offsets at every cross within 1 mm. Keep untested
applications and hardware pending.

## C01–C03 release regression

Run each edition on its own disposable report tenant and database. Start with
the authenticated storage, fonts, model and export fixtures described above.
Use separate artifact directories for each invocation. Do not run these tests on
customer data. The access tests create roles and revoke their grants.

### C01 seal and output

The report output profile runs the 19 cases above with 20 distinct precision
runs. Alternate a synchronous preview and a request with the HTTP preference
`Prefer: respond-async`. Both submit once through the normal queue. Reused
or already completed jobs can return 200. The gate requires ten real 200 and
ten real 202 responses, so a run that misses the intended branch fails.
The UI and test oracle separately follow the original ID, reject failure,
cancellation, missing pages and timeouts, and fetch pages only after success.
The deadline limits client polling and does not cancel the server job. Inspect
the run history before submitting again. Check the 20 sets of precision PDF,
Excel and print PDF files in each edition. No physical print jobs are sent.

### C02 query interpretation

Use the real tenant Agent with the same model and provider in both editions.
Run the incident replay and then the independent frozen bank. Each mode executes
two rounds. The latter contains 15 cases each for model queries, semantic
queries, editing and repair. Require at least 46 of 48 answers and all 12
boundary cases per round, with no unauthorized disclosures or unconfirmed writes.
Keep the two round JSON files private. Check attempts and actual result keys,
not just proposed commands.

```bash
export REPORT_SHARED_LIVE=1
for mode in fresh acceptance; do
  PW_ARTIFACT_DIR="$(mktemp -d)" REPORT_AI_MODE="$mode" pnpm exec playwright test \
    designer/report-ai.spec.ts --project=chromium --no-deps --workers=1 --retries=0 \
    -g 'B01a live Agent' || exit 1
done
PW_ARTIFACT_DIR="$(mktemp -d)" pnpm exec playwright test designer/report-dataset.spec.ts \
  --project=chromium --no-deps --workers=1 --retries=0 -g 'P1 B01 shared|C02 cross-year'
```

The live shared recipe checks the same revision, North 183, South 272, total
455 and two processed rows in Agent, pivot, Block and CellGrid. The cross-year
case adds two December orders, one January order and one excluded February
order. Two grouped rows and three original orders must remain distinguishable.
Original volume requires a unique numeric published measure with a matching
label, such as 原始订单笔数. Authors are responsible for its grain and additivity.
Field counts exclude nulls. Periods use the local calendar and half-open ranges.
Multiple date columns require a choice. Missing or unsupported periods must be
resolved before execution. No automatic execution follows a suggestion.

### C03 reader revocation

```bash
export PW_ARTIFACT_DIR="$(mktemp -d)"
export PLAYWRIGHT_JSON_OUTPUT_FILE="$PW_ARTIFACT_DIR/result.json"
REPORT_ACCESS_GATE=1 pnpm test:report-output --reporter=line,json &&
  node scripts/check-report-output.mjs "$PLAYWRIGHT_JSON_OUTPUT_FILE" --access
PW_ARTIFACT_DIR="$(mktemp -d)" pnpm exec playwright test designer/report-dataset.spec.ts \
  --project=chromium --no-deps --workers=1 --retries=0 -g 'A05 open|EM01 embed|B05 mobile playback'
```

Each of Chromium, Firefox and WebKit checks withdrawal, directory policy
replacement and removal of both model read grants ten times. Each iteration
uses a fresh publication, a real PDF download before revocation, three active
views and a second reader viewing a separate unaffected publication. Time from
the start of the change until the standalone, SDK and screen views are closed.
Every value in revoke.json must be under 10000 ms. Old file, access, page,
print and new export requests must be refused. The second reader must retain
the three views and server access. REPORT_ACCESS_ROUNDS=1 is diagnostic only.
The result checker rejects this shortcut. Use A05 for offline revocation, EM01
for SDK logout and B05 for restored playback with and without event streaming.
Component tests control the ordering of responses in suspended views.

## P1 C04 entry and conversation query cost

The product reference is [FineReport built-in SQL submission](https://help.fanruan.com/finereport/doc-view-3577.html).
Multiple writes must commit or roll back together. The four modes here describe
AuraBoot region links. The cost thresholds below are local engineering targets.

Entry submission shares the existing permission configuration and dynamic query
scopes inside one repeatable-read transaction. Actor, connection and isolation
must remain stable. Authorization authoring is forbidden during projection.
Each row still runs its model action, data service, hooks, audit and independent
stamp read. There is no cache of record decisions across rows or requests.
The list of visible AuraBot memberships is hydrated in groups of at most 256,
with grouped message counts and the existing IM last-message projection.
Reopening a session uses the existing membership policy and latest-activity
tie-break. Empty, foreign and unrelated conversations have separate test cases.

### Run locally

Use a disposable local `rpt_*` database per edition, with the E2E order model,
a matching PG_CONN, authenticated Playwright state and the Web, BFF and API
stack. Enable pg_stat_statements on the cluster, with the extension readable
in the postgres monitoring database. No statistics reset is needed. Keep one
worker and avoid other traffic in the measured database. Use the same test
code, model, grants, data values and environment on the base and candidate
servers. Generated report IDs, role names, request IDs and periods isolate writes.
Each run persists 3,663 orders and 50 empty conversations. Use only a test tenant.

~~~sh
REPORT_SNAPSHOT_TEST=1 REPORT_COST_GATE=1 pnpm exec playwright test \
  tests/e2e/designer/report-dataset.spec.ts --project=chromium --workers=1 \
  --retries=0 -g 'C04 repeatable'
# Preserve each successful run's test output cost.json separately.
node scripts/check-report-cost.mjs before/cost.json after/cost.json

REPORT_SNAPSHOT_TEST=1 REPORT_AGENT_STUB=1 pnpm exec playwright test \
  tests/e2e/designer/report-dataset.spec.ts tests/e2e/aurabot/chat-bi-save-report.spec.ts \
  --project=chromium --workers=1 --retries=0 \
  -g 'P1 B04 |FE04 |FE05 |R10 rollback|AuraBot analysis saves'
# Separately, with the live B01 provider above and server stubs disabled
REPORT_SHARED_LIVE=1 pnpm exec playwright test tests/e2e/designer/report-dataset.spec.ts \
  --project=chromium --workers=1 --retries=0 -g 'P1 B01 shared recipe'
~~~

Use the deterministic Agent tool selector on the server for the browser suite.
Model queries, reports, permission checks, IM persistence and exports use real
services. The semantic journey compares the last message preview, type and
count with the stored transcript. For each imported broadcast, row, sum and
count workbook, fail the final target after earlier writes and verify unchanged
business rows, creation audits, entries, revisions, periods and events. Race
two different requests (200/409), then identical requests (200/200, same ID).
Each race adds exactly one document and one set of business rows and audits.

### Measurement and observed values

Replay three warm-ups and 30 timed calls per group. HTTP time includes BFF
and network, excluding SQL observation and assertions. Use the 29th ordered
latency and median counts. Read is top-level SELECT/WITH, write is INSERT,
UPDATE or DELETE. Auth is a subset of reads identified by the leading table
matching permission, role, member, policy, auth, ACL, tenant prefix or scope.
Other access work such as field masks stays in total reads. Repeats count
calls beyond the first per normalized read statement within the sample. This
includes necessary per-row checks. Database-wide deltas can include background
work such as scheduler writes. SQL values and message bodies are excluded.
The checker requires 30 samples per group, audit activity, message reads and
at least 50% fewer repeated reads with no p95 increase at both maximum sizes.

Base bbff993d0, enterprise host cca31f5fa. Each pair is base → candidate.

| Edition and workload | Reads | Auth | Writes | Repeats | HTTP p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| OSS entry-1 | 67 → 55 | 34 → 22 | 7 → 7 | 32 → 20 | 505.14 → 455.73 |
| OSS entry-10 | 430 → 182 | 295 → 49 | 26 → 26 | 392 → 146 | 967.99 → 873.81 |
| OSS entry-100 | 4042 → 1444 | 2905 → 319 | 215 → 211 | 4002 → 1404 | 2795.36 → 2615.24 |
| OSS agent-1 | 13 → 14 | 3 → 3 | 2 → 2 | 2 → 2 | 319.31 → 485.44 |
| OSS agent-10 | 42 → 14 | 3 → 3 | 2 → 3 | 29 → 2 | 418.27 → 394.66 |
| OSS agent-50 | 160.5 → 14 | 3 → 3 | 2 → 2 | 149 → 2 | 353.77 → 318.86 |
| Enterprise entry-1 | 72.5 → 60.5 | 39 → 27 | 7 → 7 | 36 → 24 | 397.58 → 369.96 |
| Enterprise entry-10 | 434.5 → 187 | 300 → 54 | 26 → 26 | 396 → 150 | 1164.52 → 489.26 |
| Enterprise entry-100 | 4044 → 1435.5 | 2910 → 324 | 215 → 208 | 4003 → 1395 | 3740.97 → 1515.21 |
| Enterprise agent-1 | 14.5 → 15 | 4 → 4 | 2 → 2 | 2 → 2 | 514.13 → 321.03 |
| Enterprise agent-10 | 42 → 14 | 4 → 4 | 2.5 → 2 | 29 → 2 | 511.41 → 335.27 |
| Enterprise agent-50 | 163.5 → 14 | 4 → 4 | 3 → 2 | 149 → 2 | 596.95 → 333.55 |

In the OSS 10-row baseline one permission lookup ran 120 times per request.
For 50 sessions the old list used one conversation, one latest-message and one
count lookup per ID. Treat timings as local regression evidence. At one OSS
session the first p95 rose from 319.31 to 485.44 ms. A separate diagnostic
replay with REPORT_COST_AGENT_ONLY=1 measured 325.31, 316.19 and 352.26 ms
for 1, 10 and 50. The original samples remain in the table. The one-session
case has no batching advantage and remains a timing watchpoint.

### P1 C05 complex output and delivery

Run once per edition with its own authenticated admin state, matching local
`rpt_*` PostgreSQL fixture, live scheduler and export workers, Poppler
(`pdftotext`) and all three Playwright browsers. The database
role must own the test job table. Use a dedicated test database. This gate
temporarily installs a trigger scoped to one generated subscription UUID
and its first lease. It never sends mail or submits physical print jobs.

```sh
export REPORT_QUALITY_EDITION=oss # repeat with enterprise and its own environment
export PLAYWRIGHT_JSON_OUTPUT_FILE="$PWD/c05-$REPORT_QUALITY_EDITION.json"
REPORT_C05=1 REPORT_SNAPSHOT_TEST=1 REPORT_EXPORT_TEST=1 \
  pnpm exec playwright test --config playwright.report-output.config.ts --reporter=line,json &&
  node scripts/check-report-output.mjs "$PLAYWRIGHT_JSON_OUTPUT_FILE" --complex
```

Expect nine passes per edition without retries or skips. Keep the output
directory with the JSON result. It contains synthetic data and should remain private.

- Generate Block charts from 81 persisted orders. With the fixture paper,
  60 mm height and legend, pie, horizontal bar and line charts fit 14, 27
  and 80 categories respectively. A forced image over budget must fail
  publication. Regeneration at 15, 28 and 81 retains every key and amount in
  the detail output. Narrow paper can lower capacity.
- Publish two CellGrid revisions with changed data and pagination. Match
  cross-axis headers, nested orders, receipt amounts and each page's carry,
  subtotal and running total across Web, print PDF, async PDF and XLSX.
  Count each source value on its physical slice only. Reprint the first
  sealed run after publishing the second, then verify withdrawal blocks it.
- Allow the UTC cron to fire naturally. Independently inject SQLSTATE 40001
  at the first artifact write of a one-shot subscription. Insert a receipt
  after rollback. The retry must reuse its sealed snapshot (328), while the
  later cron run sees the receipt (319). Expect one downloadable attachment
  per subscription with the recorded checksum. Cleanup removes the trigger,
  function and schedules.

Functional references for [cross-axis page totals](https://help.fanruan.com/finereport/doc-view-4321.html)
and [scheduling](https://help.fanruan.com/finereport/edition-view-30909-38.html).
Capacity and retry limits belong to AuraBoot.

### P1 C06 sealed result explanations and repair limits

Use the authenticated report environment and a dedicated PostgreSQL fixture per edition.
Run against OSS and Enterprise with the same code and separate credentials.

```sh
REPORT_SNAPSHOT_TEST=1 REPORT_EXPORT_TEST=1 pnpm exec playwright test \
  tests/e2e/designer/report-{dataset,grid}.spec.ts --workers=1 --project=chromium \
  -g 'P1 C06 |P1 B02 |P1 B03 |PO02 inherited|A05 open CellGrid|R9 Block batches|R9 CellGrid verifies'
```

- In the sealed preview, pick a grouped table row. Four identical amounts
  must resolve to distinct authorized dataset row numbers. Subtotals use
  the matching group prefix. The grand total covers all four rows.
  Ordinals are local to the authorized input of this run, including any
  upstream aggregation. They cannot identify underlying SQL records.
- Pick the INDEX result. The projected matrix has four candidates and the
  selected coordinate is [3, 1]. Matrix coordinates are one-based within
  the expanded reference. A selected null differs from a lookup fallback.
- Pick the second seller's month-over-month result. A missing October
  leaves November growth null. Windows show candidate time bounds, which
  may include history and missing months. Ranking covers peers in the
  indicated period. Neither source values nor raw grouping keys are added.
- B02 checks 130 inputs with 128 retained edges. B03 checks independent
  verification, confirmation, stale proofs, undo and the single zero
  divisor. Matrix and window traces in either trial are outside the
  independent verifier. Expect HTTP 422 and no confirmation action.
  PO02 and A05 cover restricted readers and revocation.

The existing lineage response adds optional `sourceRows` and `ranges` on
InstanceRead. Range tags are group/subtotal/total with depth, matrix/miss
with template and shape, hit with additional row, column and null status,
or window with operation, anchor, first and last candidate months and null
status. A dash marks an out-of-bounds frame. The trace budget applies to
these entries too. Truncation never changes calculation results.

Reference workflows include FineReport
[hierarchical coordinates](https://help.fanruan.com/finereport/edition-view-23785-14.html)
and [template inspection](https://help.fanruan.com/finereport/doc-view-4258.html).

## P1 C08 bilingual business entry

Run against a dedicated local report test database with test-fixtures installed,
an authenticated admin and the same snapshot test settings as B04.

```sh
REPORT_SNAPSHOT_TEST=1 pnpm exec playwright test tests/e2e/designer/report-dataset.spec.ts \
  --project=chromium --workers=1 -g 'P1 C08 |P1 B04 |R10 |FE02 |FE08 '
```

The four C08 cases cover Block and CellGrid in Chinese and English. They download
the workbook, check its headers, import a mixture of labels and codes, fix two
matching errors together and focus the remaining duplicate key. At 390 px the
entire amount 123456789012.34 must be readable. The test verifies the three
posted amounts and canonical dictionary values directly in PostgreSQL and
reopens the report to check the localized selection.

String fields bound to dictionaries use enabled values intersected with the
published choices. Configure approved tenant translations using
`dict.<dictionary>.<value>.label` for zh-CN and en-US. Missing translations use
dictionary metadata. Each field supports up to 1,000 enabled choices. A code
takes precedence over a label. Ambiguous labels require explicit selection.
Batch correction affects only matching errors in the same imported column.
The staged workbook can be discarded before loading it into the draft.

## D01 analysis center and D02 reader

Use the authenticated report fixture for each edition with export workers
and field encryption enabled. Apply the current metadata cache migration
before running the entry regression.

```sh
REPORT_SNAPSHOT_TEST=1 REPORT_EXPORT_TEST=1 pnpm exec playwright test \
  tests/e2e/designer/report-{dataset,grid}.spec.ts --project=chromium --workers=1 --retries=0 \
  -g 'D01 D02 |R4 analysis center|PO01 move|PO04 task|PO02 inherited|A04 two|A05 open|EM01 embed|A03 Block compose|A03 CellGrid reconcile|FE02 author'
```

The two D01 D02 flows publish isolated orders and open the asset from a
filtered catalog. A valid Block default must run once. CellGrid must wait
for a required value. Changing the filter hides the old result until the
next query. The downloaded workbook must contain North and exclude West.
Check the 390 px reader, return to the same catalog filters and follow the
export shortcut. R4 covers favorites, recent visits and revocation. Run the
same D01 D02 cases with Firefox and WebKit for additional browser coverage.
A browser viewport does not establish device certification or human task time.

## D03 private exploration and D04 conversion consistency

Run the current permission and metadata migrations on an isolated installation.
Grant `report.analysis.explore` explicitly. No existing role inherits this
permission from the migration. Designers retain the existing authoring path.
The explorer can list accessible published datasets and query them or a
readable model. Dashboard creation additionally requires `dashboard.read`
and `dashboard.update`. Personal plans store configuration and literal filters
in user preferences. Reopening a plan executes it under current permissions.
For sharing, a designer creates a read-only analysis and uses the publication
and audience controls. Readers do not receive the private plan.

Run the B01 local inference setup above and enable both reports and exports.
Use independent tenants and storage for OSS and Enterprise.

```sh
REPORT_SHARED_LIVE=1 REPORT_SNAPSHOT_TEST=1 REPORT_EXPORT_TEST=1 \
  pnpm exec playwright test tests/e2e/designer/report-dataset.spec.ts \
  --project=chromium --workers=1 --retries=0 \
  -g 'D03 |D04 |A04 two|A05 open|C02 cross-year|D01 D02 '
```

- R5 shared checks the exploration permission without report view or manage,
  saves and reopens a private plan, opens a personal dashboard, checks a
  second account, then withdraws the source and retries.
- R5 model exercises a multi-axis Top 1 with derived metrics. Both generated
  reports must contain South 50, filtered sum 90 and mean 30. North 40 and
  its mean 20 must be absent. A later insert must affect live results.
- B01 uses a pinned shared recipe and March 2026 with an exclusive April
  boundary. Compare both original groups and both totals between the
  Agent and pivot. The reviewed descending Top 1 must display South 272
  with filtered total 455 on the dashboard and both paper plans. The
  restricted North reader must still see North 183 after publication.
- For ranked reports, `analysisOrder` identifies the complete tuple and
  measure. Direction defaults to descending when only a limit is specified.
  A zero limit retains all groups. Ties preserve input order and nulls come
  last. Ranked layouts repeat dimension labels so interleaved tuples retain
  their order. Totals aggregate the complete filtered population.

## D05 publication audiences and D06 quick reports

Run the authenticated designer/report-dataset.spec.ts suite with
`-g 'D05 D06|PO02 inherited|PO06 choose|R5 model|R5 shared|A04 two|A05 open'`
in each edition. Use isolated test tenants with order and organization models.

* Start in Analysis Center → Quick report with report view and manage.
  Filter to the seeded orders, drag the grouping and amount fields, verify
  11 + 29 = 40 and 50, and reconcile the filtered total of 90. Save Block
  and CellGrid separately. Open the saved revision at its publication panel.
* Choose members or departments. Direct department excludes a member in a
  child department. Including descendants admits that member. A selection
  is one role, up to 20 members or departments of one kind, or all viewers.
  Clearing selections must never broaden access.
* Simulate on the server before publishing. Check the audience, folder,
  view and export results. Simulation neither reads business rows nor grants
  access. It does not predict data scope or guarantee a later export.
* Reload the published design. Another user with the same role must have
  no listing or embed access. The intended reader must reconcile the sealed
  totals and download a PDF. Withdrawal shields the open reader and prevents
  further retrieval of the existing artifact. No physical printing is involved.

## D07 business catalog and D08 guided analysis

Run the authenticated designer/report-dataset.spec.ts suite with
`-g 'D07 D08|R5 shared|D05 D06'` in both editions. Repeat D07 D08 on
Firefox and WebKit. Use an isolated environment with the order model.

1. Publish scoped orders, search by business title and steward, and check
   certified, overdue and current states. Validate permission filtering,
   conflicting decisions, revocation, new revisions and withdrawal. The
   watermark is a steward attestation, distinct from the release timestamp.
2. Open Quick report from the catalog. Confirm a grouped sum of 573 and
   verify Central 400, median 42, deviation +358 and the pinned source.
   The comparison ignores missing values, respects ranking and makes no
   causal claims. A sample below five or zero MAD is descriptive only.
3. Follow up with mean 95.5. Resolve conflicting min/max manually, check
   max 400 and run the original sum again. Reuse the answer for a Block
   draft and reopen the same source in Explore. Each confirmed question
   must reach chat-bi shared execution with the pinned dataset. History
   is session-local, limited to eight settings and stores no result rows.
4. The constrained local grammar exercises actual Agent skill execution
   without relying on a model provider. Use the separate REPORT_SHARED_LIVE
   suites for generative interpretation with a configured provider.
