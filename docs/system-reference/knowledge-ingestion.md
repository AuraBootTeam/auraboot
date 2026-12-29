---
type: system-reference
status: active
---

# Knowledge ingestion and controlled lookups

## Check a file before indexing

Under Knowledge Base → Documents, expand **Preview text and chunks before upload**. The preview requires active KB management access. It reads one supported non-image file up to 10 MiB, returns at most 32,000 characters and the first 50 chunks, and does not persist the file, create a document or call a vision or embedding provider. Embedded image descriptions may add text during actual ingestion. Select **Upload this file** to start the normal upload and processing workflow. Discarding a preview has no storage effects.

XLS and XLSX files use the first nonempty row of each sheet as column headings. Put units in that row, use one header row, keep one record per row and name the sheet for its context. Rows retain one-based Excel row numbers and blank column positions. Tabs and newlines inside a cell become spaces. Headers and sheet names are repeated in every chunk. Wide rows can exceed the character target. Do not assume merged headers, hidden data or spreadsheet formulas are resolved into validated business facts. Review the preview and prepare a flat export when needed.

Reprocess existing files from the original documents to apply parsing or chunking changes. Rebuilding a text or vector index over previously flattened chunks cannot recover lost columns. Verify the new chunks and retrieval in a disposable knowledge base first. This change does not rewrite existing customer data.

## Declare scope on a text document

For a controlled document, start the extracted text with a single line like this and place the content on subsequent lines.

```text
@scope factory=苏州厂;product=PX6;equipment=M-30;revision=V7;status=active
...
```

Use semicolon-separated fields. Keep the header under 512 characters. Declared factory, product and equipment must match the question. For identifiers use complete alphanumeric codes, including suffixes. Use V or REV followed by a number for explicit revisions. A requested revision must match. Use one active revision per scope. Include status=active exactly once. Duplicate fields, inactive declarations and unknown fields are excluded. The header is repeated on each chunk. This is an applicability filter, independent of KB authorization. Document owners remain responsible for reviewing and retiring stale or contradictory sources.

Retrieval also checks recognized codes in existing text, excludes explicit withdrawal markers and distinguishes pre-opening and post-opening conditions. For comparison queries, check every returned entity. Related identifiers used for traceability are candidate links, not verified business joins. Untagged documents have no authoritative lifecycle metadata. These rules cannot guarantee applicability for free-form text, multi-row cells, inferred dates or complex multi-turn references.

With an explicitly bound KB and no tools, AuraBot returns a clarification on empty context. Recognized Chinese live inventory, alarm and production requests require business data even when static hits exist. For process settings such as peak temperatures, untagged sources require an explicit current or approval marker. Selected Chinese controlled lookups can return short matching source excerpts directly. This avoids synthesizing critical values across similar records. Treat the result as a passage for human review. Use approved master data and the normal authorization workflow for any operational decision.

## Regression checks

Run from the platform directory.

```bash
./gradlew :platform-agent:test --tests '*rag.*' --tests '*AuraBotChatService*' --tests '*KnowledgeOnlyReplyTest' \
  :platform-app:test --tests '*RagRetrievalServiceBranchTest' --tests '*ManufacturingScopeTest'
```

The [manufacturing fixtures](../../platform/platform-app/src/test/resources/rag-eval/manufacturing/) are synthetic. The eligibility test checks the document set, identifier matching, exclusions and excerpt contents. It does not measure live model answer quality. Keep the model, prompt, vectors, questions and document set fixed when comparing execution paths. Report model-only and final served answers separately.

Run from web-admin with the workspace dependencies available.

```bash
pnpm exec vitest run app/plugins/core-aurabot/__tests__/KnowledgePreview.test.tsx app/plugins/core-aurabot/pages/aurabot/__tests__/knowledge-upload.test.tsx
pnpm typecheck
```

The signed-in smoke scenario is in [knowledge-base-smoke.spec.ts](../../web-admin/tests/e2e/ai/knowledge-base-smoke.spec.ts).

## Chinese manufacturing queries and shipment lookups

