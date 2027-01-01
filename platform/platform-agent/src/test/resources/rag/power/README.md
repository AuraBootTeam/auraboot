# DC power supply holdout

Download the URLs in sources.tsv into a scratch directory as sources/M1.pdf and sources/M2.pdf. Verify the files, sources.tsv and questions.tsv against freeze.sha256. Manuals are not redistributed. Never load the fixture from production code.

Use DocumentParserService with the PDF type and the non-Markdown path of ChunkingService. Index both documents together with a target of 400 characters and overlap 30. Use the same top-five retrieval budget for both modes. The question columns are identifier, topic, required document identifiers, case-insensitive answer pattern after whitespace removal and question. A dash expects abstention.

The independently recorded question scores are separate from the post-run extraction check in rows.tsv. Its columns are document id, one-based PDF page, model and number of channels. It covers only the three simple channel-count tables. Merged cells, operating ranges, accessories and footnotes require separate review. Use the same frozen questions for future regressions and reserve new documents for generalization tests.
