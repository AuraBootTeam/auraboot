# P12 manufacturing holdouts

Product revision af5d18419 preceded vendor selection. Each folder represents a separate knowledge base. Fetch the original PDF listed in sources.tsv into sources/M1.pdf and run `shasum -a 256 -c freeze.sha256` in the folder. An updated PDF requires a distinct evaluation. The files contain no vendor PDFs.

| Folder | Source pages (PDF index starting at 1) | Layout |
| --- | --- | --- |
| pressure | 4–5 | Grouped specifications with two response conditions, common ratings and a separate materials table |
| scope | 16, 26–27 | Shared and per-model columns, ordering rows and accessories |
| survey | 111–112 | Battery specification spanning a page break, with voltage-dependent charging times |

Each set has eight answerable cases and two requests for information absent from that publication. The latter are commercial questions and do not cover every kind of missing evidence. Only the PDF goes into the index. Keep labels out of generation and retrieval. Run hybrid and keyword independently. Save the model output before applying excerpt selection and verification. Count a strict success only when both retrieved evidence and the delivered response match the required relation. Count blocked or declined answerable cases separately. The original gate needs at least 22 of 24 correct relations and at most one false refusal per model and retrieval mode. This small sample supports a regression check only. Once inspected, reuse these cases for regression and select new vendors for the next blind round.