The lexical search leg appends bounded manufacturing terms to the existing query rewrite. Embeddings still use the original question. The keyword relevance check can also accept a full match on at least two recognized concepts. Matching only a generic term does not grant this exception. Results retain the keyword fallback warning if query embedding is unavailable. A unique short passage matching the concepts can be shown verbatim in a tool-free, explicitly bound knowledge session.

For a supported single-batch customer question, the service looks for an explicit work order and performs at most one extra parameterized keyword search in the same authorized knowledge base. The active index release, tenant and deletion filters still apply. A direct shipment excerpt requires an unambiguous pair in the same release. This is a bounded document lookup, not a live shipment ledger. Validate the source text before using the result. Multiple lots, split shipments, informal references and conflicting records require further investigation.

Evaluate each [fixture suite](../../platform/platform-app/src/test/resources/rag-eval/manufacturing/README.md) separately. Preserve both the served answer and the model-only control. Report the retrieval path, required sources, refusal behavior, and manual review of material facts.

## Industry vocabulary and guarded answers

The default dictionary is in [manufacturing-terms.txt](../../platform/platform-agent/src/main/resources/aurabot/manufacturing-terms.txt). The first term names the concept. Remaining entries are literal aliases. Use deployment configuration to override a group, add a new one or disable a default with an empty list. Restart the application to load changes. These settings apply to every KB in the deployment. Do not store customer information or answer values here.

```yaml
aurabot:
  synonyms:
    industry:
      "[来料验收]": ["收料检查", "到料验收"]
      "[抽验]": ["抽查"]
```

Use Spring's quoted bracket syntax for non-ASCII map keys. Limits are 256 configured entries, 16 aliases per entry and 2–40 characters per term. An expression is not executed as a regular expression. Choose distinct, unambiguous concepts. Avoid aliases that change modality, polarity, measurement units or scope. Re-evaluate unrelated queries and near matches after an edit. Query-side changes do not require rebuilding stored vectors.

Phrase matching prefers the longest literal span. The current question contributes at most eight groups and forty distinct expansion terms. The keyword branch keeps its base coverage check. Multiple matched concepts or a complete identifier plus a matched concept can also support a candidate. Reranking uses concept coverage plus lexical overlap when concepts are present. Embeddings still use the original query.

For explicitly bound knowledge sessions without tools or a form skill, short, supported passages may be quoted directly. If the question requests a different recognized unit the passage includes a warning. In generated responses the runtime holds visible text and reasoning deltas until completion. The user sees the checked output and the same text is returned to the caller. This increases time to first visible text. The guard treats recognized measurements and polarity-sensitive statements conservatively. The response must match a supported statement, otherwise it is replaced by a labeled evidence quotation or declined. This can reject accurate paraphrases, conversions and answers from compiled pages alone. Other free text is not exhaustively verified. Tool-enabled turns still use their existing execution path.

The checks are lexical. They do not certify the source, resolve every exception, or convert units. Never infer operational permission from a retrieved passage alone. Validate representative production data independently before use.

## Tenant vocabulary and evaluation

Open a knowledge base and select Vocabulary. A tenant administrator with knowledge management permission can publish a complete tenant override. Use unique terms within this override. An empty alias list disables a matching concept. Removing a concept restores the deployment default. Changes apply to every KB in the current tenant on subsequent retrieval. Publishing checks the revision, so reload after a conflict. A historical revision loads as a draft and requires confirmation to publish again. The UI shows the latest 20 versions.

The evaluation center requires management access to the active KB. Name a suite, enter 1–20 distinct questions and provide a literal evidence fragment per question. A dash expects zero hits. Run against the current index. Inspect the actual retrieval path, fallback warnings, first matching rank and document/chunk labels. A supplied candidate must contain the expected fragment and pass the evidence guard against the first matching chunk. Choose a short stable anchor if the candidate uses a different numeric representation. Without a candidate, the result measures retrieval only. The default mode does not call a generation model. Embedding calls can still incur costs. Index or vocabulary changes detected during execution invalidate the run.

The latest 20 runs are available to other managers of the KB. The database retains older records. Avoid confidential prompts or sensitive answers. Reload a saved suite to compare unchanged inputs against the previous run of the same name. A keyword-only pass cannot establish semantic search availability.

