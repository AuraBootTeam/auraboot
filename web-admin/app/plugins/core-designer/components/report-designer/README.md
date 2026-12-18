---
type: system-reference
status: active
---

# Report design templates

The report designer exchanges **definitions**, separately from PDF/Excel/JSON result downloads. The template actions appear below the editing toolbar. They require report management access and are disabled while the host is saving or loading. Read-only report views do not expose them.

- Export downloads `report.report-template.json`, including unsaved design edits.
- The envelope is `{ "format": "auraboot.report-template", "version": 1, "dsl": ReportDsl }`.
- Import requires the explicit report schema/version, valid supported block shapes, unique block IDs and resolvable data-source references. Both directions enforce a 2 MiB limit.
- Definitions contain source references and authored static content. They do not contain queried result rows, grants, tenant identity or persisted report identity. Access is checked again by the existing backend when sources are queried or the report is saved.
- Import replaces the current document as one undoable history action; it does not reset the saved baseline, change the target report PID or call the persistence API. Existing save and autosave behavior remains active. Import into a new report to create a separate saved definition; import into an existing report to edit that report.
- Named-query sources may declare fixed scalar `params`, for example `{"projectPid":"…"}`. Template exchange and preview preserve these parameters; the export service uses the same saved source scope. Transport controls such as `datasourceId`, `format` and `maxItems` cannot be overridden. Record authorization is still enforced by the named-query service. These fixed scope parameters are distinct from interactive model-filter report parameters.
- Invalid, unsupported or oversized input leaves the document intact and displays an inline error.
- Portable definitions must not be confused with `/api/reports/export/json`, which exports report **results**.

The shared `ReportDocumentProvider` uses the Unified Designer history kernel. No additional canvas or history store is introduced.

The customer fixture is `web-admin/tests/e2e/showcase/fixtures/customer-analysis.report-template.json`. It references `tpm_customer.tpm_cu_name` and `tpm_cu_contact`; import the project-management plugin before previewing its data. The browser journey enters through Metadata Management → Reports → New report and verifies the downloaded template and saved-definition readback.

## Personal pivot comparisons

Open Personal pivot under the live charts. Drag a measure into Compare
measures to retain the current axes and filters. You can add up to seven
comparisons. The primary measure drop zone switches the source and resets
the layout. Comparison charts must use the same authorized dataset and
include every primary dimension. Field IDs determine alignment, so extra
levels and different dimension orders work.

Select a distinct dimension or divide the primary aggregation by another
aggregation. The pivot computes each row, column and grand total separately.
Distinct counts ignore nulls and keep empty strings. Missing values and zero
divisors display a dash. Private views store the calculation choices and
filter keys. Reopening validates the chart references and uses current data.

## Heatmap rows and columns

Choose Heat map and add two drill dimensions. The first dimension supplies
rows and the second supplies columns. A third dimension is aggregated until
you drill into a row. A single remaining dimension uses grouped tiles.
Averages use the sum and count of contributing observations.

The two axes page independently in groups of six. The scale uses the maximum
absolute value across filtered cells. Gray gaps have no record. A dashed
outline identifies a null measure. Zeros retain their numeric label.
Click or brush to filter peer charts by exact row and column pairs. Peers
with one dimension and dashboard region controls receive row keys.
Export SVG includes only the current viewport.

## Geographic chart coordinates

Region boundaries, point maps, ordered tracks and flow arrows use longitude
and latitude in degrees. The renderer finds a gap between sampled longitudes
and unwraps successive vertices along the shorter arc. A 180-degree tie
preserves the input direction. Polygon holes follow the exterior ring.
The SVG export uses the same projected coordinates as linked marks.

Provide intermediate vertices for paths intended to travel more than 180
degrees. This planar view does not model polar caps or geodesic distances.
Choose a boundary level and match property before importing a GeoJSON
FeatureCollection. Use properties.name, properties.adcode, properties.code or
the feature ID. Keep leading zeros in text. Each successful import replaces
only the selected level. All levels together allow 250 polygons and 30,000
vertices. Repeated keys can describe multiple polygons with the same label.

The saved definition uses regions[].level for the dimension field,
regions[].key for the filter value and regions[].label for the display name.
Drilling selects the next field and shows child shapes for the filtered rows.
Unmatched groups remain in Show values and in the parent total. The report
uses the imported boundary snapshot and does not download a map at runtime.

