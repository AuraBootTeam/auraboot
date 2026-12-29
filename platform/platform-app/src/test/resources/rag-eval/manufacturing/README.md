# Manufacturing retrieval fixtures

These are synthetic offline evaluation records. Keep each directory in its own empty KB. Document IDs and question IDs are local to each suite. Never index the questions, answer patterns or expected document IDs.

- The root contains the 46 development questions and 28 documents shared with the P0 baseline.
- reviewed contains 40 held-out questions over 28 new documents. Five generated rewrites changed meaning and were replaced with the pre-existing seed questions before reviewing scores.
- transfer contains 24 post-freeze probes over 16 new packaging and sampling records. Question 10 changes the unit from pieces to packs. Preserve the original record for replay and report a separate score excluding it. Do not treat a piece count as a verified pack count.

Document rows are tab-separated ID and text. Question rows contain ID, category, comma-separated required document IDs (a dash indicates missing evidence), a minimum answer pattern, and the question. Patterns are screening checks only. A pass requires all necessary evidence within the first five results, correct attribution, units and conditions, and no contradictory claims. For reviewed question 18 reject inconsistent response times, and for 23 reject a change from pieces to events. Record rejection on answerable questions as failure.

The P1 implementation was frozen in 79a5943bc. These sets are now public regression inputs and should not be reused to claim unseen performance. Prepare new factory and time splits for future releases.

## P2 held-out evaluation

The p2-held-out directory preserves 48 independently sampled synthetic prompts against 32 records, using a fresh random seed before implementation. It was scored after the P2 implementation tree was frozen at 31c431d37. The generator's schema was known to the developer. This suite is now a regression set. Do not treat it as a customer benchmark. Operations, permissions and figures are arbitrary test data and must not be followed.

Evaluate quantities with their units and actions with their original conditions and polarity. Equating an affirmative substring inside a prohibition with a grant is a scoring error. The negative examples include absent codes and absent attributes for existing codes. Refusing a supported question counts as failure. Keep the model-only score separate from excerpts and verified responses.

## P3 structured fixtures

The 48-item p3-held-out suite and 24-item p3-challenge suite are now regression inputs. These synthetic data sets contain arbitrary values and policies. Never use them as operating instructions. The second suite changes identifiers, sheet layouts, wording, condition ordering and version states.

Here docs.tsv is already chunked by DocumentParserService and ChunkingService at 400 characters with 30 overlap. Split at the first tab, split the key at the final underscore into document ID and zero-based chunk index, then JSON-decode the text. Preserve sheet markers, tabs, empty cells, scope headers and blank lines. Index the decoded text exactly once. For each table question check the row identifier, sheet, column and units. For policy questions inspect the full rule including the exception. Count only a refusal with no applicable current evidence as a successful negative. Record first attempts separately from any post-analysis reruns.

## P4 manual-based evaluation

The p4-manuals directory contains independently authored Chinese queries and evidence checks for six public Klipper manuals. These are held out from initial development and are now regression cases. Source text is not bundled. Save each URL in sources.tsv under its original HTML filename and verify the SHA-256 in column three. Run extract.py (Python 3 with BeautifulSoup) in a scratch copy and check the extracted hashes in column four against the committed manifest. Revisions of upstream pages can change the result. Parse each extracted file as Markdown, then chunk at 400 characters with overlap 30. Each row of docs.tsv in the evaluation harness consists of the document key, an underscore and zero-based chunk number, a tab and the JSON string of chunk text.

Run generation even on a direct hit. Report the raw answer on all questions, pre-generation quotes only when selected, and delivered results on all questions. Separate post-validation recovery quotes from pre-generation quotes. Check negation, implicit prerequisites, conflicting statements, truncated answers, and unsupported additions manually. A target manual appearing in the top five does not imply that the right paragraph was found. A dash means that no answer exists in the manuals. A refusal can be correct even when related chunks were retrieved. This differs from the in-product no-hit test. Do not upload answers or checks as context.