For explicit tool-free KB requests, a unique scoped paragraph or spreadsheet cell may be quoted with surrounding conditions or sheet, row and header. The fact guard recognizes limited whole-statement variants including numeric presentation, some equivalent unit names and prohibitions. Different magnitudes, changed polarity and unsupported conversions remain grounds for abstention. The guard does not implement general semantic entailment. Cross-paragraph exceptions, ambiguous headers and policy changes require human review.

### Automatic generation and scoring

Enable model generation explicitly for up to five questions per run. The center sends each question and retrieved context to the tenant default model, including cases with direct evidence or empty results. A run can incur provider fees. The reference phrase, expected disposition and any manual candidate are withheld from generation. Do not include sensitive data unless the tenant provider is approved for it. The run is synchronous. Model failures abort the run without a partial passing report. Earlier calls may already have been billed.

The center uses the tool-free KB prompt with raw chunks. It does not simulate tools, memory or compiled pages. Scores are deterministic evidence checks, not a second model's opinion. Model-only passes require the expected fragment or its supported normalized equivalent and a supported answer. A dash expects zero results and an abstention. The excerpt denominator includes selected evidence only. A recovery quote replaces an unverified generation when a unique passage matches both the question and the response. The delivered score follows the selected route. Inspect the original response and the final text before accepting high-impact changes. A total pass can coexist with a failed model answer.

Adjacent policy checks use at most one neighboring chunk on either side, matching tenant, knowledge base, active index release, document, version and scope. Explicit condition and exception markers are preserved. Nonadjacent references, unclear linkage and cross-document restrictions require review. An excerpt is evidence, never independent authorization.

### Claim checks and review

Multi-claim equivalence requires complete numeric assertions from a single unrestricted record. The subject, comparator and quantity stay together. Conflicting bindings and reordered procedural fragments cannot use this shortcut. For unstructured passages the fallback ranks evidence using the question and candidate. An ambiguous match cannot authorize generated text. A recovered excerpt still requires operator interpretation and may include neighboring values.

Enable the optional semantic judge with automatic generation. It requests one additional completion per generated candidate from the tenant default model. It receives the question, candidate and visible evidence, without the expected phrase. The verdict concerns the candidate, even when delivery falls back to an excerpt. A missing citation for a substantive verdict, a citation outside the supplied evidence, malformed output or a failed call yields an unavailable verdict. A literal match does not prove entailment. The same model can repeat its own mistakes. Scores and delivery are independent of this opinion.

Managers can append pass or fail decisions with a reason to a delivered row. The server records identity and time. On a concurrent update, refresh the run before retrying. Review history is visible to other managers and cannot overwrite automated results. Keep sensitive data out of review notes.

### Technical manuals and optional semantic ranking

Reindex a new release to apply section-aware chunking. For Markdown files and untyped text, plain ATX headings are carried into the text below them. Pipe tables with a delimiter row keep a header on every chunk and an individual row may exceed the target size. Fenced code disables this pass. File preview and ingestion bypass Markdown structure detection for PDF and other declared non-Markdown formats so that embedded code comments cannot become section titles. Existing indexed chunks retain their original boundaries. PDF text extraction can lose layout and table labels. Review a sample before activating a release.

A manual line with strong query anchors can supply a verbatim excerpt. Numeric operating points and adjacent restrictions matter. Ties, mixed document sections and incomplete evidence can still require manual review. Equivalent spellings of a unit do not authorize changing its scale.

The optional aurabot.rag.rerank-model property is empty by default. Set it only to a model supported by the tenant provider and approved for the same evidence. This installation-wide setting adds a synchronous model call on eligible searches, including retrieval tests. It sends the query and already authorized candidate text to that provider. Account for latency, provider timeouts and inference cost before enabling. Leave it empty to disable.

Ranking runs after access and relevance checks, on 2–10 hits totaling at most 8000 characters and queries up to 600 characters. Shipment chains preserve their order. The response must be a permutation of the original ids. Invalid output or provider failure keeps the original order and reports a warning. The model cannot add evidence or override the fact checker. Original retrieval scores remain unchanged. This step cannot recover a document missing from the candidate set.

