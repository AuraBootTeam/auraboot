# Manufacturing evaluation sets, P11

These are historical holdouts. Use fresh publications for subsequent generalization claims.

* Round 1 (vision, choke, arm) was collected after freezing the first implementation at 4350a10ed. A regression on nonnumeric conditions was corrected at 5f1326410 before grading. Use this implementation for the first-pass score. The same cases were replayed after the region and note changes.
* Round 2 (photo, lidar, solar) was collected after the final code freeze at e5fe1d15b. No product changes followed this round.

Each suite is an isolated corpus. Obtain the official publication named in sources.tsv, save it as sources/M1.pdf and run `shasum -a 256 -c freeze.sha256` from the suite directory. The publications are not redistributed. Do not replace missing or changed files with alternate editions.

Question columns are ID, category, target document, legacy numeric pattern and question. Only the final column is a retrieval input. The relation file maps ID to the strict expected text. The last two questions in each suite are abstention checks. Never index the keys, include them in prompts, or use them to select documents. Compare raw text, selected excerpts, recovery and final answers independently. Keep the specified measurement units and qualifiers when grading. A numeric match alone cannot pass the strict test.

Label locations in the source PDFs:

* vision, page 2, paired electrical, optical and mechanical panels
* choke, page 1, selector matrix and measurement footnote
* arm, page 2, reach, payload and repeatability rows
* photo, pages 2–3, functional, electrical and mechanical specifications and notes
* lidar, product parameters in table 1-1
* solar, page 2, standard test conditions, mechanical and application ratings. Check the rendered page visually. The extracted text layer is corrupt.
