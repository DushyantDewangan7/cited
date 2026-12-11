# Demo video script

About three minutes of the product, then ninety seconds on the one decision to defend. Record in
a clean browser window at 1440 px or wider, on the live URL.

**Have ready:** the two public documents from `bash eval/fetch-docs.sh` (an annual report full of
tables and a homeowners policy), the two small policy versions in `docs/demo/`, and a second
browser profile for the privacy check.

| Time | Do | Say (short) |
| --- | --- | --- |
| 0:00 | Sign up. | "Anyone can sign up; each account sees only its own documents." |
| 0:10 | Upload the annual report and the policy. Let the status lines run: reading pages, reading page images, indexing. Point at the parse report on the card. | "Each PDF page is triaged. Table pages are read into real tables, and the card says what was read." |
| 0:40 | Select the annual report. Show the summary, topics and suggested questions in the chat. | "For a document you didn't write: what it covers and four questions it answers." |
| 0:50 | Ask for a figure from a table, such as a revenue line for one year. Click the citation chip; the source panel highlights the row. Click "Open page". | "Every sentence is checked against its passage on the server. The quote is the document's own words, and it opens the right page." |
| 1:30 | Ask something the documents don't cover. Show the refusal and the closest passages. | "No close passage, no answer. It shows what it found instead of guessing." |
| 1:50 | Upload `docs/demo/Home policy 2026.pdf` after `Home policy.pdf`. Accept "Upload as new version". Ask "What is the flood deductible?" Then tick "Include older versions" and ask how it changed. | "Answers switch to version 2 the moment it's ready. Older versions are searched only on request, and are marked superseded." |
| 2:30 | Delete the policy. Show the receipt. Ask the deductible question again. Scroll up: the earlier answer now says its document was deleted. | "Delete removes every version, passage, file and cached transcript, and redacts answers that quoted it." |
| 2:55 | In the second browser profile, sign up and ask about the annual report. | "Another account gets nothing: row-level security in the database, tested route by route." |
| 3:05 | Talk over the evaluation summary in the README. | See below. |

**Ninety seconds: why it refuses rather than guesses.** The brief's first and loudest quote is
that a wrong answer is worse than none. So Cited refuses before any model is asked when no
passage is close enough, the model is told to refuse when the passages don't answer, and every
cited sentence is verified on the server. Show the evaluation numbers: unanswerable questions
refused, answerable ones answered with the right page, and the cost of the choice, which is the
answerable questions it refused. Mention the plan's original refusal rule, a threshold on fused
rank scores, which could never fire, and how review caught it.
