// The privacy promise in one file: everything user A owns is invisible and untouchable to user B,
// through every route and directly in the database under B's row-level-security context.
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createAnswerer } from '../src/ai/answer';
import { createHashEmbedder } from '../src/ai/embeddings';
import { createRewriter } from '../src/ai/rewrite';
import { withUser } from '../src/db/withUser';
import { createDiskStore } from '../src/files/store';
import { processNextJob } from '../src/ingest/worker';
import { ask, fakeLlm } from './fakes';
import { makePdf, signedIn } from './fixtures';
import { makeApp, resetDb, testConfig, testDb } from './helpers';

const RLS_TABLES = [
  'documents',
  'document_versions',
  'chunks',
  'chats',
  'messages',
  'citations',
  'page_transcripts',
];

describe('tenant isolation', () => {
  beforeEach(resetDb);

  it("gives user B no way to see or touch anything of user A's", async () => {
    const llm = fakeLlm(() => 'Project Falcon launches on 3 March [1].');
    const config = testConfig();
    const { app, deps } = await makeApp({
      config,
      store: createDiskStore(config.FILES_DIR),
      embedder: createHashEmbedder(),
      answerer: createAnswerer(llm),
      rewriter: createRewriter(llm),
    });

    const a = await signedIn(app, 'a@example.com');
    const pdf = await makePdf([['Project Falcon launches on 3 March.']]);
    const up = await a.agent.post('/documents').attach('file', pdf, 'Falcon plan.pdf');
    await processNextJob(deps, 'w');
    const docId = up.body.document.id as string;
    const versionId = up.body.version.id as string;
    const aChat = (await a.agent.post('/chats').send({})).body.id as string;
    const answered = await ask(a.agent, aChat, { content: 'When does Project Falcon launch?' });
    expect(answered.events.at(-1)?.type).toBe('done');

    const b = await signedIn(app, 'b@example.com');
    const get = (path: string) => b.agent.get(path);
    const post = (path: string) => b.agent.post(path);

    expect((await get('/documents')).body).toEqual([]);
    expect((await get(`/documents/${docId}`)).status).toBe(404);
    expect((await get(`/documents/${docId}/versions/${versionId}/file`)).status).toBe(404);
    expect((await post(`/documents/${docId}/versions/${versionId}/retry`)).status).toBe(404);
    const newVersion = await post('/documents')
      .field('documentId', docId)
      .attach('file', await makePdf([['B tries to add a version']]), 'x.pdf');
    expect(newVersion.status).toBe(404);
    expect((await b.agent.delete(`/documents/${docId}`)).status).toBe(404);
    expect((await a.agent.get(`/documents/${docId}`)).status).toBe(200);

    expect((await get('/chats')).body).toEqual([]);
    expect((await get(`/chats/${aChat}/messages`)).status).toBe(404);
    expect((await ask(b.agent, aChat, { content: 'Anything?' })).status).toBe(404);

    const bChat = (await post('/chats').send({})).body.id as string;
    expect((await ask(b.agent, bChat, { content: 'Falcon?', documentId: docId })).status).toBe(404);

    const callsBefore = llm.requests.length;
    const probe = await ask(b.agent, bChat, { content: 'Project Falcon launches on 3 March.' });
    const refusal = probe.events.find((e) => e.type === 'refusal');
    expect(refusal).toEqual({ type: 'refusal', passages: [] });
    expect(llm.requests.length).toBe(callsBefore);

    for (const table of RLS_TABLES) {
      const result = await withUser(testDb().db, b.userId, (tx) =>
        tx.execute<{ n: number }>(
          sql.raw(`select count(*)::int as n from ${table}
          where user_id <> '${b.userId}'`),
        ),
      );
      expect({ table, rows: result.rows[0]?.n }).toEqual({ table, rows: 0 });
    }
  });
});

describe('tenant isolation of direct uploads', () => {
  beforeEach(resetDb);

  it("gives user B no way to register user A's staged upload", async () => {
    const staged = new Map<string, Buffer>();
    const config = testConfig();
    const { app } = await makeApp({
      config,
      store: createDiskStore(config.FILES_DIR),
      staging: {
        async createUpload(userId, uploadId) {
          return {
            url: 'https://bucket.example/',
            fields: { key: `uploads/${userId}/${uploadId}` },
          };
        },
        async readUpload(userId, uploadId) {
          return staged.get(`${userId}/${uploadId}`) ?? null;
        },
        async discardUpload(userId, uploadId) {
          staged.delete(`${userId}/${uploadId}`);
        },
      },
    });
    const a = await signedIn(app, 'a@example.com');
    const ticket = await a.agent.post('/documents/uploads').send({ filename: 'a.pdf', size: 100 });
    staged.set(`${a.userId}/${ticket.body.uploadId}`, await makePdf([['Only for A']]));
    const b = await signedIn(app, 'b@example.com');
    const res = await b.agent
      .post(`/documents/uploads/${ticket.body.uploadId}/complete`)
      .send({ filename: 'a.pdf' });
    expect(res.status).toBe(404);
    expect((await b.agent.get('/documents')).body).toEqual([]);
  });
});