## CellGrid floating chart layers

When a sheet contains multiple floating charts, use **Select floating chart** to select a covered title by anchor address. The list runs from front to back. Equal layer numbers follow grid paint order, with later rows and then later columns on top. Ctrl-click or ⌘-click other chart titles to extend the selection.

**Bring forward** and **Send backward** move each selected block past one adjacent unselected chart. **Bring to front** and **Send to back** move the selection as a group. Both preserve relative order within each group. The editor reuses existing layer numbers when possible, resolving ties within the DSL range of 1–99. If the requested order cannot fit, the editor rejects the operation atomically. Undo and redo each apply to the entire move.

The commands affect the active sheet only. They leave cell contents, anchors, sizes and source references unchanged. GC05 exercises group positioning and GC06 checks the visible title at an overlap before and after saving and reopening.

## CellGrid paper preview recalculation

Open **Pagination and printing → Paper preview**. Expand **Charts drawn** to inspect each visible chart by sheet, cell, row group and column group. A redraw means the server called the painter. A reuse means it skipped rasterization and reused the image and hit rectangles. Removed counts include only anchors absent from the new plan. Per-instance details only describe the current authorized result.

The designer sends the last successful preview's `chartPreview.run` as `trial.previous` on the next preview of that report. The server evaluates authorized data and layout again. A continuation can reuse formula results through the formula engine's read-set checks. A separate cache indexes chart images by tenant, user, member, report, run and anchor coordinates. Reuse requires a SHA-256 match over chart configuration, resolved title, category labels and ordered series. Source addresses are always resolved again. There is no cache lookup for sealed runs or exports.

The local chart cache has a five-minute lifetime and 32 MiB weight limit. On eviction or a different worker, preview draws again. GC03 changes a linked sheet's East target, checks that only East redraws, repeats unchanged, adds a North sales group without a matching target, then removes it. ChartPreviewTest also compares cold and incremental output for empty groups, visual edits and disappearing values.

## Dual-axis thresholds and stacked labels

CellGrid stores the left limit in `threshold` and the right limit in `rightThreshold`. Both use decimal strings. A blank input hides that guide. Use percentage points for a percent-stacked axis. The plot expands the corresponding scale to include its limit. Red L and violet R badges stay at opposite ends even when the guides coincide.

Bar stacks have separate lanes per axis and separate totals for positive and negative values. An all-zero stack stays at zero. Missing points do not generate hit regions. In the designer and paper renderer, numeric captions try several positions and may be omitted to avoid collisions. The paper preview retains all point targets and identifies the clicked category, series and raw value. GC07 exercises 24 targets including negative and zero values.

GC01 verifies native Excel round-trip for a bar/line pair, label visibility and both guides. A guide is a constant line series with an axis-prefixed title and numeric literals. Import checks the axis, category range and values. Excel controls its own label layout.

## Multi-page Excel chart sources

Continuous source vectors bind directly to their exported cells. A vector split across pages, reordered, repeated or missing some values gets a contiguous helper column on the chart sheet. The column is hidden and outside the print area. Native charts explicitly include hidden data. A unique physical source produces an absolute formula with a cached result. An ambiguous or absent address uses only the value in the authorized figure, without an editable link. A missing measurement stays blank and a real zero stays numeric. An entirely empty category vector still uses the original image placeholder.

Import includes empty rows and columns inside the print area when enforcing the existing grid budget. It preserves helper formulas as ordinary cell references. They can be inspected in the designer outside the print rectangle. A subsequent export resolves direct aliases back to their visible sources. This does not flatten arbitrary formulas or remove the workbook size limits.

GC08 checks the two-page case in Chromium. It compares the preview with chart pixels extracted from both the downloaded PDF and the print iframe document. The workbook binds all four categories, Sales and Units across both pages. Editing the first page updates the second-page chart after two round trips. Run with `REPORT_CHART_ROUNDTRIP=1` to include a LibreOffice Calc headless resave before the first import. This path requires `soffice` in addition to `pdfimages` and `unzip`. Browser printing checks the generated document only.

## Formula-driven period defaults

