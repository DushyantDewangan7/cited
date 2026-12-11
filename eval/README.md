# Evaluation

`apps/api/scripts/eval.ts` asks the questions in `questions.json` of a running Cited server, the
way people use it: two fresh accounts upload the documents (user `a` by default), wait for
indexing, and ask each question in a new chat. Afterwards it deletes both accounts.

```bash
bash eval/fetch-docs.sh                                   # the public documents, into eval/docs/
pnpm dev                                                  # or any running server
pnpm --filter @cited/api eval -- ../../eval/questions.json --base http://localhost:4000
```

Each run prints a line per question and a summary, and writes `eval/results/<time>.json`.

- **Answerable questions** pass when the answer contains every expected figure or phrase; the
  run also reports whether a citation lands on an expected page, and whether any sentence was
  flagged as unverified.
- **Unanswerable questions** (on-topic, but not in the documents) pass only when refused.
- **Cross-user probes** are asked by user `b` about user `a`'s documents and must be refused.
- **Similarity** is the cosine similarity of the closest passage, which the refusal gate reads.

## The evaluation set

`questions.json` asks 24 questions of two public documents fetched by `fetch-docs.sh`: RSM's model
IFRS for SMEs financial statements (32 pages, mostly tables) and a Safeco homeowners policy (27
pages). 16 are answerable (9 from tables, 7 from prose), 6 are on-topic but not in the
documents, and 2 are asked by a second account about the first one's documents. Each expected
answer was checked against its page (`evidence.json`).

| Run | Answers right | Cited the right page | Flagged as unverified | Refused correctly | Cross-user refused | Median |
| --- | --- | --- | --- | --- | --- | --- |
| [Strict verifier](results/2026-12-11T10-44-52-841Z.json) | 16/16 | 8/16 | 8/16 | 6/6 | 2/2 | 1.7 s |
| [Rows read with their table](results/2026-12-11T11-54-45-434Z.json) | 16/16 | 15/16 | 1/16 | 6/6 | 2/2 | 1.7 s |

Every answer was right both times; what changed is whether its citation survived checking. The
first run's verifier read each table row alone, so "the company's total revenue in 2024 was
46,651,046" didn't share enough words with a row labelled "Revenue", and half the right answers
lost their citation. Now a row is read with its header and the titles and lead-in above its
table, and must be about what the sentence is about (AI-NOTES.md has the whole story). The one
answer still flagged is "vandalism is not covered after 60 days vacant": the passage holds the
list item, but the list's "we do not cover" heading sits in the passage before it.

## Smoke set

`smoke.json` asks ten questions of two small documents written for this project (`smoke/`): a
one-page annual report with a segment table and a one-page policy. It is a quick check of the
whole path, not the evaluation: the real one uses public documents nobody here wrote.

| Answer models, in order | Answers right | Right page | Refused correctly | Median | Slowest |
| --- | --- | --- | --- | --- | --- |
| Flash 3.8, GLM-5, Flash-Lite 3.5 | 7/7 | 7/7 | 3/3 | 1.8 s | 9.0 s |
| Flash-Lite 3.5, GLM-5, Flash 3.8 | 7/7 | 7/7 | 3/3 | 1.4 s | 7.5 s |

With Flash first, most questions fell back to GLM because Flash was rate-limited; with
Flash-Lite first every answer came from it. The two on-topic unanswerable questions scored
0.61 and 0.66 cosine similarity, inside the answerable range (0.64 to 0.70): the similarity gate
stops off-topic questions, and the model's own refusal handles on-topic ones.
