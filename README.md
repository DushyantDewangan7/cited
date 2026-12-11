# Cited

Upload your documents and ask questions in plain language. Every answer quotes the exact passage
it came from, and when your documents don't contain the answer, Cited says so instead of guessing.

- **Live:** https://cited.amplify.app
- **Demo video:** [watch it in the browser](https://cdn.jsdelivr.net/gh/DushyantDewangan7/cited@860d0c2/docs/demo/cited-demo.mp4),
  three and a half minutes from sign-up to account deletion, narrated and captioned. The file is
  [`docs/demo/cited-demo.mp4`](docs/demo/cited-demo.mp4), with
  [subtitles](docs/demo/cited-demo.srt).
- **Design, as approved before any code:** [`docs/plan/index.html`](docs/plan/index.html)
- **Every place the AI was wrong, and what caught it:** [`AI-NOTES.md`](AI-NOTES.md)

## What it does for the six people in the brief

| Who | What Cited does |
| --- | --- |
| P1: "A wrong answer is worse than no answer. Show me where it came from." | Answers only from your passages. The server checks every cited sentence against its passage (every number must be there, most words, same negation; a sentence naming a version must cite that version) and quotes the passage itself, never the model's words. Sentences that fail are shown underlined as unverified. Questions with no close passage are refused before any model is asked. |
| P2: "My documents are private." | Postgres row-level security on every table holding document content; the app's database role can't bypass it. Another user's ids return 404. A test suite tries every route as the wrong user. Document text never reaches the logs. |
| P3: "I upload newer versions. Answers can't come from the old one." | A same-named upload is offered as a new version (or use "Upload new version"). The old version keeps answering until the new one is indexed, then one transaction switches. Older versions are searched only when you tick "Include older versions", and their citations say "superseded". |
| P4: "Long PDFs full of tables." | Each PDF page is triaged. Scanned pages and table pages are read by Gemini into Markdown tables; a table transcript is kept only if each of its rows reproduces a row of the page's own text, figures and label. Tables stay whole in one passage. Each document shows a parse report: pages, passages, tables, transcribed pages, and any page that couldn't be read, with "Read again" when the reading service was busy. |
| P5: "I don't always know what's in them." | Every document gets a short summary, its topics and four questions it answers; one click asks them. |
| P6: "When I delete something, it's gone." | One transaction removes the document, every version, passage, vector, cached transcript and job, and redacts every answer that drew on it. Files are removed next; the worker retries any the storage refuses. You get a receipt. Deleting your account removes everything the same way. |

## Run it

You need Docker, and a Gemini API key from Google AI Studio (the free tier works).

```bash
cp .env.example .env      # set GEMINI_API_KEY; GLM_PROXY_URL and GLM_PROXY_KEY are optional
docker compose up --build # then open http://localhost:3000
```

Without a Gemini key the app still starts: search uses offline hash embeddings, but nothing can
answer, transcribe or summarise until a model key is set.

**Develop:** Node 24 and pnpm 10, then `pnpm install` and `pnpm dev` (Postgres in Docker, API on
:4000, web on :3000). `pnpm test`, `pnpm typecheck` and `pnpm lint` check everything; the API
tests run against a real Postgres.

**Deploy:** serverless, so nothing runs or bills while nobody uses it. The web app is on AWS
Amplify, the API and the indexing worker are AWS Lambda functions, files are in a private S3
bucket, and Postgres is a Neon free-plan project that sleeps when idle; the API, files and
database are in Singapore, the web app in Sydney.
[`deploy/aws-serverless/setup.sh`](deploy/aws-serverless/setup.sh) creates the AWS side from
CloudShell or your own machine, keeps the keys in SSM Parameter Store, and sets a $5 budget
alert; [`README`](deploy/aws-serverless/README.md) has the steps. Idle, it costs a few cents a
month for the stored image and files. ([`deploy/aws`](deploy/aws) is the earlier single-server
version, about $15-20 a month whether used or not.)

## How it works

```
browser ──► Next.js (same origin, /api proxied) ──► Express API ──► Postgres 17 + pgvector
                                                       │   ▲            (row-level security)
                                                       ▼   │
                                              ingest worker (jobs table, SKIP LOCKED)
                                                       │
                              Gemini: embeddings, page transcription, answers, overviews
                              GLM (through a LiteLLM proxy): answer fallback
```

**Upload.** The file is stored privately (never a public URL) and a job is queued. The worker
reads the text: PDF with positions through pdf.js, Word through mammoth (tables kept), text and
Markdown as they are. PDF pages that are scans (almost no text, a page-sized image) or tables
(aligned cells full of figures) are cut out with pdf-lib and transcribed by Gemini, scans first
and densest tables next, up to 40 pages per document. Text is chunked to about 700 tokens with
overlap; tables are never split across passages unless huge, and then repeat their header. Each
passage keeps its page and section heading. Passages are embedded with `gemini-embedding-001` at
1536 dimensions. One transaction then makes this version the document's current one, and a
background model writes the overview.

**Ask.** A follow-up is first rewritten into a standalone question. Search runs in one SQL query
over your current versions: the 50 nearest passages by vector, the 50 best by keywords (an OR of
the question's words), merged by reciprocal rank. If no passage is similar enough (cosine
similarity), Cited refuses without calling a model. Otherwise the model gets the passages as
numbered, tagged blocks it is told never to take instructions from, and writes the answer with
[n] markers. The answer streams to you; when it ends, the server verifies each marker and keeps
only citations the passage supports, with the quote taken from the passage. You can stop an
answer partway; an answer that stops (you pressed Stop, the model went quiet for 30 seconds,
the connection dropped) keeps what was shown, verified the same way and marked incomplete.

**Models.** Answers try Gemini 3.5 Flash-Lite, then GLM-5, then Gemini 3.8 Flash. A model is
skipped if it errors, is rate-limited or sends nothing within 15 seconds, but never once an
answer has started: no answer is ever stitched from two models. Flash-Lite leads because on the
smoke set it matched Flash's accuracy at a median 1.4 seconds instead of 1.8, without falling
back to GLM (`eval/results/`). Transcription uses Flash-Lite
then Flash; rewriting follow-ups and writing overviews use Flash-Lite then GLM.

## How well it works

On 24 questions about two public documents nobody here wrote, a 32-page set of financial
statements and a 27-page homeowners policy, all 16 answerable questions were answered correctly.
15 kept a citation on the right page, and 1 was flagged as unverified. All 6 questions the
documents don't answer were refused, and so were both questions a second account asked about
the first account's documents. Median time to answer: 1.7 s. The questions, the evidence page
for each answer, and every run are in [`eval/`](eval/README.md).

## Decisions and trade-offs

- **Postgres does everything.** Vectors (pgvector), keyword search, the job queue, row-level
  security, and the transactions that make version switches and deletes atomic. No vector
  database or Redis to keep consistent. Search is exact over one user's passages, which is fast
  at this size; an HNSW index with iterative scans is the next step at scale.
- **The server checks citations; the model doesn't get the last word.** Checks are lexical:
  numbers, words, negation and direction must match, and a table figure must sit in the column of
  the year the answer gives it. A table row is read with its header, its table's title and the
  section it sits in, and a list item with the sentence that introduces it. A paraphrase that
  changes meaning without changing those can still slip through, for example a decrease shown in
  parentheses described as an increase. Some correct sentences get flagged. Flagged sentences are
  shown as unverified, never hidden.
- **Refuse early, on similarity.** Reciprocal-rank scores only order results: the top one is
  always between 1/61 and 2/61, so they can't tell answerable from unanswerable. The gate reads
  cosine similarity instead. The model can still refuse when the passages don't answer.
- **Gemini and GLM instead of Claude or OpenAI.** Those were the keys available, and the Gemini
  free tier keeps the running cost at zero. The chain falls back between them before the first
  word only.
- **Transcribe only the pages that need it.** Reading every page with a model is slow and uses
  quota; extracted text is exact where it exists. The cap (40 pages) keeps one document from
  using the day's free quota; pages past it are listed as not read.
- **Versions by name, plus an explicit action.** Matching ignores case, punctuation and trailing
  version marks ("v2", "2026", "(1)", "final"), and always asks before treating an upload as a
  new version.
- **Daily limits per account.** 30 uploads and 200 questions in any 24 hours, so one account
  can't use up the shared free model quota everyone's answers depend on.
- **Serverless, so an idle demo costs nothing.** Lambda runs only per request and Neon sleeps
  after five idle minutes. The price: the first request after a quiet spell takes a second or
  three longer, and Amplify stops server code after 60 seconds, so the rare answer still
  streaming then is cut off (what was written is kept, marked as stopped). Files go from the
  browser straight to S3 with one-time upload tickets, because requests through Amplify and
  Lambda carry at most 6 MB. The API's address is public, but it answers only the web app,
  which sends a shared secret.

## What isn't built, and why

- **Images, slides and spreadsheets** (JPG, PPTX, XLSX). The brief named documents; scanned PDFs
  are covered, loose images are not.
- **Agentic multi-step search or text-to-SQL over tables.** Slower, and harder to make refuse
  reliably. Tables are answered from their transcribed Markdown instead.
- **Sharing documents between accounts, teams, single sign-on.** Every document belongs to one
  account; that keeps the privacy model simple to verify.
- **OCR without a model.** Scans are read by Gemini; with no key, scanned pages stay unreadable
  and are listed as such.

## Biggest risks

- **Document text goes to Google, and on the free tier Google may use it to improve its
  products.** The free tier was chosen to keep costs at zero; anything confidential needs the
  paid tier (no training on your data) or a self-hosted model. GLM answers pass through a
  LiteLLM proxy, a further processor. The upload screen says where text goes.
- **A transcription can misread a scan.** A scanned page has no text layer to check figures
  against; transcribed pages are counted in the parse report, and every citation links to the
  page so it can be checked.
- **"Deleted" has limits.** Gone from the app, the live database and disk at once; database
  backups (if you add them) and the model providers' retention keep copies for their window.
- **Free-plan database.** Neon's free plan keeps only a short restore window, and S3 holds the
  files. Fine for a demo; production needs a paid plan with longer point-in-time recovery.
- **Free-tier limits.** Rate limits slow answers down (the chain moves to the next model) and a
  used-up daily quota stops transcription until the next day.

## How AI was used

Built with Claude Code (Claude Opus 5.5). A first plan written with AI was reviewed against the
brief before any code, and the review changed nine things. Then: an approved design
([`docs/plan/index.html`](docs/plan/index.html)), written implementation plans
([`docs/superpowers/plans/`](docs/superpowers/plans/)), test-first execution, and a review of
each milestone by a fresh model with no stake in the code. The rules every change follows are in
[`CLAUDE.md`](CLAUDE.md).

**One place the AI was wrong.** Its starting plan said: "if the fused top score is below a
threshold, refuse." The fused score was reciprocal rank fusion, `sum(1 / (60 + rank))`. That
looks like a relevance score, and thresholding retrieval scores is a common way to abstain. But
the top result always scores between 1/61 and 2/61 whether or not your documents contain the
answer, so the refusal rule could never fire, and P1's "a wrong answer is worse than none" would
have failed silently. Working through the formula while reviewing the plan caught it. The gate
now reads cosine similarity, and CLAUDE.md rule 5 says never to threshold on fused scores.
[`AI-NOTES.md`](AI-NOTES.md) lists every other miss and what caught it.