In a date range control, choose a period unit and set a reference date. The optional `period.formula` transforms that date before the existing period alignment and offset. Clearing the reference date clears both the expression and offset. A blank formula uses the reference date directly. The panel evaluates the expression at initialization and reset. The compiler checks it and the dataset runtime recomputes the default, including when validating a submitted read-only period.

| Expression | Calendar result |
| --- | --- |
| `ANCHOR` | The saved reference date |
| `ADDDAYS(date, n)` | Move by n calendar days |
| `EDATE(date, n)` | Move by n months, clamping to the last valid day |
| `EOMONTH(date, n)` | Last day of the target month |
| `FYSTART(date)` and `FYEND(date)` | First and last inclusive days of the fiscal year containing the date, using firstMonth |

Expressions accept uppercase names, spaces, signed integer offsets from -9999 to 9999 (omit the plus sign), up to eight nested calls and 256 characters. Every intermediate date must be in years 0001 through 9999. Expressions have no access to the wall clock, other inputs or datasets.

PP06 sets firstMonth to 3 and evaluates `FYEND(EDATE(ANCHOR, -1))` for 2024-03-31. The intermediate date is 2024-02-29. The fiscal year control shows 2023-03-01 through 2024-02-29 after saving and reopening. PP01 covers the direct anchor path for a November fiscal year.

## Dependent inputs

A user input can set `defaultFrom` to another single input of the same kind (text, number, date, or an unrestricted date range). For a configured period, choose a date input as its reference. The source date replaces ANCHOR before the formula is evaluated. An empty source falls back to the saved local default. Editing a dependent input overrides the default until reset or conditional locking. A submitted value takes precedence on the server unless the input is locked.

Use `visibleWhen`, `requiredWhen` and `readOnlyWhen` with a test or a group of tests. Presence checks use `present` and `empty`. Equality uses exact scalar text (`eq` and `ne`). Number inputs also support `gt`, `ge`, `lt` and `le` with decimal comparisons. Multi-select inputs support `contains` for exact membership. Visibility only affects presentation. Hiding a control preserves the value and all validation. Use the same predicate for visibility and conditional requiredness when the input is only applicable in one state. Static requiredness remains unconditional.

The compiler rejects cycles, references to route inputs, incompatible defaults and conditional rules on fixed read-only targets. Query restoration visits dependencies first. The dataset runtime recomputes omitted defaults and rejects missing required inputs and values that disagree with a locked default. Changing a lock to active discards any manual override. PP07 exercises this with a business date, a fiscal year and a required adjustment reason.

An input condition group combines one to eight terms with `match: "all"` or `match: "any"`. A term may be a group of up to eight tests. The compiler checks sources, types and cycles in all branches, including branches skipped at runtime. PP08 combines a payment amount above 1000.01 with either an East region or an urgent flag, reopens the saved report, tests each branch and verifies the calculation endpoint rejects an omitted approval note.

## Named query option paging

The options API can page PostgreSQL text choices at the named query source. The server builds this request after binding the published definition. It applies authorization, the output whitelist and source scopes before evaluating the window. Search terms, equality filters, parent keys and cursors are bound values. The database checks matching choices for conflicting labels or parents before seeking past the last (label, value) pair. At most 21 rows cross the mapper boundary on this path, including the lookahead for a 20-row page.

The SQL window applies to unmasked text keys, labels and optional parents with supported text filters (`eq`, `ne`, `in`). A materialized batch, a shared dataset, a physical model, a protected named projection, incompatible data or insufficient page capacity uses the ordinary authorized projection. UTF-8 byte ordering is used for BMP text. Supplementary characters and case-folding outside the supported search alphabet require Java comparison. Conflict detection still examines the matching candidate set in PostgreSQL. A cursor is a position in the current authorized set, so later requests can reflect edits.

PP09 publishes a report with a 30-row storage budget over 92 reader-visible rows representing 23 shops. It verifies independent reader scope, equal-label ordering, insertion before the cursor, case-insensitive search, a conflicting key before the cursor and access after withdrawal.

## Organization and department choices

The organization service reads both department and employee records in batches of 500 through the current reader's dynamic model service. It takes the page count from the first response and deduplicates by PID. It links visible children after reading all department pages. Records with missing parents stay outside the tree. Employee counts are direct counts and exclude repeated identities. Concurrent changes can still shift offset pages.