### Model-specific parameter tables

Reindex into a new release to make parameter records searchable. The PDF text parser retains the original stream and appends a separate representation for aligned parameter tables. It uses text coordinates on the same page, an explicit header, and a model label or model columns. It supports both vertical and horizontal layouts. Each derived block carries one model and a one-based PDF page. A row stays intact when the block is split. The page number is the physical page in the PDF, which may differ from a printed page number.

Small Markdown or untyped text exports can supply a two-column parameter table when they have a recognized header and one unambiguous model. These records carry a Text locator. Scoped, withdrawn and ambiguous input must not be projected as unrestricted specifications. Scans, nested headers, merged cells, conditional footnotes, mixed units and missing model labels need review. The original prose path remains available when no structured match exists.

Model and field lookups use a separate bounded keyword search over the same tenant, readable knowledge bases, active releases and live documents. Matching table records take priority over incidental references in the manual. For a recognized comparison the excerpt must contain all identified model and field pairs. Missing pairs or conflicts cause abstention. Conflicting document sources or versions are not silently combined. An excerpt shows recorded values without calculating conversions. Unrecognized names, attributes or qualifiers can still fall through to prose. Keep manual sign-off for operational decisions.

Before activating an index, compare page and model bindings with the original manual. Evaluate unsupported questions, omitted exceptions, and cross-model comparisons separately. Check passage completeness as well as document hits. A model can answer correctly while delivery abstains, and a broad quotation can contain a target number belonging to a different row.

For a vertically spanning label, the PDF extractor also accepts at least three evenly spaced model/value pairs in one column with a single label centered to their left. Duplicate models, additional intervening text, shifted labels and irregular row spacing cannot use this rule. This handles a narrow layout and does not reconstruct general multi-level headers. Reindex after an extractor change and audit the resulting source locations.

### Channel and range specifications

Rebuild the index to use the channel extractor. It recognizes a limited Chinese PDF layout with a section role above aligned measurement columns and sequential channel or range rows. A left-hand model label may span a group. Slash-separated subheadings and values must agree in count and unit dimension. The extractor retains signs, section temperature qualifiers and a short adjacent note. Percentage-based coefficients are excluded. This does not resolve remote footnote markers, multiple note lines or mode-dependent channel groups. Inspect the original table before use.

A structured lookup requires each requested model, channel and field. Missing combinations or unsupported qualifiers can cause abstention even when prose contains an answer. A combined power field can supply voltage and current when the role and unit-bearing values agree. General prose checks are lexical and cannot prove that every value belongs to the right subject.

Evaluation history stores diagnostic messages in the row warnings in the language of the run. Managers can distinguish an absent exact fragment in the active index from an indexed fragment missing from the top five. This check is scoped to live documents of the evaluated tenant and knowledge base. It cannot distinguish parsing loss from a chunk boundary or a bad label. A failed index check records unknown coverage. Field warnings check literal channel labels in retrieved content. They are diagnostic only and do not affect scores, model prompts or retrieval.

### Manual pages and grouped model columns

Rebuild a new index release before evaluating these projections. A single model in a running manual title can supply the subject of a specification section on the same physical page. A row can inherit its left-hand label and an explicit short test condition. Paired subfields require adjacent chunks with matching location, document, version, release and condition. The extractor does not infer subjects across pages.

For side-by-side model columns, the extractor reads glyph coordinates separately from the main PDF text stream. A unique model heading per column, a shared channel heading and aligned values are required. Subcolumns must agree on the order of their dimensions. The original row and its group remain visible. A grouped row does not prove that all channels can operate simultaneously. Scanned pages, rotated tables, detached exceptions, centered labels spanning unrelated rows and series-wide values outside the group still need manual review.

Retrieval can promote a complete line of evidence within a manual. The active release and access filters still apply before ranking. When comparing releases, track exact row coverage in addition to document hits. A long quotation containing both models can pass a number-only scoring rule without actually associating a value with the requested model.

