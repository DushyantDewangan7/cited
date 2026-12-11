# Serverless deployment: Vercel, AWS Lambda, S3, Neon

An idle Cited costs nothing here: no server runs between requests.

| Part | Where | Idle cost |
| --- | --- | --- |
| Web app (Next.js) | Vercel, Hobby plan | free |
| API | AWS Lambda `cited-api`, public HTTPS function URL, response streaming | none |
| Indexing worker | AWS Lambda `cited-worker`, started by the API when there is work | none |
| Documents | private S3 bucket; the browser uploads with one-time links | a few cents per GB |
| Image | ECR repository `cited-api`, last 3 images | a few cents |
| Database | Neon free tier (Postgres 17, pgvector), Singapore; sleeps after 5 idle minutes | free |

The first request after a quiet spell is slower (about 1-3 s) while Lambda and Neon wake up.
A budget alert emails you at 80% of 5 USD a month.

## One-time setup

1. **Neon:** create a project (Postgres 17, region AWS Asia Pacific (Singapore)). In Connect,
   switch "Connection pooling" off and copy the connection string.
2. **AWS:** open CloudShell in Mumbai (ap-south-1) and run:
   ```bash
   git clone https://github.com/DushyantDewangan7/cited.git && cd cited/deploy/aws-serverless
   bash setup.sh
   ```
   It asks for the Gemini key, the optional GLM proxy, the Neon string and an alert email, and
   prints the API's address at the end (about 10 minutes, mostly the image build).
3. **Vercel:** import the GitHub repository with root directory `apps/web`, add the environment
   variable `API_INTERNAL_URL` = the API address, and deploy.
4. **Back in CloudShell:** `bash update.sh --origin https://<project>.vercel.app`, so the API and
   the bucket accept requests from the web app.

## Later

- New code on main: `bash update.sh` (the web app redeploys itself from GitHub on Vercel).
- Remove everything in AWS: `bash teardown.sh` (then delete the Neon and Vercel projects).
