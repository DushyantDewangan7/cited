# Cited serverless deployment plan: Vercel + AWS Lambda + S3 + Neon

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Deploy so that an idle app costs nothing: the web app on Vercel (free), the API and the indexing worker on AWS Lambda, files on S3, Postgres on Neon's free tier (sleeps when idle). Local `docker compose up` keeps working unchanged.

**Decided by the user (2026-12-11):** frontend on Vercel; API, worker and files on AWS; database on Neon (Singapore); idle cost about $0.

**Architecture:** One container image (the existing `apps/api/Dockerfile` plus the AWS Lambda Web Adapter extension, inactive outside Lambda) runs as two Lambda functions. `cited-api` serves HTTP through a public function URL in response-streaming mode (SSE answers stream through). `cited-worker` has no URL; the API invokes it asynchronously after an upload, a retry or a poll that finds work, and it drains the job queue. Lambda requests are capped at 6 MB and Vercel functions at 4.5 MB, so files go from the browser straight to a private S3 bucket through a presigned POST, and the API then registers them. The web app's existing `/api/*` route handler proxies to the function URL server-to-server, so cookies stay first-party on the Vercel domain.

**Spec:** `docs/plan/index.html` (Privacy, Uploads), `CLAUDE.md` rules (rule 10 gains one exception: the browser may upload file bytes directly to the bucket with a single-use presigned POST; no cookies, no other cross-site calls).

## Interfaces (binding for every task)

### API configuration (new variables, all optional with local defaults)
| Variable | Meaning | Local default | Lambda value |
| --- | --- | --- | --- |
| `FILE_STORE` | `disk` or `s3` | `disk` | `s3` |
| `S3_BUCKET` | bucket for files and staged uploads | (unset) | `cited-files-<account>-<region>` |
| `WORKER_FUNCTION` | Lambda function to invoke for indexing; unset = in-process worker | (unset) | `cited-worker` (API only) |
| `WORKER_MODE` | `true` enables `POST /internal/events` (queue drain) | `false` | `true` (worker only) |
| `RUN_WORKER` | in-process polling worker | `true` | `false` |
| `DATABASE_URL` | app role, Neon **pooled** host, `sslmode=require` | local | `postgres://app_user:<generated>@<ep>-pooler.<region>.aws.neon.tech/<db>?sslmode=require` |
| `MIGRATION_DATABASE_URL` | owner, Neon **direct** host | local | the owner string Neon shows |
| `APP_ORIGIN` | the web origin | `http://localhost:3000` | `https://<project>.vercel.app` |
| `TRUST_PROXY` | hops to trust | `loopback` | `2` |
| `AWS_REGION` | set by Lambda | — | `ap-south-1` |
| Lambda Web Adapter | `AWS_LWA_PORT=4000`, `AWS_LWA_READINESS_CHECK_PATH=/health`; API: `AWS_LWA_INVOKE_MODE=response_stream`; worker: `AWS_LWA_PASS_THROUGH_PATH=/internal/events` | — | as listed |

### Storage keys
- Files: `files/<userId>/<versionId>` (S3) — same ids as the disk store.
- Staged uploads: `uploads/<userId>/<uploadId>` (uploadId = UUID); lifecycle deletes them after 1 day.

### Upload endpoints (S3 mode)
- `POST /documents/uploads` `{ filename, size }` → `201 { uploadId, url, fields }` (presigned POST, 10-minute expiry, `content-length-range` 1..MAX_UPLOAD_MB). In disk mode → `409 { error: 'direct_upload' }`; the web then posts multipart to `POST /documents` as today. Daily upload limit is checked here too.
- `POST /documents/uploads/:uploadId/complete` `{ filename, documentId? }` → same responses as `POST /documents` (201 `UploadResultDto`, 409 duplicate, 400 unsupported, 404 foreign document). Reads the staged object (only under the caller's own prefix), runs the same checks, writes `files/<userId>/<versionId>`, deletes the staged object, enqueues the job, invokes the worker.

### Worker
- `POST /internal/events` (only when `WORKER_MODE=true`): runs `drainQueue(deps, { deadlineMs })`: `requeueStale`, `queueReindex` once, then claims and processes jobs until none is ready; waits for a queued job whose `run_after` is within 3 minutes; stops claiming when less than 5 minutes remain of the 15-minute Lambda limit. Responds `200 { processed }`.
- `kickWorker()` in the API: async `Invoke` (`InvocationType: 'Event'`) of `WORKER_FUNCTION`; no-op when unset; called after an upload is registered, after a retry, and from `GET /documents` when the caller has a version queued or processing, at most once per 30 s per instance.

### Resources (created by `deploy/aws-serverless/setup.sh`, all named `cited`, region `ap-south-1`)
- SSM SecureString parameters under `/cited-sls/`: `GEMINI_API_KEY`, `GLM_PROXY_URL`, `GLM_PROXY_KEY`, `DATABASE_URL`, `MIGRATION_DATABASE_URL`; String: `APP_ORIGIN`. Typed by the user at prompts; the app role's password is generated and never printed.
- S3 bucket `cited-files-<account>-<region>`: block all public access, SSE-S3, CORS allowing `POST` from `APP_ORIGIN` only, lifecycle (`uploads/` expire after 1 day; abort incomplete multipart uploads after 1 day).
- ECR repository `cited-api` (keep the last 3 images), image built in CloudShell with Docker (x86_64) from the GitHub repo's `main`.
- IAM role `cited-lambda`: basic execution logs, S3 read/write/delete/list on the bucket, `lambda:InvokeFunction` on `cited-worker`.
- Lambda `cited-api` (image, x86_64, 1024 MB, 120 s) with a function URL: auth `NONE`, invoke mode `RESPONSE_STREAM`, resource policy granting `lambda:InvokeFunctionUrl` (condition `lambda:FunctionUrlAuthType=NONE`) and `lambda:InvokeFunction` (condition `lambda:InvokedViaFunctionUrl=true`) to `*`.
- Lambda `cited-worker` (same image, 2048 MB, 900 s), no URL.
- Log groups with 7-day retention; an AWS Budgets alert at $5 a month (credits excluded).
- No VPC, NAT gateway, load balancer, API Gateway or always-on instance: idle cost is S3 and ECR storage only.

## Global Constraints
- All CLAUDE.md rules hold; secrets only in SSM and Lambda environment, never printed, never in the repo.
- Local development and `docker compose up` behave exactly as before (disk store, in-process worker).
- Every new route gets an isolation case: another user's upload id or document id returns 404.

## Review Focus
1. Completing an upload with another user's `uploadId` must be impossible (keys are always built from the caller's own id).
2. A file larger than the limit must be refused by S3 itself (the presigned policy), not only by the browser.
3. A job left `running` by a worker that hit the Lambda time limit must be picked up again without a new upload.
4. The function URL is public: nothing reachable through it may run the queue drain.
5. A cold start must not run migrations concurrently in a way that fails a request (advisory lock).

### Task 1: S3 file store and presigned uploads (API + web)
### Task 2: Worker as a Lambda: queue drain route, worker invocation, image with the web adapter
### Task 3: Deployment scripts: `deploy/aws-serverless/setup.sh`, `update.sh`, `teardown.sh`
### Task 4: Vercel: proxy duration, environment, instructions; README deploy section
### Task 5: Deploy with the user (Neon, Vercel, CloudShell), smoke-test the live URL
