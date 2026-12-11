# Cited

Upload your documents and ask questions in plain language. Every answer quotes its sources, and
when your documents don't contain the answer, Cited says so instead of guessing.

This README is completed at the end of the build (how to run it, how it works, decisions and
trade-offs, what was left out, risks). The approved design is in `docs/plan/index.html`.

## Run it locally

Requirements: Node 24, pnpm 10, Docker.

```bash
cp .env.example .env    # add GEMINI_API_KEY (optional: GLM_PROXY_URL and GLM_PROXY_KEY)
pnpm install
pnpm dev                # Postgres in Docker, API on :4000, web on :3000
```