For a single scalar PDF field without a condition or competing evidence, knowledge-only chat can now invoke the configured model before selecting the final response. This can add provider cost and latency. Only the same explicit model, field, comparison sign, value and unit in a short statement can replace that quotation. A mismatch retains the citation. Other direct replies keep their normal routing. Evaluation records the original answer and the excerpt check separately from the selected route.

## Scoped specifications and relation checks

Reprocess source documents and rebuild the index to apply table extraction to previously uploaded files. Preview the chunks before activating a release. Text-bearing PDFs can produce extra model-specific rows from aligned cells, split unit headers and centered channel labels. Adjacent model headings delimit tables. Common specifications require a local series association. A model-specific channel value must not be assumed for its entire series. Explicit model, condition and channel headings in plain text can be carried into structured rows before chunking. Inspect ambiguous spans, exceptions and cross-page continuations manually. An excerpt may combine a heading, unit and cell from different positions on a page. It is not a facsimile.

Simple scalar excerpts can trigger a model call to compare up to four field and value pairs. This can increase latency. The answer must match the source bindings including the sign and unit. Coordinated fields may share an explicit channel under a single model. Conditional rows and ambiguous qualifiers are outside this shortcut.

In the evaluation center, put `@fact XM88|CH2|压力|≤8kPa|冷态` in the expected text field for strict scoring. The five positions are subject, axis, field, value with unit and condition. Leave unused axis and condition positions empty. Join up to five tuples with `;;` after a single `@fact` prefix followed by a space, within 256 characters. For example, `@fact XM88||功率|42W|;;XM89||功率|24W|` requires both pairs in any order. Ordinary expected text and the abstention marker retain their previous meaning.

A tuple requires a matching row with its own subject or a structured model heading. Distinct tuples can be in different hits. Rank is the last of their first matching positions. The same strict check applies separately to model text and excerpts. This is a lexical check with limited symbol normalization. It can reject equivalent paraphrases or omitted subjects and does not prove every additional statement in the answer. Keep a separate review queue for disagreements.

## Region and condition handling

In P11, model headers act as horizontal anchors. Sparse numeric rows keep their original column. Local model tables, adjacent property panels, split unit labels and explicit maximum, minimum or typical ratings can produce model-specific evidence rows. Parenthesized subject labels may provide extra values near the same table. This requires a usable text layer. Check rendered pages against the extracted values, especially if text appears garbled or PDF page warnings appear.

At lookup time the service groups rows by model and field (including channel), then by the explicit operating condition. An exact condition can select a branch. Incompatible conditions, conflicting sources or ambiguous branches should be reviewed in the original publication. Only limited note syntax is recognized. A local measurement note can assign exceptions and a default rating when all referenced identifiers resolve within the table. This is a transient lookup structure, not a persistent graph database. Scanned documents, arbitrary nested exceptions, implicit version changes and unrestricted cross-page inference are outside its scope.

Model comparison is limited to eligible structured excerpts with up to four claims. Simple ranges, explicit conditions and product expressions must retain their source values and units. Verification checks the source page, field and value. Additional unsupported clauses cannot qualify for this shortcut. A reconstructed excerpt can include normalized spacing, units from headers and a condition from an adjacent note. Always retain the original page for audit. Reprocess and reindex existing documents before evaluating extraction changes.

## Optional offline PDF analysis (P12)

Use a dedicated CPU Python 3.11 environment on the ingestion host. From the repository root, with a writable installation prefix, install and verify the bundled model files before starting the service.

```sh
set -eu
prefix=/opt/aura/rag-pdf
python3.11 -m venv "$prefix/env"
"$prefix/env/bin/python" -m pip install -r platform/scripts/rag-pdf/requirements.txt
"$prefix/env/bin/python" -m pip check
site=$("$prefix/env/bin/python" -c 'import sysconfig; print(sysconfig.get_path("purelib"))')
manifest="$PWD/platform/scripts/rag-pdf/models.sha256"
(cd "$site" && shasum -a 256 -c "$manifest")
cp platform/scripts/rag-pdf/worker.py "$prefix/"
printf '%s\n' '#!/bin/sh' 'exec /opt/aura/rag-pdf/env/bin/python /opt/aura/rag-pdf/worker.py "$@"' > "$prefix/run"
chmod 755 "$prefix/run"
export AURA_RAG_PDF_WORKER="$prefix/run"
```

