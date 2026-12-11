# Serverless deployment: Amplify, AWS Lambda, S3, Neon

An idle Cited costs next to nothing: no server runs between requests. The API, its files and the
database sit in Singapore (ap-southeast-1), so the API's queries never leave the region; the web
app runs on Amplify in Sydney. Live at https://cited.amplify.app.

| Part | Where | Idle cost |
| --- | --- | --- |
| Web app (Next.js) | AWS Amplify, Basic plan; its server code proxies `/api/*` to the API | free |
| API | AWS Lambda `cited-api`, public HTTPS function URL, response streaming; answers only the web app, which sends a secret | none |
| Indexing worker | AWS Lambda `cited-worker`, started by the API when there is work | none |
| Documents | private S3 bucket; the browser uploads with one-time links | a few cents per GB |
| Image | ECR repository `cited-api`, last 3 images | a few cents |
| Database | Neon free plan (Postgres, pgvector), Singapore; sleeps after 5 idle minutes | free |

The first request after a quiet spell is slower (about 1-3 s) while Lambda and Neon wake up.
A budget alert emails you at 80% of 5 USD a month.

## One-time setup

1. **Neon:** create a project (region AWS Asia Pacific (Singapore)). Put its connection string in
   the repo's `.env` as `NEON_CONN` (or `NEON_DATABASE_URL`), or have it ready to paste.
2. **API:** in AWS CloudShell, or on your own machine with Docker, Python 3 and the AWS CLI v2
   signed in with `aws login` (Git Bash works on Windows), run:
   ```bash
   git clone https://github.com/DushyantDewangan7/cited.git && cd cited/deploy/aws-serverless
   bash setup.sh --from-env ../../.env
   ```
   It reads the Gemini key, the optional GLM proxy and the Neon string from `.env` (or asks for
   them, input hidden), then asks for the web app's address and an alert email. It builds the API image, applies the database migrations once, and
   prints the API's address at the end (about 10 minutes, mostly the image build).
3. **Web app:** in Amplify, create an app from the GitHub repository with these build settings:
   root directory `apps/web`, install `pnpm install --frozen-lockfile`, build
   `npx @aws-amplifygen3/adapter-nextjs`, output `.amplify`. Under Environment variables
   (production), set `API_INTERNAL_URL` to the API's address and `PROXY_SECRET` to the value
   setup.sh tells you how to read (or upload both with `aws amplifygen3 var upload`), then
   deploy again.
4. If you hadn't given the web address in step 2: `bash update.sh --origin https://<app>.amplify.app`,
   so the API and the bucket accept requests from the web app.

## Later

- New code on main: `bash update.sh` (Amplify redeploys the web app from GitHub by itself).
- Changed a setting in SSM: `bash update.sh --env`.
- Remove everything in AWS: `bash teardown.sh` (then delete the Neon project and the Amplify app).

## Limits worth knowing

- Amplify stops server code after 60 s, so an answer still streaming then is cut off; what was
  written so far is saved, marked as stopped early. Answers usually take a few seconds.
- Requests through Amplify carry at most 6 MB, which is why files go straight to S3.
