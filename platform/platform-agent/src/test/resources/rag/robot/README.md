# Robot manual holdout

Use these regression inputs only in an offline test. Production retrieval and generation must never load them. Fetch the two URLs in sources.tsv into a scratch directory as sources/M1.pdf and M2.html. Run extract.py with Beautiful Soup 4. Verify the files against freeze.sha256. The copyrighted manuals are not included.

Parse the PDF and Markdown through DocumentParserService. Use ChunkingService with target size 400 and overlap 30. Store each chunk as its document id, an underscore, zero-based index, tab, JSON string and newline, in document order. Check docs.tsv against the frozen hash. Do not silently replace a changed source. Index both documents together.

The TSV columns are id, topic, required document ids, case-insensitive regular expression over whitespace-stripped text and question. A dash means that no answer is supported. Report raw generation, quotation, guarded recovery, refusal and final delivery independently. Inspect model identities, joint labels, and units before interpreting pattern matches. A matching number alone cannot establish that its subject is correct.

The first blind run used automatic heading detection. For the subsequent format-aware regression, pass false for the PDF and true for Markdown to the four-argument chunk method. The original docs.tsv hash records the initial run only. Keep both result sets separate.