The panel refreshes the authorized tree on search, displays 20 choices per page and resolves selected names only from that response. Paging through those matches does not request another tree. Department controls exclude roots. The browser still receives the entire authorized tree. Member controls use a separate paged API.

PP04 and PP10 share a browser scenario. A reader selects a department on page two, returns to page one, changes the search, checks the retained name and seals the report with the intended organization, department and member. Java and TypeScript tests separately exercise the 500-record boundary.

## Keyboard workbench and diagnostic locations

Use Alt+F10 to return to the report workbench. Left and Right wrap between available commands. Home and End jump to the first and last command. F6 and Shift+F6 move between the workbench, selected cell or block, inspector, publication and runtime as available. The structure search covers all components in pages of 100. Use Up and Down to choose an item, Enter to locate it and Escape to close the list before leaving focus mode.

The designer resolves compiler sources against the candidate document. It offers a jump when the current document contains the same source at the same location. Parent repairs show cell addresses. The compiler response retains the digest and diagnostic identifiers for API verification.

WS03 uses keyboard navigation from the library through source setup, editing, compilation, save and publication in both modes. WS04 pastes 110 values and checks narrow-screen paging and focus on J11. The Chromium tests use native character events for select type-ahead. Screen-reader announcements and other browser engines still need independent checks.

## Document history and draft recovery

Block and CellGrid share a document history of up to 80 transitions. The history selector moves through multiple changes at once, including imports across layout modes. Each undo keeps its label for redo. A fresh edit replaces the redo branch. Native input undo still belongs to the active input. The history tracks committed document edits, excluding unfinished formula text, transient selection and runtime input values.

Session storage is scoped to the tenant, author and report in the current tab. A pending backup flushes on page hide and editor unmount. A successful save cancels delayed writes. The current draft takes priority over history. The backup keeps nearby undo and redo entries within a 1 MiB serialized history budget estimated at two bytes per character, pruning older entries on quota pressure. The editor reports when only part of the history fits or the current document cannot be backed up.

WS05 checks formula results and source text, panel and chart history, reload, redo and branching. WS06 switches between an imported grid and an existing Block report across library navigation. WS07 uses two tabs to verify a stale write is rejected, local history remains exportable and discarding the copy returns to the newer server revision. Browser backups are not a server revision store or a cross-device sync mechanism.

## Compiler inspection

The designer lazily builds reverse edges from the topologically ordered inspection nodes. Input indices reference earlier nodes. Source indices refer to document order, including workbook cells across sheets. The inspector shows direct dependencies, stage widths and server binding and scheduling times separately from trial round trips. It does not expose executable steps or estimate execution latency from stage widths. Above 4,096 steps or 32,768 edges the server omits the graph and keeps the summary. WS08 covers a secondary sheet condition and WS09 follows formula edges in both directions.

## Rule repair and print boundaries

The workbench opens the affected rule and focuses the enabled control matching the compiler diagnostic. Clearing an event source removes the optional reference. This lets the compiler report the specific missing binding. Cell navigation commits the selection before focusing the destination so the next F6 command can transfer focus to the properties editor.

For a CellGrid signature line, set `layout.rows[i].keepWithNext` to true on the signatory row. The print layout ties that row to the next visible template row after expansion and conditional hiding. Contiguous replicas of one source row only bind at the last replica. The repeated header and the final physical row have no outgoing constraint. Consecutive constraints form an indivisible group. The row editors make this option mutually exclusive with a forced row break. A conditional or externally supplied break inside the group fails with `BREAK_CONFLICT`. A group too tall for the available page body or data row limit fails with `KEEP_TOO_LARGE`.

Local calibration profiles are scoped to the authenticated tenant and operator, paper type, orientation and dimensions. A paper change resets both applied offsets in the same undoable edit and clears the print queue. Positions remain in tenths of a millimetre. Reapply a named profile for the new stock after checking field bounds. Equal-sized standard and custom paper use separate profile lists. Profiles are stored only in the current browser.

