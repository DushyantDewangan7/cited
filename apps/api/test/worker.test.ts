import { beforeEach, describe, expect, it } from 'vitest';
import { createHashEmbedder, type Embedder } from '../src/ai/embeddings';
import { createDiskStore } from '../src/files/store';
import { queueReindex } from '../src/ingest/reindex';
import { processNextJob, requeueStale } from '../src/ingest/worker';
import { makePdf, signedIn } from './fixtures';
import { makeApp, ownerQuery, resetDb, testConfig } from './helpers';

async function setup(embedder: Embedder = createHashEmbedder()) {
  const config = testConfig();
  return makeApp({ config, store: createDiskStore(config.FILES_DIR), embedder });
}

async function uploadOne(
  app: Awaited<ReturnType<typeof setup>>['app'],
  text = 'Flood deductible 2,500.',
) {
  const { agent } = await signedIn(app, `u${Math.random().toString(36).slice(2)}@example.com`);
  const res = await agent.post('/documents').attach('file', await makePdf([[text]]), 'Policy.pdf');
  return {
    agent,
    documentId: res.body.document.id as string,
    versionId: res.body.version.id as string,
  };
}

describe('worker robustness', () => {
  beforeEach(resetDb);

  it('fails a reclaimed job that has used all its attempts instead of retrying it forever', async () => {
    const { app } = await setup();
    const { agent, documentId } = await uploadOne(app);
    await ownerQuery().query(
      "update jobs set status = 'running', attempts = 3, locked_by = 'crashed', locked_at = now() - interval '20 minutes'",
    );
    const { deps } = await setup();
    await requeueStale(deps.db);
    const jobs = await ownerQuery().query('select status, last_error from jobs');
    expect(jobs.rows).toEqual([{ status: 'failed', last_error: 'interrupted' }]);
    const doc = await agent.get(`/documents/${documentId}`);
    expect(doc.body.latestVersion).toMatchObject({ status: 'failed', error: 'interrupted' });
  });

  it('puts a reclaimed job with attempts left back on the queue', async () => {
    const { app } = await setup();
    await uploadOne(app);
    await ownerQuery().query(
      "update jobs set status = 'running', attempts = 1, locked_by = 'crashed', locked_at = now() - interval '20 minutes'",
    );
    const { deps } = await setup();
    await requeueStale(deps.db);
    const jobs = await ownerQuery().query('select status, locked_by from jobs');
    expect(jobs.rows).toEqual([{ status: 'queued', locked_by: null }]);
  });

  it('a run that lost its lock to another worker writes nothing', async () => {
    const base = createHashEmbedder();
    const stealing: Embedder = {
      model: base.model,
      dims: base.dims,
      async embed(texts, kind) {
        await ownerQuery().query("update jobs set locked_by = 'someone-else'");
        return base.embed(texts, kind);
      },
    };
    const { app, deps } = await setup(stealing);
    await uploadOne(app);
    await processNextJob(deps, 'me');
    const chunks = await ownerQuery().query('select count(*)::int as n from chunks');
    expect(chunks.rows[0]?.n).toBe(0);
    const jobs = await ownerQuery().query('select status, locked_by from jobs');
    expect(jobs.rows).toEqual([{ status: 'running', locked_by: 'someone-else' }]);
  });

  it('never stores the same passage twice for a version', async () => {
    const { app, deps } = await setup();
    await uploadOne(app);
    await processNextJob(deps, 'w');
    await expect(
      ownerQuery().query(
        'insert into chunks (user_id, document_id, version_id, ordinal, content, embedding) ' +
          'select user_id, document_id, version_id, ordinal, content, embedding from chunks limit 1',
      ),
    ).rejects.toThrow(/duplicate key/);
  });
});

describe('re-indexing after an embedding model change', () => {
  beforeEach(resetDb);

  it('queues current versions indexed with another model and re-embeds them', async () => {
    const old = await setup(createHashEmbedder());
    const { agent, documentId } = await uploadOne(old.app);
    await processNextJob(old.deps, 'w');

    const base = createHashEmbedder();
    const newer: Embedder = { model: 'hash-1536-v2', dims: base.dims, embed: base.embed };
    // Same files and settings, new embedding model: what a restart with a new model looks like.
    const current = await makeApp({
      config: old.deps.config,
      store: old.deps.store,
      embedder: newer,
    });
    expect(await queueReindex(current.deps)).toBe(1);
    expect((await agent.get(`/documents/${documentId}`)).body.latestVersion.status).toBe('queued');

    await processNextJob(current.deps, 'w');
    const versions = await ownerQuery().query(
      'select status, embedding_model from document_versions',
    );
    expect(versions.rows).toEqual([{ status: 'ready', embedding_model: 'hash-1536-v2' }]);
    expect(await queueReindex(current.deps)).toBe(0);
  });

  it('leaves versions already on the current model alone', async () => {
    const { app, deps } = await setup();
    await uploadOne(app);
    await processNextJob(deps, 'w');
    expect(await queueReindex(deps)).toBe(0);
  });
});
