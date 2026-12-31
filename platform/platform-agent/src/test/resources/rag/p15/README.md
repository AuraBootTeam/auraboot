# P15 held-out manufacturing documents

The production revision and offline evaluator hashes are in `freeze`. The UTC timestamp and SHA-256 of `lock` are in `locktime`. Each suite in `new` uses one complete PDF. Fetch the URL in its sources.tsv into sources/M1.pdf inside that suite and check `shasum -a 256 -c freeze.sha256` there. Verify `shasum -a 256 -c lock` here. Publisher updates that change a digest require a new benchmark version. PDF files are excluded.

Questions contain ID, field, expected document, ordinary expression and query. Relations use the evaluation center fact syntax. A dash indicates absence. Physical PDF page numbers in pages.tsv identify the reference for each positive. Rows 09 and 10 test unsupported requests. Keep these references out of retrieval and generation. Once results are opened, use these as regression fixtures only.

The suites cover analog electronics, photovoltaic instrumentation, surveillance cameras, precision bearings and pneumatic actuators. Excluded candidates returned HTML or XML (Omron, Phoenix Contact, Hioki, Festo), timed out (Grundfos, Epson) or lacked suitable specification tables (Kyocera, Casio). Human calibration is tracked separately.
