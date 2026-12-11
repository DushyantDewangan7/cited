import type { LambdaClient } from '@aws-sdk/client-lambda';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createHashEmbedder } from '../src/ai/embeddings';
import { createDiskStore } from '../src/files/store';
import { drainQueue } from '../src/ingest/drain';
import { createLambdaKick } from '../src/ingest/kick';
import { makePdf, signedIn } from './fixtures';
import { makeApp, ownerQuery, resetDb, testConfig } from './helpers';

async function setup(overrides: Record<string, string> = {}) {
  const config = testConfig(overrides);
  return makeApp({
    config,
    store: createDiskStore(config.FILES_DIR),
    embedder: createHashEmbedder(),
  });
}

async function queueTwo(app: Awaited<ReturnType<typeof setup>>['app']) {
  const { agent } = await signedIn(app, 'a@example.com');
  for (const n of [1, 2]) {
    await agent.post('/documents').attach('file', await makePdf([[`Document ${n}`]]), `${n}.pdf`);
  }
}

const statuses = async () =>
  (await ownerQuery().query('select status from jobs order by created_at')).rows.map(
    (r: { status: string }) => r.status,
  );

describe('drainQueue', () => {
  beforeEach(resetDb);

  it('removes files a delete could not, before anything else', async () => {
    const { deps } = await setup();
    const userId = '55555555-5555-4555-8555-555555555555';
    const versionId = '66666666-6666-4666-8666-666666666666';
    await deps.store.save(userId, versionId, Buffer.from('a deleted document'));
    await ownerQuery().query('insert into file_deletions (user_id, version_id) values ($1, $2)', [
      userId,
      versionId,
    ]);
    await drainQueue(deps, { workerId: 'w', stopAt: Date.now() + 60_000 });
    expect(await deps.store.size(userId, versionId)).toBeNull();
    const left = await ownerQuery().query('select count(*)::int as n from file_deletions');
    expect(left.rows[0]).toEqual({ n: 0 });
  });

  it('works through every ready job, then stops', async () => {
    const { app, deps } = await setup();
    await queueTwo(app);
    const processed = await drainQueue(deps, { workerId: 'w', stopAt: Date.now() + 60_000 });
    expect(processed).toBe(2);
    expect(await statuses()).toEqual(['done', 'done']);
  });

  it('waits for a job that is due shortly instead of leaving it behind', async () => {
    const { app, deps } = await setup();
    await queueTwo(app);
    await ownerQuery().query(
      `update jobs set run_after = now() + interval '1 second' where id = (select id from jobs order by created_at desc limit 1)`,
    );
    expect(await drainQueue(deps, { workerId: 'w', stopAt: Date.now() + 60_000 })).toBe(2);
  });

  it('claims nothing once its time is up, leaving the jobs queued', async () => {
    const { app, deps } = await setup();
    await queueTwo(app);
    expect(await drainQueue(deps, { workerId: 'w', stopAt: Date.now() })).toBe(0);
    expect(await statuses()).toEqual(['queued', 'queued']);
  });

  it('picks up a job a timed-out worker left running', async () => {
    const { app, deps } = await setup();
    await queueTwo(app);
    await ownerQuery().query(
      `update jobs set status = 'running', locked_by = 'gone', locked_at = now() - interval '11 minutes', attempts = 1`,
    );
    expect(await drainQueue(deps, { workerId: 'w', stopAt: Date.now() + 60_000 })).toBe(2);
  });
});

describe('the queue-drain route', () => {
  beforeEach(resetDb);

  it('exists only on the worker, never on the public API', async () => {
    const api = await setup();
    expect((await request(api.app).post('/internal/events').send({})).status).toBe(404);
    const worker = await setup({ WORKER_MODE: 'true' });
    await queueTwo(worker.app);
    const res = await request(worker.app).post('/internal/events').send({});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ processed: 2 });
  });
});

describe('createLambdaKick', () => {
  it('invokes the worker asynchronously, at most once per 30 s for polls', async () => {
    const sent: { FunctionName?: string; InvocationType?: string }[] = [];
    const client = {
      async send(cmd: { input: { FunctionName?: string; InvocationType?: string } }) {
        sent.push(cmd.input);
        return {};
      },
    } as unknown as LambdaClient;
    let now = 1_000_000;
    const kick = createLambdaKick(client, 'cited-worker', () => now);
    await kick('upload');
    await kick('poll');
    await kick('poll');
    now += 31_000;
    await kick('poll');
    expect(sent).toEqual([
      { FunctionName: 'cited-worker', InvocationType: 'Event', Payload: expect.anything() },
      { FunctionName: 'cited-worker', InvocationType: 'Event', Payload: expect.anything() },
      { FunctionName: 'cited-worker', InvocationType: 'Event', Payload: expect.anything() },
    ]);
  });

  it('never fails the request that triggered it', async () => {
    const client = {
      async send() {
        throw new Error('throttled');
      },
    } as unknown as LambdaClient;
    await expect(createLambdaKick(client, 'cited-worker')('upload')).resolves.toBeUndefined();
  });
});
