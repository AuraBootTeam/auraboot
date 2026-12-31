# Independent manufacturing holdouts, P13

The implementation was frozen at bd6effb0f before choosing these publications. Each suite has eight answerable questions and two missing-information controls. For each folder, download the document from sources.tsv as sources/M1.pdf. Run `shasum -a 256 -c freeze.sha256` before ingestion. If a publisher changes a PDF, treat the new version as a separate test.

| Suite | Source PDF pages | Layout |
| --- | --- | --- |
| ultra | 1–2 | ifm ultrasonic sensor with a separate unit column and a warm-up note |
| inductive | 1 | Pepperl+Fuchs proximity switch with wiring diagram, material subscripts and inline symbols |
| inverter | 53 | Schneider Electric drive ratings with multiple header levels and voltage-specific current columns |

Index the full document in an isolated knowledge base. Never send expected values to retrieval, generation or verification. Use the same inputs for both model sizes. Record the raw answer even when an excerpt or refusal would short-circuit a production call. Report excerpt selection, recovery after verification, and the delivered answer independently. Keep the strict joint evidence and answer gate unchanged. The additional semantic metric evaluates answer text in isolation. Its result cannot override a failed evidence check.

The decimal comma in the proximity switch identifier and the extracted symbol spelling are retained. Use new publications for future blind rounds.
