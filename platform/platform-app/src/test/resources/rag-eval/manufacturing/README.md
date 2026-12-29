# Manufacturing retrieval fixtures

These are synthetic offline evaluation records. Keep each directory in its own empty KB. Document IDs and question IDs are local to each suite. Never index the questions, answer patterns or expected document IDs.

- The root contains the 46 development questions and 28 documents shared with the P0 baseline.
- reviewed contains 40 held-out questions over 28 new documents. Five generated rewrites changed meaning and were replaced with the pre-existing seed questions before reviewing scores.
- transfer contains 24 post-freeze probes over 16 new packaging and sampling records. Question 10 changes the unit from pieces to packs. Preserve the original record for replay and report a separate score excluding it. Do not treat a piece count as a verified pack count.

Document rows are tab-separated ID and text. Question rows contain ID, category, comma-separated required document IDs (a dash indicates missing evidence), a minimum answer pattern, and the question. Patterns are screening checks only. A pass requires all necessary evidence within the first five results, correct attribution, units and conditions, and no contradictory claims. For reviewed question 18 reject inconsistent response times, and for 23 reject a change from pieces to events. Record rejection on answerable questions as failure.

The P1 implementation was frozen in 79a5943bc. These sets are now public regression inputs and should not be reused to claim unseen performance. Prepare new factory and time splits for future releases.
