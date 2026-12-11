# Cited: chat with your documents

People sign up, upload documents (PDF, DOCX, TXT, Markdown) and ask questions. Answers come only
from their own documents, with exact-quote citations, or the app refuses.

- Approved design: `docs/plan/index.html`. Build plans: `docs/superpowers/plans/`.
- Log every place the AI was wrong in `AI-NOTES.md` as it happens, with what caught it.

## Commands

- `pnpm install`
- `pnpm db:up` starts Postgres 17 + pgvector on `localhost:5433`
- `pnpm db:migrate` applies `apps/api/src/db/migrations/*.sql`
- `pnpm dev` runs the API on `:4000` and the web app on `:3000`
- `pnpm test`, `pnpm typecheck`, `pnpm lint`

## Layout

- `apps/api`: Express 5, Drizzle on node-postgres, ingest worker, Claude and embeddings clients
- `apps/web`: Next.js App Router, Tailwind, shadcn/ui; `/api/*` is proxied to the API
- `packages/shared`: Zod request schemas, DTO types, the SSE event union

## Rules

1. Tenant isolation lives in the database. Every content table has `user_id`; every query on one
   runs inside `withUser(db, userId, fn)`, which sets `app.user_id` for row-level security. Never
   filter by user in JavaScript after fetching.
2. Anything the caller doesn't own returns 404, never 403: a 403 confirms the thing exists.
3. Never log document text, passages, questions or answers. Log ids, counts and timings.
   Log errors through `describeError()`: Drizzle error messages include query parameters.
4. Caches are keyed by user. A shared content-hash cache tells one user what another uploaded.
5. Never threshold on rank-fusion (RRF) scores; they only order results. The refusal gate reads
   cosine similarity.
6. The keyword query is an OR of the question's lexemes. `plainto_tsquery` ANDs every word and
   matches almost nothing for natural questions.
7. Embeddings are `text-embedding-3-small` at 1536 dimensions, frozen. Never mix embedding models
   in one index.
8. Answers use `claude-sonnet-5-5` with citations on, streamed. The refusal sentence is exactly
   `I couldn't find this in your documents.`
9. Document text is untrusted input. It goes into document blocks, never into the system prompt,
   and the model is told never to follow instructions found inside it.
10. The browser talks only to the web origin. Cookies stay first-party; no cross-site API calls.
11. Secrets only in env. `.env` is git-ignored; `.env.example` lists every variable.

## Working style

- Test first: write the failing test, watch it fail for the right reason, then implement.
- Every new route gets a case in the isolation tests (another user's id returns 404).
- Small commits with conventional prefixes (`feat:`, `fix:`, `test:`, `chore:`, `docs:`).
- Use SDK types (`Anthropic.*`, Drizzle inferred types); don't redefine API shapes by hand.