| Scenario | Product assertions |
| --- | --- |
| WS10 | Repair a missing event source and blank action title with desktop and 390 px focus checks. Compare full calculation with the sealed output triggered by the published action. |
| PG02 | A four-page contract repeats its heading and keeps both signature rows on page two. Check 3, 4, 4 and 4 body rows with first, even, odd and last headers in preview, PDF and XLSX. |
| PG03 | Seven synthetic payroll records use two lanes in both flow directions. Verify two pages, net pay, unique employee coverage and signature rows. |
| PG04 | Switch between A4, A5, portrait, landscape and custom stock. Restore offsets explicitly and verify the combined PDF contains only the final A4 job. |
| PG05 | Use six synthetic debit and credit entries to reconcile three physical pages. Compare signed values and carry totals against integer cents in preview, embedded-font PDF and each Excel print area. |

The balance example uses text directions Debit and Credit, positive source amounts and the formula `=B2-2*SUMIFS(B2,D2,"Credit")`. The result is positive for debits and negative for credits. The final cumulative total must be zero.

These scenarios verify digital files. Physical printer feed tolerances still require measurement on the target hardware.

### Weighted bridge allocations

For an additive leaf join, choose a numeric field on its immediate parent as
`weightField` or enable `splitEqually`. Each distinct owner contributes one
weight per bridge key. Repeated identical weights are counted once. Conflicting,
missing or negative weights and zero totals fail validation. The runtime assigns
each transaction's remaining minor units by largest remainder, breaking ties in
business key order. DS07 compares the result with PostgreSQL and checks both
Block and CellGrid snapshots and rejection of an invalid publication.

### Calendar frames

CellGrid window cells can specify `{"op":"movingAverage","months":12}` or
`{"op":"yearToDate","startMonth":12}` in their operation. A rolling frame spans
1–36 calendar months including the evaluation month. Aggregate transactions
per month before averaging. A missing month contributes neither a value nor a
count. An explicit zero contributes both. An empty frame returns null.

Set the first month of the year to 1 for a calendar year or 2–12 for a fiscal
year. The cumulative frame resets at that month. The existing running sum
still starts at the selected period. A prior-period scan uses the same scope
and snapshot as the current query. Only keys visible in the current range
participate. Partial months inside the selection respect its date filter.

With a December start, 75 in December 2025 and 50, 100, 125 and 150 in
January, September, October and November 2026 produce a November rolling
12-month average of 100, fiscal total of 500 and calendar total of 425.
C04 verifies these results in the designer and against PostgreSQL, then extends
the selection through December to check the fiscal reset.

### Semantic exploration in the dataset designer

Use **Explore metric** on a semantic source to inspect its published definition
and choose a published category or calendar grouping. Select a member, then group by a remaining
dimension. A breadcrumb re-runs the parent grouping. This view is explicitly
before joins and preparation. It does not display physical records.

`POST /api/report-datasets/semantic/drill` is an author operation. It requires
report management and governed semantic access. Each request pins the model
and metric versions, validates dimensions and executes independent total and
group queries in one repeatable-read transaction. The semantic service applies
metric and field permissions and records query audits. A new interaction gets
a new snapshot. The response is not cacheable. Ratios and distinct counts
are recalculated at each level, never summed across children.

The explorer supports simple and ratio metrics, fixed categorical equality
filters and up to 16 bound dimensions. Unsupported filters disable the
explorer. A result reaching the 1,000-group cap fails instead of showing a
partial set. Source references are limited to simple identifiers and count
wildcards. Arbitrary expressions are marked as calculated fields.


### Calendar drill and field lineage

A time dimension exposes only its declared year, quarter, month, week and day
levels. For example, selecting January 2026 on `posted__month` binds
`2026-01-01`. The server verifies the bucket start, intersects all selected
periods on that dimension, and binds inclusive lower and exclusive upper
limits to the governed query. A Monday-based week can begin in December.
It still includes only January records when January is the selected parent.
Reopening a parent recomputes both the total and its groups.

Choose **Trace field lineage** in the preview of any executed preparation
stage. The trace reads the recipe up to that stage. It shows value inputs
separately from influences on membership, grouping and order. Branches
share upstream nodes. The trace includes conditional formula dependencies,
column mappings, pivot categories, generated unpivot axes, summary bases,
join keys and allocation weights. Pass numbers are shown only when returned
by execution. This is field-level dependency information, not a per-record
audit. References stop at the declared model, named query, metric or pinned
dataset boundary.

### Live metric queries from a sealed preview

Open **Explore live metrics** in the preview. The catalog at
`GET /api/report-runs/{id}/metrics` lists visible semantic measures and eligible derived measures in the
layout. Send a measure ID, an optional dimension and a map of selected
members to `POST /api/report-runs/{id}/metrics/drill`. For example:

