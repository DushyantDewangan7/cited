# AI notes

Where AI output was wrong, why it looked right, what caught it, and what changed so it doesn't
happen again. Newest first. The best entry becomes the README's "where the AI was wrong" section.

## 2026-12-11: the starting plan, reviewed before any code

The build started from an AI-written plan. Reviewing it against the brief before writing code
caught these. Each became a rule in `CLAUDE.md`.

### The refusal rule could never fire

- **What the AI produced:** "If the fused top score is below threshold, return 'I couldn't find
  this in your documents'", where the fused score is reciprocal rank fusion (RRF, k=60).
- **Why it looked right:** thresholding a retrieval score is a common way to abstain, and "fused
  score" reads like a relevance score.
- **What caught it:** working the formula. RRF is `sum(1 / (60 + rank))`, so the top hit always
  scores between 1/61 and 2/61, whether the question is answerable or not. No threshold separates
  the two. To be shown with real numbers in the M7 evaluation.
- **What changed:** the gate reads the best cosine similarity, an absolute score; Claude can also
  refuse; uncited sentences are flagged. CLAUDE.md rule 5.

### Keyword search required every word

- **What the AI produced:** `plainto_tsquery('english', $question)` for the keyword half.
- **Why it looked right:** it is the textbook Postgres full-text call.
- **What caught it:** it ANDs every non-stop word, so a natural question matches almost no chunk
  and the keyword half silently returns nothing.
- **What changed:** an OR of the question's lexemes, ranked with `ts_rank_cd`. CLAUDE.md rule 6.

### A shared parse cache leaked across users

- **What the AI produced:** "cache by sha256(page bytes) so re-uploads and retries are free."
- **Why it looked right:** content-addressed caches are a standard cost saver.
- **What caught it:** the privacy quote ("or anything taken from them"): a second user uploading
  the same file gets a faster, free parse, which reveals someone else has it.
- **What changed:** every cache key includes the user id. CLAUDE.md rule 4.

### The schedule ran past the deadline

- **What the AI produced:** a 48-hour plan whose "Day 3 morning" held the README, AI notes, demo
  video and final QA.
- **Why it looked right:** it priced in two sleeps and breaks, which sounds careful.
- **What caught it:** pinning it to the clock. Read at 01:00 Friday, the brief is due about 01:00
  Sunday; Day 3 morning is Sunday 08:00 to 14:00.
- **What changed:** Claude builds through the first night; submission is planned for Saturday.

### Also corrected in review

- Web on Vercel and API on Railway makes the session cookie third-party, which Safari and private
  windows drop. The browser now talks only to the web origin. CLAUDE.md rule 10.
- An HNSW index filtered by user returns fewer than k rows for small tenants (pgvector filters
  after the index scan). v1 uses exact search over the user's own rows.

## 2026-12-11: smaller slips caught by tests during the build

- **`cookie` v2 API.** The AI wrote `import { parse } from 'cookie'`, the long-standing API. The
  installed v2 renamed it `parseCookie`. The test run came before typecheck: the import resolved
  to `undefined` under the test transform, the sign-out test returned 500, and the logged error
  named the call. Lesson: after installing a dependency, check its current exports rather than
  writing from memory.
- **Drizzle wraps driver errors.** A test expected the row-level-security message on the thrown
  error; Drizzle 0.45 puts Postgres' message on `error.cause`. The behaviour was right, the test's
  reading of it was wrong; the test now asserts on the cause.
- **Error logs would have carried document text.** The AI's error handler logged the first 200
  characters of `err.message`, with a comment claiming that was safe because "pg error details
  can carry parameter values". It looked careful. But Drizzle wraps driver errors as
  `Failed query: <sql>\nparams: <values>`, and for a chunk insert the values are the document's
  text. No test covered it; a live upload on the dev server failed (a missing migration), and the
  log line printed the query. Fixed with `describeError()`, which keeps only the database's own
  code and message, plus a test that fails if a parameter value reaches the log. CLAUDE.md
  rule 3 now names this case.

## 2026-12-11: thin-slice checkpoint (end of M3), live on Gemini and GLM

Generated test report: a prose page and a segment-results table drawn as positioned columns.

| Question | Result before fixes | After |
| --- | --- | --- |
| What drove revenue growth, and what dividend is proposed? | Correct, both claims cited (Gemini 3.8 Flash); quote cut at a PDF line break: "...which now makes up" | Quote is the whole sentence |
| What was Online segment revenue in 2025 and 2024? | Correct figures (4,320 / 2,960), but the citation quoted the header row "Segment 2025 2024 Change" | Quotes the row "Online 4,320 2,960 46%" |
| Who won the football world cup in 2022? | Refused by the similarity gate, no model call | Same |

