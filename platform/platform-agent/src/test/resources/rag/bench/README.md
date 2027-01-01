# Independent bench supply manual

This holdout was authored from a different manufacturer's manual after the initial extractor tree was frozen. Treat it as regression data after its first use. Download the manufacturer URL from sources.tsv into sources/M1.pdf in a scratch copy of this directory. Verify with shasum -a 256 -c freeze.sha256. Do not ship the PDF or load labels from production code.

Use DocumentParserService for PDF input, then ChunkingService with 400 characters and 30 overlap. Retrieve five chunks independently with keyword and hybrid search. The TSV contains ID, category, required document, case-insensitive regular expression applied after whitespace removal, and question. A dash in the document column expects abstention.

Record independent model output before excerpt selection. Score model output, direct excerpts, recovered quotations and final delivery separately. A matching number alone cannot substantiate a channel or mode. Review the mode, operating conditions, units and page before relying on a result. The single document hit rate does not measure evidence coverage.