```json
{"measure":"perSeller","dimension":"seller","filters":{"region":"R1"}}
```

The server resolves the run, actor, draft revision or publication on every
call. It binds the original parameters and typed dataset predicates using
the same conversion as the dataset read. Member selections are additional
restrictions. The response omits source names, field expressions and
unexposed dimensions. Only layout dimensions in the dataset grain qualify.
Equality-bound dimensions cannot be selected again. Each action reads
current data under current permissions. It never updates the sealed pages.

For a derived measure, the server resolves up to 16 distinct semantic inputs
and evaluates the formula independently for the total and each member.
Cross-dataset exploration requires explicit CellGrid relation keys. Grouped
queries match members by key and reject different member sets with
`DRILL_ALIGNMENT`. Hidden operands remain unavailable as standalone queries.
Sealed CellGrid cells reuse the relation index at the full join grain and
independent dataset totals at the grand total. Arbitrary partial-key
cross-source subtotals are outside this guarantee.

Grouped tables request each group prefix from the semantic service.
Cross tabs request both axes and their intersection. Charts request the
category. Identical projections share a result within the dataset read.
Full-grain projections reuse leaf rows. Up to 32 additional projections
per dataset share the existing row budget. A key mismatch or a truncated
result aborts rendering. For sales of 20 and 40 to two sellers in R1 and
120 to the first seller in R2, sales per seller are 30 and 120 by region,
and 90 overall.

CellGrid derives projection keys from each measure cell's inherited row
and column dimensions within its sheet. The reader validates those keys
against the source grain. The grid and Block engines check the complete
group key set before using a projected value.

### Importing rows into an entry form

Import an XLSX file from the published entry table. Put the displayed
column labels in row 1 of the first worksheet in workbook order. Keep rows
contiguous and use values only. Use ISO text for dates. The form shows
remaining capacity across the master and all details, up to 300 total rows.
A single-row table replaces its row. A detail import appends after existing
data, reusing the initial unedited placeholder on a new form.

The parser checks the entire worksheet before applying changes. An import
error identifies the worksheet, cell and reason. For example, with two rows
already filled, importing 299 more rows into the only table stops at A300
and leaves both original rows intact. Correct the file and import again.
Linked and calculated values are recomputed. Business validation still runs
on the server when saving or submitting.

### Template entry and annual review

In **Data entry design**, select a cell and bind an entry field. Publish
the report and choose **Use template layout** after opening the period.
The reader projects each sheet's bound cells with their original addresses,
merged spans, basic styles and nearby fixed captions. Formula expressions
and conditional captions stay out of the template response. Unbound inputs
remain available below the template. Switch records or return to the table
without discarding changes. A validation failure selects the affected
record and focuses the field. This is an editing view with compacted empty
tracks and minimum input widths, not a print preview.

Annual reviews use the deployed BPM route. The progress indicator counts
completed approvals since the latest submission. The entry remains pending
while a subsequent reviewer has an open task. A lost decision response
triggers one retry with the same serialized request ID and command. The
server checks the actor and fingerprint before replay. An unrelated
external workflow completion cannot authorize posting.

Reviewers can expand a sealed snapshot and compare the current posted
amount with the frozen value per department. Departments match by their
full identifier paths. A missing side contributes zero to the difference
and displays a dash. History considers the latest ten eligible seals in
the same tenant, environment, report and year. It requires the same source
stamp, datasets, entry tables, currency and selected amount field.
Withdrawals and changes of audience break continuity. No comparison is
returned to submitters without review access.

If a workflow ends outside the report, the original submitter can recover
the pending entry as a draft in an open period. Recovery checks the live
instance again, preserves the server's rows and targets, and requires a new
approval before posting. An unknown process state blocks recovery.
Annual assignments also require the original active employee and department
path, including all ancestor IDs, to match the current organization.

Annual dispatch, reminders and sealing check the complete roster in one
recursive query after resolving the dispatch inputs. The query pairs each
member with the original employee and compares the active department IDs
from root to leaf. A changed parent blocks the whole operation even if its
name is unchanged. No reminder count or period version advances on failure.
Unaffected submitters retain access to their own entries. A sealed snapshot
continues to show the values and hierarchy recorded at sealing.

