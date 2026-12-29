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
