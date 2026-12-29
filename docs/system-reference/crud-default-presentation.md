---
type: system-reference
status: active
created: 2026-10-27
updated: 2026-11-27
---

# Generated CRUD default presentation

The standard model page workbench generates usable list, form and detail pages without a visual preset. Page generation does not require `presentation: workspace`, `formPresentation` or manual column styling. Business-specific groups, commands and child-table bindings remain explicit business configuration.

## Ownership and precedence

- Model/field metadata supplies types, dictionaries, reference targets, display identity and visibility/editability. Declared model `titleField`, or an existing field `displayField` declaration, identifies the detail record when it is bound and visible.
- The generator emits structural blocks and business bindings. The default list selects up to seven compact fields in binding order, prioritizing a declared display identity; explicit `listColumns` retain their selection and order. Saved views can add other authorized model fields.
- Generated forms carry localized create/edit titles. Generated details put their single edit action in the existing header toolbar, avoiding a second runtime footer.
- Default generated forms omit canonical system fields such as `created_at` and `updated_at`; visible audit fields remain available in details. Explicit form selections may show system fields only as read-only, without required-input validation, even when a legacy binding says editable. Business date fields remain normal inputs. This affects new generation; existing page schemas are not rewritten.
- The declared object identity receives a readable default column width. Shared tables shrink only unconfigured default columns to type-specific readable floors when space is constrained; headers, data and aggregates share compact padding. Explicit column widths and saved view widths are never compressed. Tables wider than those floors remain horizontally scrollable; no fields are hidden to fit. Existing workspace presentation and wide-screen growth remain compatible.
- Destructive list actions default to the overflow menu. Existing saved pinning remains authoritative; enable/disable expressions are evaluated against the current selection, including all-matching selection.
- Shared renderers own page spacing, hierarchy and responsive presentation. Workspace-specific tabs, layout and actions remain compatible; default list headings receive the same visual hierarchy without selecting workspace behavior.
- Forms with up to four fields and no wide blocks default to a comfortable single column. Larger forms and child-table layouts use the existing wide layout. Explicit width/column properties and legacy workspace behavior take precedence.
- Long text, JSON, rich text and file controls receive full-width space in generated forms/details. Numeric, JSON and file types use their existing typed Smart components. Declared field component overrides remain authoritative.
- Explicitly visible, non-editable form fields are read-only and do not impose user-required validation. Runtime authorization remains mandatory; generated presentation never grants data access. Pure dynamic CRUD forms check the current create/update permission before mounting editable fields or child actions, including direct edit URLs. Explicit command, endpoint and embedded-host forms retain their own authorization contracts.
- Advanced form properties continue through `formPresentationProperties`, `PropertyFieldRenderer` and the registered editor extension seam. The generator wizard omits visual properties unless the author changes advanced settings.

## Optional API-backed page presentation

A list can set `extension.filterFormInitiallyVisible: true` to show its ordinary filter form on entry. Changing pages resets this initial choice; the user can still toggle filters within the current page. The default remains collapsed.

A list can opt into `extension.filterLayout: "inline"` to place its existing filter fields and query/reset actions beside keyword search. This reuses submitted-filter serialization and field renderers; other pages retain the expanded filter panel. Tabs with counts use the configured API list source and submitted query, including date ranges and keywords; native lists retain their native count endpoint.

A detail can pair `extension.headerStatusField` with `extension.headerStatusDictCode` when an API projection has a business status that differs from the model dictionary. The explicit dictionary is preloaded and used by the existing header badge. Without an override, the field metadata dictionary is used. These properties affect presentation only.

Record-bound body toolbars subscribe to runtime context updates. A completed command's form state may replace the bound parent facts only when it has the same public record identity and a strictly newer nonnegative native `row_version`. Older, unrelated and unversioned form contexts retain the loaded parent. Availability checks, command invocation and input-dialog summaries use that same resolved record; local draft arrays remain available in form context. This is shared renderer behavior, not a business-specific page implementation or an authorization bypass.

## User journey

Custom-only lists determine readiness from their declared auto-fetched data sources rather than waiting for a native model query. Unstarted sources and in-flight refreshes remain busy; settled errors render their own error states. Independent table blocks also consume the shared `presentation` object-cell contract, including escaped title/subtitle text. Detail sections can declare one to four columns; a full-width field spans the complete section grid.

