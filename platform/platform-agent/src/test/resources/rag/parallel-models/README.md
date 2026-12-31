# Parallel model columns

This public-manual holdout was selected after the initial P9 code freeze. It is regression data from now on. Do not ship the source PDF or load test labels during ingestion, retrieval or generation.

Copy this directory to scratch space. Download the manufacturer file in sources.tsv as sources/M1.pdf and run shasum -a 256 -c freeze.sha256. Parse as PDF with DocumentParserService and ChunkingService using a 400-character target and 30-character overlap. Retrieve five chunks per query with keyword and hybrid retrieval separately.

The TSV columns are ID, category, required document, case-insensitive pattern after whitespace removal, and question. A dash means abstention. Score independent model text before applying the delivery policy. Keep direct quotations, recovery quotations, model answers and abstention separate. For a multi-model table, inspect physical column bindings and operating conditions even when the regex passes. Preserve first-run scores separately from results obtained after inspecting this file.
