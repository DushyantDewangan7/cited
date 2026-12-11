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
