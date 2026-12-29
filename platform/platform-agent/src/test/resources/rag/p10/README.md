# Manufacturing holdouts

These datasets were labeled against three vendor publications after freezing the initial implementation at tree `458d3ad8bf9038b60fd262fca4a62e6b844c59a0`. The first run is the holdout measurement. Subsequent runs on these cases are regression measurements. Do not tune production code using IDs, field values or question strings.

Each directory is an isolated knowledge base. Download the official URL in sources.tsv as sources/M1.pdf and run `shasum -a 256 -c freeze.sha256` in that directory. Do not silently substitute a newer revision. The original PDFs are not distributed.

* supply covers a horizontal seven-model specification matrix.
* drive covers adjacent selection and dimensional tables with units in separate header rows.
* network covers prose and specifications with compatibility radicals.

The five tab-separated question columns are ID, category, expected document, legacy answer pattern and question. A dash denotes no documented answer. Only the last column goes to the retrieval and generation pipeline. Use relations.tsv for a separate strict relation check on the eight positive cases per publication. Keep the two abstention cases per publication separate. No labels should be indexed. Evaluate raw generation on every question even when an excerpt can be returned. Report selected excerpts, recovery excerpts and final answers separately.