Set this absolute path in the actual service environment. Run under a restricted account with a private writable temporary directory and no network access. Reimport PDFs and rebuild the index. Without the executable the service uses native extraction. The worker runs PP-OCRv4, CDLA layout detection and SLANet-plus locally. A JVM admits one worker at a time without queuing. Every page gets a native pass. Documents under 32 pages have six deep-analysis slots. Longer documents can use up to 24 slots in groups of six, reserving up to half for unresolved technical pages when scans saturate the budget. The longest rendered side is limited to 1920 pixels. The timeout is 100 seconds per process. After a failed batch the parser keeps successful earlier batches and stops launching workers for the file. Capacity misses and process failures retain the original text. Monitor PdfPageAnalysis warnings and page quality logs.

A successful OCR result needs a mean score of at least 0.80 and a usable replacement layer. Only empty or damaged pages have their entire layer replaced. Review signs, decimals and units against the PDF, especially on partially corrupted pages. Low-confidence table tokens leave gaps. A grid may inherit a compatible header from the immediately preceding page only with an explicit continuation and no conflicting subject. Unresolved notes, implicit continuation, long scans beyond the page budget and nested exceptions still need review. A model answer can take precedence when the bounded claim check verifies the subject, values and operating conditions. Audit raw and delivered text separately.

## Document scope and diagnostic scores (P13)

The PDF parser now collects numeric rows from explicit model sections, grouped model headings and aligned model columns before chunking. Separate operating points retain a condition. A single model run with at least two measurements can continue on the next page if a continuation marker or matching running title is present. A section change or a gap ends inheritance. This heuristic can still misattribute rows when a publication silently changes subject. Inspect the original page and the previous header before using a value in a safety-critical decision.

The local model budget prioritizes damaged or empty pages, then scores unprojected candidates by model headers, numeric specifications and nearby pages. Monotonic page lists receive less weight. Native text inspection is independent of that budget. Reingest PDFs and rebuild indexes to see these changes.

For structured excerpts a generated claim can survive unrelated context blocks. Conflicting structured values for the same subject, field and condition prevent this preference. Equal quantities in different units remain subject to the production verification rules.

Generated evaluations with `@fact` references include `semantic.raw` and `semantic.delivered` diagnostics in the row notes. This deterministic comparison permits selected metric conversions, reordered operating conditions and count expressions. It rejects extra clauses and does not call the generating model. It has limited vocabulary and sentence coverage. The separate strict retrieval and answer checks still determine acceptance. Historical runs have no semantic diagnostic.

## Structured evidence and independent review

For an unrotated ruled table, the parser projects vertically aligned boundaries onto the data row and walks upwards through the header rows. A shared header can cover multiple child columns. Blank cells do not shift their neighbours. In a specification block, the optional line starting with `@cell` belongs to the preceding fact. Native row and column ordinals are zero based. Header spans have inclusive column bounds. Native x and y refer to a text anchor in PDF points from the top left of the crop box. OCR ordinals refer to a local grid. Some older projections only have a page locator. Rotated tables, ambiguous headings and wrapped notes may require manual review.

Reimport the original files and rebuild both keyword and embedding indexes. The structured blocks use the same tenant, document revision and active release as prose. A normalized search term can help retrieve a punctuated model code. The literal model still controls answer selection. No evaluation reference enters retrieval. Keep the returned model answer, a direct excerpt and a recovered passage distinct in reports. Only a complete supported claim can take priority over a conflicting output route. Passage recovery presents original text with nearby qualifications.

Set `aura.rag.evaluation.judge-model` to a different model available through the tenant's existing provider and enable generation and judging in the evaluation request. Check the resolved models and `judge.independent` diagnostic. An empty setting preserves self-review for compatibility. Explicitly repeating the generator is rejected. A distinct model ID alone cannot detect provider aliases. The judge is advisory and cannot bypass runtime validation.