- **Quotes cut at line ends.** The verifier split passages on every newline; PDF text breaks
  sentences at each visual line. Prose lines now join when the line is long (8+ words) without
  closing punctuation; short lines (titles) and figure-heavy lines (table rows) stay separate.
  The first version of the fix glued a title onto the next sentence; a test caught it.
- **Header row quoted instead of the data row.** Years in the question ("2025", "2024") matched
  the header as strongly as the real figures matched the row. Years now weigh less than other
  numbers. The first test written for this passed by accident (its sentence lacked the word
  "segment" that caused the tie); it was rewritten with the model's exact sentence and failed.
- **Gemini free tier is slow and uneven:** 0.5 s (3.5 Flash-Lite) to 8.5 s (3.8 Flash) to an
  intermittent error; GLM-5 answered in about 2 s. The fallback chain handled every case.
- **Tables:** this table extracted cleanly as text rows, so the parse report says 0 tables
  (they aren't markdown tables yet). Merged cells, multi-line cells and scans need M5.

## 2026-12-11: M5-M6, versions and delete, checked live

- **Comparisons across versions were flagged as unbacked.** The AI's verifier checked each cited
  passage on its own: a passage had to hold every number in the sentence. With "Include older
  versions" on, GLM answered "the flood deductible was 2,500 per claim [in the older version],
  whereas the newer version states it is 5,000 per claim" and cited both versions. Each passage
  held only one of the two figures, so the correct answer was underlined as unverified. Worse,
  the AI had just told the model to say when a fact comes from an older version, and the
  verifier counted those attribution words ("according", "version", "whereas") against the
  claim. The unit tests passed because every test sentence cited one passage. A browser check of
  the new version flow caught it. Now a sentence with two or more figures can be backed by its
  cited passages together, if each kept passage supplies a quoted sentence holding one of the
  figures and no figure is missing from all of them; attribution words no longer count. A test
  with a figure that no cited passage contains still flags the sentence.
- **That fix verified wrong comparisons.** Pooling the cited passages checked that every figure
  was in one of them, not that the figures belonged together. A review reproduced three wrong
  sentences that passed: swapped figures ("in the older version ... 5,000 per claim, whereas the
  newer version sets it at 2,500 [1][2]", when the older passage says 2,500); figures from
  different documents ("In 2019 the flood deductible was 2,500 per claim [1][2]", the year from a
  lease, the amount from the policy); and a current figure credited to the older version with a
  single citation, since nothing compared the version a sentence names with the passage's, and
  "older" and "version" no longer even counted against the overlap. It looked right because the
  one test of a figure no passage holds still flagged. Now every citation must back its sentence
  on its own; a sentence that names a version ("the older version", "version 2") is backed only
  by a passage from that version; and the prompt asks for one sentence per version, each citing
  its own passage.
- **That version check misread documents, and a citation still pooled a passage's sentences.**
  The fix compared any "older version", "version 2" or "v2" in a sentence with the passage's
  upload record. Independent testers showed it flagged correct sentences that copy the
  document's own words ("Version 3 adds single sign-on", "the previous version of the API",
  "Internet Protocol version 6"), and still verified wrong ones worded differently
  ("Previously, ...", "is currently ...", "the most recent version", "version one"). They also
  found older gaps: a citation held if the sentence's figures and words appeared anywhere in the
  passage, so a figure from one sentence passed with a subject from another ("the flood
  deductible is 10,000" from "the theft limit is 10,000"), as did a figure from the wrong table
  column, a negation matched by an unrelated sentence, "refundable" against "non-refundable",
  and "over" against "under". It looked right because every test passage stated one fact and
  none used version words of its own. Now one passage sentence (or table row, read with its
  header) must be the best match, hold every figure, agree on negation and direction, and hold
  most of the words. An older version or a version number the passage itself names counts as
  what it says. A superseded passage backs only a sentence that puts its fact in the past. A
  sentence that joins two statements is checked one clause at a time. The cost: a sentence that
  merges two passage sentences without a comma or a marker is now flagged, so the prompt asks
  for one fact per sentence. Still not caught: one wrong noun among matching words ("windstorm"
  for "flood", "employer" for "employee"), or a past-tense sentence citing the current passage.
- **"Typecheck passes" was based on output that silent mode hid.** The AI ran
  `pnpm -s typecheck`, saw nothing, and reported the types clean. In pnpm, `-s` on a recursive
  script hides the child processes' output, so a failing `tsc` printed nothing at all. It was
  failing: a component used a variable before declaring it, which would have thrown when the page
  rendered. Biome's lint caught that bug a few minutes later; a later check of why a script
  wasn't type-checked showed that `tsc` does report the error. Checks now run without `-s` and are
  read for their "Done" lines and exit code, not for silence.
- **Numbered names were offered as versions of each other.** The AI's version matcher dropped any
  trailing number from a file name as an edition mark (`\d+` in the list beside `v\d+`, `copy`
  and `final`). "Chapter 1" and "Chapter 2", or "Invoice 104" and "Invoice 105", read as one
  document, and the upload dialog offered the new file as a version of the old one, which takes
  the old one out of answers. It looked right because every number in its tests was an edition:
  "policy (2)", "Policy 2025", "Policy-2026-01-15". The fresh-model review of M5-M6 caught it
  by working the rule through numbered series. Now only real marks are stripped: v2, version 3, rev, copy 2, final and the like,
  years, dates, and copy counters such as " (1)". Counters and dates are read on the raw name,
  because without its punctuation "Report (1)" looks like "Chapter 1". A bare number stays part
  of the name, and the tests now include numbered series.
- **The fix for numbered names dropped real dates and missed other marks.** Rewriting the matcher
  above, the AI listed the marks it could think of, and every test case was one it had thought
  of, so the tests passed. Independent testers working through real naming conventions caught
  it. The old catch-all number rule had matched school and fiscal years ("Handbook 2024-25"),
  two-digit years ("15.01.26") and dates with no separators ("20250301"); the list dropped them.
  It also missed marks at the start ("2025 Benefits Guide", "Copy of"), "v.2", "Ver.2", "Rev A",
  "Revision 2" and "11th Edition". And the note above that a bare number stays part of the name
  was not true: "Notice 2024-05" still read as May 2024, and "Invoice #2001" as a year. Now
  those marks are stripped, a range counts only when its second year follows the first, and a
  number after "#" or "No." is never a year. A year and month alone stays in the name, because
  it numbers documents as often as it dates them, so "Statement 2025-03" and "2025-04" are no
  longer offered as versions. A four-digit number from 1900 to 2099 still reads as a year: the
  name can't tell "Invoice 2001" from "Policy 2026", and a test now says so.

## 2026-12-11: the M5-M6 review, by a fresh model with probe tests

A separate model with no stake in the code reviewed M5-M6 and reproduced each finding with a
probe test before reporting it. What it caught in the AI's work, and what changed:

- **A stamped scan went "ready" as stamps when the reader was busy.** The AI requeued a scan only
  when the document produced no passages at all. A scan with "CONFIDENTIAL 3" on each page has
  enough text for that test to pass, so its stamps were indexed and the version went ready, with
  no way to read it again. Now a scanned page the service was too busy for is retried, then
  listed as not read with "Read again"; a stamp is never indexed as a scanned page.
- **The figures check passed misread and swapped figures.** It searched for each transcript
  figure as a substring of the page's text with spaces removed, so "21" passed inside "1,210",
  and rows whose figures were swapped between labels passed too. Now each transcript row must
  reproduce one line of the page, figures in order and label.
- **Delete didn't stop a running ingest.** The heartbeat ignored that its job row had gone, so a
  document deleted mid-transcription kept going to Gemini after the receipt. The heartbeat now
  stops the run.
- **Comparisons verified swapped figures.** The joint-citation fix logged above let a sentence
  citing two versions pass with the figures swapped between them. It was removed; a sentence
  naming a version must cite that version.
- **Found while fixing these (not by the review):** re-indexing a version silently deleted every
  citation to it, because `citations.chunk_id` was `on delete cascade` even though the DTO says
  the passage becomes null. Caught while writing the "read again" test, which re-indexes a
  version that past answers cite.

## 2026-12-11: the first real eval run, against the AI's own strict verifier

The AI tightened the citation verifier in a workflow of its own: one passage sentence must back
each claim, with figures, negation, direction and table columns agreeing. It passed all 92 of
the AI's tests. The first run of the eval set (two public documents: a model set of financial
statements and a homeowners policy) showed the tests had only ever fed it tidy sentences:

- **Half the correct answers were flagged.** 8 of 16 answers were right and still underlined as
  unverified, with no citation. Replaying three captured runs (the raw model text and the exact
  passages) through the verifier put each one down to a cause:
  - a table row was read alone, so "the company's total revenue" had too few words in common
    with a row labelled "Revenue";
  - the lead-in sentence above a table ("The aggregate compensation ... is set out below:")
    outscored the row holding the figure;
  - in text read from the PDF, the year header was lost across its "CU CU" line and the blank
    line before the rows;
  - the "contradicted elsewhere" rule fired on a heading ("POLICY DEFINITIONS") and on any
    sentence sharing the running word "policy";
  - "No action shall be brought unless it is started within one year" counted as negative
    against "you must start the action within one year".
- **Every refusal showed flagged sentences.** The prompt asked for a note on what the passages
  do contain after the refusal; such notes can't be backed by a quote, so they were always
  flagged. A refusal is now only the refusal sentence, with the closest passages under it.
- **It also let one wrong answer through that its tests missed:** "Total assets were 12,000",
  read off a "Total current assets" row.

Now a row is read with its header, its table's titles and lead-in, and must be about what the
claim is about. Words that only frame a figure are ignored. Periods keep their units, so "one
month" isn't "one year". Across the same 48 captured answers:

| | Before | After |
|---|---|---|
| Answers with a flagged sentence | 24 | 3 |
| Answers keeping a citation | 28 | 45 |
| Refusals showing flagged sentences | 17/17 | 0/17 |

The 3 still flagged are one list item ("vandalism ... if the dwelling has been vacant for more
than 60 consecutive days"). Its "we do not cover" lead-in sits in an earlier passage, so no
quote in the cited passage says "not covered".

## 2026-12-11: the serverless review, before the first deploy

Four fresh reviewers each read the AI's serverless change through one lens: security, cost,
correctness, operations. A skeptic re-checked every serious finding. What they caught before any
of it ran on AWS:

- **The API would have gone down on its second cold start.** Every Lambda start ran the
  migrations as Neon's owner, and they re-ran `ALTER ROLE app_user ... NOSUPERUSER`. Postgres
  lets only a superuser name that attribute, and Neon's owner isn't one. The tests always
  migrated as the `postgres` superuser, so they never saw it. Now the attributes are set only
  when the role is created and checked on every run after, with a test that migrates twice as a
  non-superuser owner. Migrations also run once per deploy, and the owner's credentials are no
  longer in the functions at all.
- **A warm Lambda would crash after Neon slept.** Neon closes idle connections after five
  minutes, and the pool had no `error` listener, so Node exited. It now logs and drops the dead
  connection, and the first query after a sleep retries once, only when nothing has run on
  that connection yet.
- **The rate limit on sign-in was per instance, and anyone could choose their own address.**
  Counts lived in each Lambda's memory, and a direct call to the public function URL set its own
  `X-Forwarded-For`. Now the count is in Postgres, and the API answers only the web app's
  proxy, which sends a secret. A test sends 21 sign-ins split across two app instances.
- **"Single-use" upload tickets weren't.** S3 doesn't track a POST policy's use, so a ticket
  could upload twice. The daily limit was only checked when a ticket was issued, so tickets
  could be gathered past it. Tickets are now rows used once, and the limit counts them, so
  deleting a document no longer gives its upload back.
- **A refused file delete was never retried on Lambda.** The retrying sweep ran only in the local
  worker's timer, and an S3 batch delete reports refused keys inside a 200 response that the
  code didn't read. The Lambda worker now sweeps first on every run, a delete that left files
  behind starts it, and refused keys fail the removal so the record stays for the retry.

## 2026-12-11: an adversarial review of the AI's table fix

The table fix above passed its tests and the eval. Then four fresh reviewers tried to break it,
each from one side: tables, prose, answers it might still flag, and odd passage shapes. They
used the real eval passages, and a skeptic re-ran each finding. All 32 findings held up. The
worst was one the fix itself had made:

- **A row took its year from the statement's title.** A statement of changes in equity stacks
  2023 above 2024 under the single title "For the year ended 31 December 2024". The fix let every
  row borrow figures from its title, so the 2023 block's row backed "the company paid 1,761,678 in
  dividends during 2024". A title now gives a row its words and dates, never its year; a row's
  year comes from its header or from the balance row ("Balance at 1 January 2024") above it.
- **A year stated once didn't reach the rest of the answer.** "In 2024, revenue was X, and profit
  was Y" checked Y against no year, so the 2023 column passed. The same was true of list items
  under "For 2024:" and of a sentence after one that named the year. Each now carries the year
  it was given in.
- **Columns were miscounted.** A separate "$" in a plain-text row, a header of dates, two groups
  of years over shares and CU, and named columns ("Retained profits") all let the wrong column
  through.
- **Words that change the meaning were ignored.** The checks missed current against non-current,
  an unlabelled subtotal read as any line item, and "at least" against "no more than". They also
  missed "a month" against "one year", "forty-five" read as five, coverage letters, "other
  than", and the curly apostrophe in "won’t".
- **Exclusion lists were read without their lead-in.** "Vandalism ... remains covered" passed on
  an item from a "We do not cover" list. A list item is now read with the sentence that
  introduces it, and an item whose lead-in isn't in the passage backs no claim about cover.

25 regression tests pin these down. Over the 48 captured answers, the same 3 are flagged as
before, and 46 keep a citation. Still open, and written down as limits: signs in parentheses (a
decrease written as an increase), a comparative year inside a row's label, column groups in
plain text, and section numbers.

## 2026-12-11: the first test on the live site

A test run on the deployed app (a throwaway account, two small documents, three questions)
caught two things no local test had:

- **The prompt's own example leaked into an answer.** Asked "What is the flood deductible?" of a
  single policy, Flash-Lite answered "The older version sets the flood deductible at 2,500 per
  claim". The answer prompt's example of comparing versions was, word for word, "The older version
  set the flood deductible at 2,500 per claim", and the AI had written it, using the same figure
  as its own test policy. The checker flagged the sentence, since no superseded passage backs
  "older version", so nothing wrong was shown as verified. The example is now a shape with
  placeholders, and the prompt says to call a passage older only when it is marked superseded.
- **A right answer lost its citation.** "Online revenue in 2025 was 4,320" was flagged, because
  its table ("Segment results") names no line item, and the checker's new rule wanted "revenue"
  in the table. A table that names no line item now takes it from the rest of its passage.

## 2026-12-11: recording the demo video

Recording the walkthrough on a local build (a throwaway account, the two eval PDFs and a one-page
policy in two versions, deleted afterwards) showed three things no test had:

- **Overviews were dropped while documents were being read.** Neither PDF got its summary and
  suggested questions. The overview runs on the helper models with the 15-second first-token
  limit meant for a person waiting on an answer, and while the worker was reading the annual
  report's page images, Flash-Lite and GLM each passed 15 seconds, so the overview was skipped.
  On an idle machine the same prompt starts in 2.6 s on Flash-Lite and 4.5 s on GLM, and the
  one-page policy uploaded next got its overview at once. Caught by the missing overview, the
  API's `overview_skipped` log events, and a timing probe. Fixed the next day; see below.
- **List answers show their dashes.** When the model answers in list form, the chat shows the raw
  "- " at the start of each line ("- Safeco may cancel ..."). The checker reads list lines; the
  answer view doesn't draw them as a list. Fixed the next day.
- **The new-version prompt reads oddly when the names match:** "Brightwater leave policy.md has a
  name like Brightwater leave policy.md". Fixed the next day.

## 2026-12-12: fixing what the demo showed, and what review found in the fix

The fixes: an overview now has its own model chain with 45 seconds to start, a second try after
a 20-second pause, and the document list says when one is still coming (`overviewPending`), so
the page keeps checking for it. Answers are laid out as paragraphs and real lists. The version
prompt says "You already have a document named ..." when the names match.

Two things were caught before review:

- **The pending check compared the wrong columns.** Drizzle leaves columns bare in a select
  list, so `exists (select 1 from jobs where version_id = id)` compared a job's version with the
  job's own id and was always false. The test that holds an overview open while the page asks
  about it failed; the columns are now written out with their tables.
- **Python wrote Windows line endings** into every file it edited. Git's warning caught it
  before the first commit.

A review from five angles (65 agents, each finding checked by three skeptics) confirmed 18
findings in the first version of the fix. The ones that mattered:

- **The second try could send a deleted document to the models.** The pipeline checked that the
  document still existed once, before the first try. A document deleted during the first try's
  wait went to Gemini again on the second. The describer now asks before every try, and a test
  deletes a document between the two tries and expects no second request.
- **The second try could never reach a rate-limited model.** The pause was 15 seconds and the
  chain benches a model that answered 429 for 60, so a Gemini-only setup failed exactly as before.
  The overview chain now benches a model only until the second try.
- **A Lambda run could be killed mid-overview,** leaving its job "running" and the page asking
  every two seconds without end. A run's overview now stops by minute 14 of Lambda's 15, and the
  page stops waiting five minutes after a version is ready, whatever the API says.
- **Numbered answers collapsed when they finished streaming.** The sentence splitter cut "1." off
  as a sentence of its own, so the finished answer showed raw numbers, flagged as unverified,
  where the streaming one had shown a list. The splitter keeps a list line's "1." with it now.
- **The prompt's wording was wrong in three ways:** it flashed "undefined has a name like
  undefined" while closing, named the title when the match was a newer version's file name, and
  its "it" pointed at the old document.