### Entry access after permission changes

Each command checks editable and visible fields, column policies, and effective
list, detail and export masks before reading the entry or replaying a request.
The entire form is unavailable if a bound field is protected. This prevents
partial forms from overwriting a protected field with a default or a blank.
On a 401 or 403 response the editor drops the displayed form, local edits,
workflow comment and selected rows. Reopening reloads the last saved revision.

For posted or reopened entries, the server resolves the stored target records
through the current actor's model read service. It reuses decisions only inside
the current request. A reviewer needs access to every contributing record for
a live total or current seal. Seals retain model and public record references
inside their encrypted snapshots. An inaccessible historical seal is omitted
from comparisons, including its totals and deltas. Drafts without targets use
the entry ownership and review rules until the first model write.

FE10 changes the test order model's mask policy. Run it serially with other
order scenarios in an isolated report database using REPORT_SNAPSHOT_TEST=1.

### Entry tasks in the portal

Open **My report tasks** in the report library. **My entries** includes your
saved entries and current annual assignments before their first save.
**Pending reviews** lists pending entries submitted by other people. It is a
review queue. Workflow decisions still require the matching BPM task and
execution permission. Search by report title, then select a title to open
the period and entry. Reopening an old link after republication shows an
expired link message.

GET `/api/report-portal/entries` accepts `kind=mine` or `kind=review`, an
optional title query and an offset. The service reads at most 20 candidates
per page and checks each through the same OPEN command as the editor.
Access changes can leave a sparse or empty page. The next page control
indicates additional candidates. No field values, workflow messages or
employee names are returned. For annual work the due date and reminder count
come from the authorized budget view. Refresh to pick up changes.

### Folder audience selection

Under **Folders and readership**, choose a folder and select **Role**,
**Department** or **User**. Search the live directory and select up to
20 subjects of one type. A member may match any selection at that level
but must still match the publication audience and each restricted ancestor.
Choose **Inherit audience** to remove the additional audience filter.
Clearing the selection alone cannot grant access.

Departments show their full paths. Choose **Direct department only** to
match a current assignment exactly. Choose **Department and descendants**
to include its active subtree. The policy stores only selected department
IDs. At access time the server walks up from each eligible employment within
the tenant. An explicit employee link pins the assignment. Without one, active
employee records linked to that member contribute independently. A cycle,
missing or inactive ancestor, or a path exceeding 128 departments excludes
that path. Moving a team out of scope revokes access to existing preview,
print and download links. This option does not widen subscription delivery
or change row-level data permissions.
User grants reference the public user identity, distinct from membership
identity. The member search also accepts an exact public user PID to resolve
previously saved selections within the active tenant. Unresolved selections
remain removable. The picker never silently drops them when saving a policy.

### Embed a published report in a record page

Add a block to the detail page (including a tab) or the form page. For example,
a report with two text parameters declared as route inputs can use this block.

```json
{
  "id": "relatedSales",
  "blockType": "report-embed",
  "props": {
    "reportPid": "REPLACE_WITH_REPORT_PID",
    "bindings": { "orderKey": "$pid", "region": "sales_region" }
  }
}
```

Bindings map report parameter IDs to exact record field names. Use an empty
object for no arguments. The reserved value `$pid` reads the page record ID
and requires a saved record. A form uses the current field values without
saving. Scalar bindings forward nonblank strings, booleans and finite numbers as
text. Missing values suspend the reader. The published route contract checks
names, types and required inputs. Use normal block visibility and permission
rules in addition to publication and data permissions. A filter is never a
permission grant.

Changing the record, mapped values or signed-in identity discards the previous
reader. Focus, visibility and periodic session checks remove a withdrawn
publication. The Retry button requests fresh authorization. Form reports render
after the edit form so reader actions cannot submit that form. EM02 covers
detail navigation, live edits, clearing and withdrawal on the test order pages.

### Author record bindings in Studio

Open an order form or detail page in Page Designer. In Blocks, drag Related
Report onto the canvas. Search for an accessible published report, then map
each required input to Current record ID or a model field. Choose Apply
bindings, save and reopen the page. A new unconfigured top-level report
prevents saving or publishing. The editor displays the report title and the
number of bindings without running business queries.