Open a model, select its pages workbench, generate CRUD, and open the generated runtime page. Automatic designer navigation is opt-in. Detail inspection requires selecting a real record; a detail schema is not an empty record preview. Existing generated pages are not silently regenerated by this change. Saving an unchanged dynamic CRUD edit returns a no-changes message without sending an empty mutation.

## Metadata freshness

Field version updates preserve omitted reference, feature, UI, rule and extension metadata and transfer dictionary bindings to the new version. Generated field guidance keeps i18n references and wraps source-language text in LocalizedText before schema validation.

Dictionary bind/unbind uses the same cache invalidation contract as field updates. Already-read model field metadata must reflect a changed dictionary on the next load; refreshing the browser must not require a backend restart.

## Verification boundary

The task implementation plan and acceptance ledger live in the Workspace documentation. Hermetic generator/property tests do not prove real-stack CRUD, child-table persistence, modal behavior or visual quality. Those require the same-runtime browser journey and reviewed original screenshots. No production rollout is implied.

## Repeatable regression

See [the focused browser gate](crud-regression.md) for owned-runtime inputs, fixture provenance, fresh-generation versus restored-case assertions, and evidence limits. `pnpm test:crud` executes the registered journeys; collection alone is not execution.


## Designer roundtrip contract

Page Designer edits the generated DSL rather than creating bespoke business React. Field properties remain configuration-driven; widget-specific controls continue through the registry and `PropertyFieldRenderer`. The property adapter recognizes generated `validation` rules and `layout.colSpan`, reflects exact component aliases, and retains reference/create-command bindings and unknown extension keys during serialization. Explicit false overrides must not disappear into shorthand.

Localized titles and placeholders use `LocalizedTextInput`. Non-ASCII text is stored as a locale object even when language controls remain collapsed, satisfying the server i18n validator without user workarounds. ASCII strings and `$i18n:` references remain compatible. Acknowledgement toast bodies do not intercept clicks; their close buttons remain interactive.

The contextual “configure this page” entry opens the ChangeSet authoring surface. The model pages workbench opens Page Designer. These are separate real product entries, not interchangeable test locators. Optional layout fine-tuning should use an independent page when preserving a zero-visual-config reference for comparison.

## Personal list presentation

`hideSavedViews` hides the view switcher, not persisted personal settings. Model-backed lists still load the authorized effective view when `dashboard.saved_view.read` is available. External-data pages that skip list data and pages without a schema do not load those views.

Explicit personal column widths remain exact during viewport fill. Only columns without a personal width absorb spare space; when every column has a personal width, the table may leave unused horizontal space. Default layouts keep their responsive fill behavior. Saving, refreshing, leaving and reopening must preserve both the configuration and the rendered width without changing business records.

## Native attachment storage

A scalar `file` field stores a file identifier in its existing string column. A native `file` field with explicit `extension.multiple: true` stores the attachment collection in PostgreSQL JSONB. DDL generation, structured write binding and JSON-string read normalization use the same multiple-file predicate. Display component selection does not change the storage contract: selecting `fileattachment` on a generic JSON field does not grant file-relation mutation authority.

Project and acceptance template attachment fields declare native multiple files. An existing model with a mismatched physical column requires the normal explicit schema comparison and publication workflow; startup does not alter a user table. File upload, business update, relation authorization and permitted download remain separate checks. A storage integration test with an internal command permit does not prove browser or user permission behavior.


## Protected PDF returned by an explicit command

The ordinary `type: command` action adapter can opt into `preview: { fileIdField: "fileId", contentType: "application/pdf" }`. It cannot combine preview with automatic `download`. The shared FormDialog provider hosts this transient presentation; a missing host or malformed preview configuration fails before command dispatch. This option does not extend the workbench string-verb dispatcher or change existing downloads/file fields.

The command still sends its exact target and reviewed version through the normal pipeline. Use `includeRecordPayload: false` and an explicit payload for a technical document command; preview never grants model writes. The page may use its existing `commandRequestByCommand` identity policy for uncertain replies. A successful command refreshes its source before showing the returned file, while keeping the page open.

Preview accepts only a same-origin `/api/file/download/{ULID}` reference and a named, nonempty PDF no larger than 32 MiB. The native file endpoint returns `inline` for previewable PDFs; either `inline` or `attachment` must carry a server filename. It reads through the authenticated BFF cookie, checks MIME and `%PDF-` bytes, and renders a transient Blob in the existing FilePreviewModal. The explicit download requests the original protected URL again, so the server rechecks current file/root authorization rather than serving the preview's cached Blob as a download. Existing callers requiring an attachment retain that stricter option.