For a blinded review export CSV columns `序号,参考事实,问题,待判答案,人工判定（1或0）`. Keep verdicts separate until the reviewer finishes. Use JSONL keys `id`, `source`, `generator`, `judge`, `verdict` from validated judgments, with string IDs and identical reference text. Run `python3 platform/scripts/rag-eval/calibrate.py review.csv judgments.jsonl`. Incomplete or contradictory claims count as negative predictions. Missing citations that fail validation, unavailable responses and insufficient evidence contribute no matches and stay in the denominator. The command requires both human classes and returns success at agreement of at least 95%.

A full single-record prose quotation or a uniquely bound spreadsheet cell can now trigger a model comparison in a knowledge-only chat. This can add a provider call where a direct lookup previously returned immediately. The prose path compares the entire source after supported language normalization, including conditions. Spreadsheet comparison requires a unique identifier in the first data column and checks the sheet name, row number, column header, unit and value. Duplicate records and explicit qualification columns do not enter this path. Multi-record quotations remain available as source excerpts. Log route changes separately from rejected answers.

For a ruled table with explicit model and operating-condition columns, the native parser also examines painted horizontal lines. Full-width rules delimit model groups. Internal separators must begin at the model column's right boundary. Each resulting band must contain one distinct numeric operating point with a unit, and the group must have exactly one model. The optional `modelRows` interval is inclusive and refers to reconstructed row ordinals. `conditionColumn` identifies the column supplying the row condition. No inheritance is inferred from blank cells alone. Qualifier-only leaf labels can inherit their parent quantity. Unknown multi-axis combinations, arbitrary free-text conditions and rotated or borderless layouts require separate validation.

### P15 evidence and answer checks

The native PDF path also checks aligned text without grid lines. It requires a model key, compatible column positions and distinct numeric operating points. Explicit continuation can link adjacent pages. Missing headings on unrelated pages, graphics and ambiguous groups remain unsupported. Compound operating points must match all required axes. Partial matches cannot select a row by similarity alone.

For a uniquely identified record, a standalone measurement or disposition can survive verification when the question selects that fact unambiguously. Preserve qualifications and exceptions. Sensitive action requests require a complete literal single source for model acceptance. The action vocabulary is limited and does not certify operational safety.

Use the [P15 fixtures](../../platform/platform-agent/src/test/resources/rag/p15/README.md) for regression. Track delivered routes, independent model answers, strict answer and evidence agreement, and refusals separately. A value match in a different column is insufficient to establish correctness.

### P16 range tables and semantic checks

Native parsing detects explicit minimum, maximum and unit columns with centered field labels and aligned variant names. Preserve the operating section in the projected value. The parser requires two ordered numeric bounds and a model group for each projected row. A page number after a borderless matrix can precede an explicit continuation. Repeated operating points in continued groups are rejected. The retrieval service can promote an eligible specification block when subject, field and condition agree before the top-k cut. Numeric verification supports padded decimals, unit names and alternate range connectors within individually bound claims. A changed endpoint or unmatched fact still fails.

See the [P16 frozen evaluation inputs](../../platform/platform-agent/src/test/resources/rag/p16/README.md). Expanded contexts and gold evidence are offline diagnostic arms. The normal retrieval and chat budgets are unchanged.

### P17 quantity tokens and parameter cards

A physical measurement attached to its unit can be part of a search condition. Recognized measurements are excluded from the required identifier list. Explicit identifiers such as a work order followed by a number and unit-like suffix remain eligible for exact filtering. This changes candidate selection only. Quantity agreement still needs verification.

For page-local parameter cards, a unique title can bind measurements and subordinate conditions. Unmarked continuation pages do not inherit the subject. High-confidence visual model matrices require distinct model headers and a consistent column count. Unrecognized or sparse cells do not shift into adjacent columns. The existing native and OCR paths remain available. Reimport documents to refresh existing projections.

The knowledge answer guard can retain a bound scalar expressed in a different SI scale when the conversion is exact and the question does not request a particular unit. The original condition must still be present. See [P17 fixtures](../../platform/platform-agent/src/test/resources/rag/p17/README.md) for the product and supplied-evidence protocols.