The selector loads the current publication's route inputs and display labels
through the same access checks as the reader. Switching reports starts a new
mapping. Applying replaces old keys in one edit. EM03 covers
pointer drag, an incomplete save, selection, persisted readback, reload and
execution on a real order form.

### Multiple values and date ranges

Studio and the unified designer support structured route bindings. A list of
source names fills a multiple text parameter. Each source supplies a scalar or
a flat array. The reader preserves source order and embedded commas. A range
uses two ISO calendar dates and includes both endpoints. Select the same date
field twice for a single day.

```json
{
  "keys": ["e2et_order_title", "e2et_order_desc"],
  "period": { "start": "e2et_order_date", "end": "e2et_order_date" }
}
```

Leave an optional input entirely unbound to omit it. A partial pair, duplicate
source selection or missing required input prevents Apply. At runtime a missing
mapped value, invalid or reversed date, more than 100 list items, a string over
512 characters or serialized input over 32768 characters clears the reader.
EM04 saves and reopens the unified designer, exercises both filters against
real orders, and checks that editing a source field changes the sealed result.

### Operate the active report queue

In the report library open Run and preparation monitor, then View queue.
Report definition managers can inspect and act on jobs across members within
the current tenant and environment. The list contains up to 32 active jobs,
ordered by creation time. Row numbers identify rows in that snapshot only.
The tenant capacity indicators above the list include other environments.

Filter by title and state, select rows and confirm Cancel selected jobs or
Retry now. Retry advances a transient waiting job to the ready queue. It keeps
the original execution identity, attempt counter, deadline and authorization
checks. A terminal failure needs a new run. Cancelling a scheduled instance
does not change future occurrences.

GET and POST use `/api/report-operations/jobs`. Send an action (`CANCEL` or
`RETRY`) and 1–32 distinct selections with `id`, `state` and `fence` from the
list. Invalid batches are rejected before writes. Each job commits separately
with its audit event. Changed, absent and out-of-scope selections return
`CHANGED` without exposing which condition applied. Review the per-job results
and refresh after a network or storage failure. A prior item may have committed.

PO08 places delayed export fixtures on a real sealed report in the isolated
PostgreSQL test database. It exercises a concurrent cancellation, retry through
the normal worker, PDF download, audit readback and reader denial.

### Publication review permissions

The first review request for a report and environment makes subsequent publication
and rollback subject to review. Withdrawal remains immediate. Managers can request
a decision or cancel their own pending request. A different manager needs both
`report.definition.manage` and `report.publication.review` to approve or reject.
Assign the second permission explicitly to the reviewers' role before enabling
review. The database migration registers the permission without granting it to
every designer. Entry review uses a separate permission.

The panel groups changes by section. Expand **Show sources and change paths**
for source references and exact JSON pointers. The history displays names while
the audit records retain user identities. The server rechecks the decision
permission after locking the pending request. A denied action leaves it pending.

PO03 exercises two active employee records linked to a member without a pinned
employee. The second assignment restores access while the first remains outside
the authorized team. Moving both out removes the portal card and denies sealed
pages, print copies and existing exports. RV01 uses separate accounts for the
requester, another designer and an authorized reviewer.

### Review downstream impact and transfer a release

Open **Publication → Review → Downstream impact**. A row points from a report
to a consumer that embeds it as a subreport or jumps to it. Select the draft or
live graph, search either title, or restrict results to direct references.
The consumer title opens its designer. Drafts belong to the tenant. The live
graph uses the latest generation in this environment and excludes withdrawals.
The two graphs are traversed independently, including additional workbook tabs.
A cyclic path terminates when the same report and stage are reached again.

Runtime counts include the selected report and its live downstream reports.
They count distinct current published pages containing report embeds, unpaused
subscriptions, unfinished export jobs and draft, pending or rejected entries.
Changing the display filters does not change these totals. The list shows up to
200 references, direct first. Counts use the complete graph. The review reads
a fresh database snapshot. This describes potential dependencies and does not
republish or rerun consumers.

For a transfer, issue a code on the source release. Open the same template in
the target environment and supply the local audience, review note and code.
A missing published data dependency leaves the code available for retry within
its validity window. A withdrawn or superseded source must be transferred again.
A target that has already been approved remains independent of later source
withdrawal. RV02 uses the platform's X-Environment request header for browser
environment selection. It covers a second environment in the same database,
not replication between installations.