The protected provider explicitly marks its validated PDF Blob for the browser's native PDF renderer. That mode requires a Blob URL and the exact PDF MIME; arbitrary URLs, missing MIME and ordinary callers retain the historical iframe sandbox. A sandboxed frame cannot host Chrome's native PDF renderer. The opt-in is not available through page metadata and does not authorize HTML or other uploaded content.

Closing, leaving the source route, changing the authenticated identity, parent cancellation or unmount aborts the read and releases the Blob URL. Retained openers and late bytes cannot replace a newer identity's preview. Close focus returns to the still-connected initiating action only in its original route and identity. Existing presentations without this opt-in retain their behavior. Hermetic lifecycle/dispatch checks do not qualify a product menu, server configuration or downloaded business artifact; each product needs its own browser evidence.

## Record surfaces and field presentation

Generate list, form and detail together with empty visual options. Inspect the posted configuration as well as the rendered pages. The shared fieldPresentation helper uses declared types only. Explicit column alignment, field spans, renderers, dictionary labels and saved widths retain priority. Numeric metadata must survive list generation even when the value is plain text in the table. Never parse a label or a record value to guess money, progress, identity or permission.

Standard controls use the generated field token (36px) and body token (14px). Multi-value, upload and rich content may grow. A standard untitled single form section with more than four fields gains a heading. Narrow containers stack columns. Keep explicit section labels and layout, embedded actions, unmodified field order and permission filtering. Standard detail timestamps get secondary styling. A table count requires settled query metadata. Preserve zero as a value. Validate narrow toolbars, keyboard focus, blocked submission, persisted changes, custom components, and existing workspace pages before accepting a default change.

### 默认列表与密集视图

- 无视觉配置时，容器不超过 640px 且列宽超出容器的普通列表自动展示卡片。保留本页全选、单选和行操作，可切回表格排序。分组、树、展开、汇总或行内编辑沿用专用表格。
- 使用记录标题作为辨识依据。已有工作区布局、摘要和描述继续使用显式配置。
- 显示标题的画廊仅合并相邻相同封面的展示，保留每条记录入口与顺序。月历单日最多直接展示三条，更多事项在弹层查看。甘特超过十二行后在图内同步滚动任务和时间条。

### 列表密度与详情摘要

普通列表未指定行高、列不少于 6 且当前数据不少于 10 行时，默认行高 38px。显式行高、工作区及移动卡片保留各自的布局。详情中，无标题、无嵌套数据绑定、无显式列数和展示变体的默认分区，至少有 6 个业务字段且其中有 2–4 个数值或日期字段时，优先展示这些字段。使用原字段控件与格式，跳过审计字段和字典。非默认网格、条件字段和手工分组保留原序。此规则不计算指标、不推断业务状态。

### 导航、列表工具与额度表达

展开的导航标记命中分组和当前页，收起时保留原图标导航。普通列表保留搜索、排序、字段、视图分析和筛选的业务开关，快捷筛选展示当前选择。子表仅在可见列同时声明合计和求和上限时显示额度，使用率需要正上限和有效非负合计。只读桌面明细的色条分母为同一上限。超限时仅截断色条，保留实际比例和超额金额。未配置约束的表格不生成推测性指标。

## Adaptive surfaces and semantic defaults

- The ordinary single-section page can narrow the form and join its actions to the field surface. Preserve explicit form presentation, custom sections, embedded forms and authored spans. A generated full-width text field does not invalidate adjacent numeric/date highlights.
- Prefer declared component, type, dictionary and reference metadata to label matching. Never infer currency, overdue status, personnel, totals or transitions from a field name. The generated string identity already displayed in the heading need not be repeated as a plain read-only property. Keep custom, conditional and multi-section properties.
- Object columns can wrap long names on normal rows. Respect dense rows, saved widths and user sorting. Keep resolved reference labels in tooltips instead of raw identifiers. Narrow secondary controls retain accessible names.
- For wide read-only non-tree lines with no explicit layout, cards below 1024 CSS pixels keep the original table available. Preserve existing editable, sortable and explicit layouts. Test the aggregate and the final line after switching both ways.
- Verify through the standard generation request with omitted presentation, empty listColumns/formFields/detailFields, fresh business records and a second unrelated model. Capture both first paint after data settles and the post-save readback.
