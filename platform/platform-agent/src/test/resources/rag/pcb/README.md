# PCB holdout

This is a frozen offline evaluation fixture. Production code must never load it. Fetch the HTML from column two of sources.tsv using the URL basenames. Run extract.py in a scratch directory with Beautiful Soup 4 and compare the resulting hashes with the tracked manifest. Reject a changed snapshot before comparing scores. The source documents are not redistributed.

Parse each generated Markdown file with DocumentParserService and chunk with size 400 and overlap 30. The question columns contain the identifier, topic, document identifier (a dash for absent information), case-insensitive answer pattern after whitespace removal and question. Compare the retrieval modes separately. Review ambiguous matches against the actual evidence, especially mixed units, exceptions and contradictions. Keep the automatic score unchanged.
