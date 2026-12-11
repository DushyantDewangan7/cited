import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type ChatEvent, type MessageDto, REDACTED_ANSWER } from '@cited/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { createAnswerer } from '../src/ai/answer';
import { createHashEmbedder } from '../src/ai/embeddings';
import type { Llm } from '../src/ai/llm';
import { createRewriter } from '../src/ai/rewrite';
import { createDiskStore, type FileStore } from '../src/files/store';
import { sweepFiles } from '../src/files/sweeper';
import type { PageTranscriber } from '../src/ingest/transcribe';
import { processNextJob } from '../src/ingest/worker';
import { ask, fakeLlm, fakeTranscriber } from './fakes';
import { makePdf, makeScanPdf, PASSWORD, signedIn } from './fixtures';
import { makeApp, ownerQuery, resetDb, testConfig } from './helpers';

async function setup(
  opts: {
    llm?: Llm;
    store?: (disk: FileStore) => FileStore;
    transcriber?: PageTranscriber;
    kicks?: string[];
  } = {},
) {
  const llm = opts.llm ?? fakeLlm(() => 'The flood deductible is 5,000 per claim [1].');
  const config = testConfig();
  const disk = createDiskStore(config.FILES_DIR);
  const { app, deps } = await makeApp({
    config,
    store: opts.store ? opts.store(disk) : disk,
    embedder: createHashEmbedder(),
    answerer: createAnswerer(llm),
    rewriter: createRewriter(llm),
    transcriber: opts.transcriber ?? null,
    kick: (reason) => {
      opts.kicks?.push(reason);
    },
  });
  return { app, deps, filesDir: config.FILES_DIR };
}

type Deps = Awaited<ReturnType<typeof setup>>['deps'];
type Agent = Awaited<ReturnType<typeof signedIn>>['agent'];

async function uploadReady(
  agent: Agent,
  deps: Deps,
  lines: string[],
  name: string,
  docId?: string,
) {
  const req = agent.post('/documents');
  if (docId) req.field('documentId', docId);
  const res = await req.attach('file', await makePdf([lines]), name);
  await processNextJob(deps, 'w');
  return { documentId: res.body.document.id as string, versionId: res.body.version.id as string };
}

const done = (events: ChatEvent[]) =>
  (events.find((e) => e.type === 'done') as { message: MessageDto } | undefined)?.message;

const count = async (sql: string, params: unknown[]) =>
  ((await ownerQuery().query(sql, params)).rows[0] as { n: number }).n;

describe('deleting a document', () => {
  beforeEach(resetDb);

  it('removes every trace of it, redacts answers that quoted it, and returns a receipt', async () => {
    const { app, deps, filesDir } = await setup();
    const { agent, userId } = await signedIn(app, 'a@example.com');
    const v1 = await uploadReady(
      agent,
      deps,
      ['The flood deductible is 2,500 per claim.'],
      'Policy.pdf',
    );
    const v2 = await uploadReady(
      agent,
      deps,
      ['The flood deductible is 5,000 per claim.'],
      'Policy.pdf',
      v1.documentId,
    );
    const other = await uploadReady(
      agent,
      deps,
      ['Send the claims form to the office.'],
      'Form.pdf',
    );
    const chat = (await agent.post('/chats').send({})).body.id as string;
    const answer = await ask(agent, chat, { content: 'What is the flood deductible?' });
    expect(done(answer.events)?.citations).toHaveLength(1);

    const res = await agent.delete(`/documents/${v1.documentId}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      title: 'Policy.pdf',
      versions: 2,
      passages: 2,
      files: 2,
      answersRedacted: 1,
    });
    const doc = [v1.documentId];
    expect(await count('select count(*)::int as n from documents where id = $1', doc)).toBe(0);
    for (const table of ['document_versions', 'chunks', 'citations', 'page_transcripts']) {
      const sql = `select count(*)::int as n from ${table} where document_id = $1`;
      expect({ table, n: await count(sql, doc) }).toEqual({ table, n: 0 });
    }
    const versionIds = [[v1.versionId, v2.versionId]];
    expect(
      await count('select count(*)::int as n from jobs where version_id = any($1)', versionIds),
    ).toBe(0);
    expect(existsSync(join(filesDir, userId, v1.versionId))).toBe(false);
    expect(existsSync(join(filesDir, userId, v2.versionId))).toBe(false);
    expect(existsSync(join(filesDir, userId, other.versionId))).toBe(true);
    expect(await count('select count(*)::int as n from file_deletions', [])).toBe(0);

    const history = (await agent.get(`/chats/${chat}/messages`)).body as MessageDto[];
    expect(history[1]).toMatchObject({
      status: 'redacted',
      content: REDACTED_ANSWER,
      blocks: null,
      citations: [],
    });

    const again = await ask(agent, (await agent.post('/chats').send({})).body.id, {
      content: 'What is the flood deductible?',
    });
    expect(done(again.events)?.status).toBe('refused');
    expect((await agent.get(`/documents/${v1.documentId}`)).status).toBe(404);
    expect((await agent.get(`/documents/${other.documentId}`)).status).toBe(200);
  });

  it('does not keep an answer that was being written when its document was deleted', async () => {
    let deleteNow: () => Promise<unknown> = async () => undefined;
    const llm: Llm = {
      async *stream() {
        await deleteNow();
        yield { model: 'fake-model', text: 'The flood deductible is 2,500 per claim [1].' };
      },
      async complete() {
        return { text: 'unused', model: 'fake-model' };
      },
    };
    const { app, deps } = await setup({ llm });
    const { agent } = await signedIn(app, 'a@example.com');
    const { documentId } = await uploadReady(
      agent,
      deps,
      ['The flood deductible is 2,500 per claim.'],
      'Policy.pdf',
    );
    let receipt: { status: number; body: unknown } | null = null;
    deleteNow = async () => {
      receipt = await agent.delete(`/documents/${documentId}`);
    };
    const chat = (await agent.post('/chats').send({})).body.id as string;
    const { status, events } = await ask(agent, chat, { content: 'What is the flood deductible?' });
    expect(status).toBe(200);
    expect(receipt).toMatchObject({ status: 200, body: { answersRedacted: 0 } });
    expect(done(events)).toMatchObject({
      status: 'redacted',
      content: REDACTED_ANSWER,
      citations: [],
    });
    const history = (await agent.get(`/chats/${chat}/messages`)).body as MessageDto[];
    expect(history[1]?.content).toBe(REDACTED_ANSWER);
  });

  it('removes the transcripts cached for its scanned pages', async () => {
    const { app, deps } = await setup({
      transcriber: fakeTranscriber(() => 'Flood damage is covered up to 2,500 per claim.'),
    });
    const { agent } = await signedIn(app, 'a@example.com');
    const res = await agent.post('/documents').attach('file', await makeScanPdf(2), 'scan.pdf');
    await processNextJob(deps, 'w');
    expect(await count('select count(*)::int as n from page_transcripts', [])).toBe(2);
    expect((await agent.delete(`/documents/${res.body.document.id}`)).status).toBe(200);
    expect(await count('select count(*)::int as n from page_transcripts', [])).toBe(0);
  });

  it('redacts an answer drawn from two documents whole, dropping every citation', async () => {
    const llm = fakeLlm((req) => {
      const flood = /<passage n="(\d+)"[^>]*>\n[^<]*flood deductible/.exec(req.prompt)?.[1];
      const form = /<passage n="(\d+)"[^>]*>\n[^<]*claims form/.exec(req.prompt)?.[1];
      return `The flood deductible is 2,500 per claim [${flood}]. Send the claims form to the office [${form}].`;
    });
    const { app, deps } = await setup({ llm });
    const { agent } = await signedIn(app, 'a@example.com');
    const policy = await uploadReady(
      agent,
      deps,
      ['The flood deductible is 2,500 per claim.'],
      'Policy.pdf',
    );
    await uploadReady(agent, deps, ['Send the claims form to the office.'], 'Form.pdf');
    const chat = (await agent.post('/chats').send({})).body.id as string;
    const answer = await ask(agent, chat, {
      content: 'What is the flood deductible, and where does the claims form go?',
    });
    expect(done(answer.events)?.citations).toHaveLength(2);

    const res = await agent.delete(`/documents/${policy.documentId}`);
    expect(res.body.answersRedacted).toBe(1);
    const history = (await agent.get(`/chats/${chat}/messages`)).body as MessageDto[];
    expect(history[1]).toMatchObject({ status: 'redacted', citations: [] });
    expect(await count('select count(*)::int as n from citations', [])).toBe(0);
  });

  it('retries removing a file the disk refused to delete', async () => {
    let refusals = 1;
    const { app, deps, filesDir } = await setup({
      store: (disk) => ({
        ...disk,
        async removeVersion(userId, versionId) {
          if (refusals-- > 0) throw new Error('EBUSY');
          await disk.removeVersion(userId, versionId);
        },
      }),
    });
    const { agent, userId } = await signedIn(app, 'a@example.com');
    const { documentId, versionId } = await uploadReady(agent, deps, ['Text.'], 'a.pdf');
    expect((await agent.delete(`/documents/${documentId}`)).status).toBe(200);
    expect(existsSync(join(filesDir, userId, versionId))).toBe(true);

    await sweepFiles(deps.db, deps.store);

    expect(existsSync(join(filesDir, userId, versionId))).toBe(false);
    expect(await count('select count(*)::int as n from file_deletions', [])).toBe(0);
  });

  it('starts the worker to retry, before answering, when a file could not be removed', async () => {
    // On Lambda nothing else runs between requests: the worker's sweep is the only retry.
    const kicks: string[] = [];
    let refusals = 1;
    const { app, deps } = await setup({
      kicks,
      store: (disk) => ({
        ...disk,
        async removeVersion(userId, versionId) {
          if (refusals-- > 0) throw new Error('SlowDown');
          await disk.removeVersion(userId, versionId);
        },
      }),
    });
    const { agent } = await signedIn(app, 'a@example.com');
    const first = await uploadReady(agent, deps, ['Text.'], 'a.pdf');
    const second = await uploadReady(agent, deps, ['More text.'], 'b.pdf');
    kicks.length = 0;
    expect((await agent.delete(`/documents/${first.documentId}`)).status).toBe(200);
    expect(kicks).toEqual(['sweep']);
    // A delete whose files went at once starts nothing.
    kicks.length = 0;
    await sweepFiles(deps.db, deps.store);
    expect((await agent.delete(`/documents/${second.documentId}`)).status).toBe(200);
    expect(kicks).toEqual([]);
  });
});

describe('deleting an account', () => {
  beforeEach(resetDb);

  it('asks for the password, then removes the account and everything in it', async () => {
    const { app, deps, filesDir } = await setup();
    const a = await signedIn(app, 'a@example.com');
    await uploadReady(a.agent, deps, ['The flood deductible is 5,000 per claim.'], 'Policy.pdf');
    const chat = (await a.agent.post('/chats').send({})).body.id as string;
    await ask(a.agent, chat, { content: 'What is the flood deductible?' });
    const b = await signedIn(app, 'b@example.com');
    const bDoc = await uploadReady(b.agent, deps, ['Send the claims form.'], 'Form.pdf');

    const wrong = await a.agent.delete('/auth/account').send({ password: 'not the password' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toBe('wrong_password');

    const res = await a.agent.delete('/auth/account').send({ password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ documents: 1, versions: 1, passages: 1, chats: 1 });

    const tables = (
      await ownerQuery().query(`
        select table_name from information_schema.columns
        where table_schema = 'public' and column_name = 'user_id'`)
    ).rows.map((r: { table_name: string }) => r.table_name);
    for (const table of tables) {
      const n = await count(`select count(*)::int as n from ${table} where user_id = $1`, [
        a.userId,
      ]);
      expect({ table, n }).toEqual({ table, n: 0 });
    }
    expect(await count('select count(*)::int as n from users where id = $1', [a.userId])).toBe(0);
    expect(existsSync(join(filesDir, a.userId))).toBe(false);
    expect((await a.agent.get('/auth/me')).status).toBe(401);
    expect(
      (await a.agent.post('/auth/login').send({ email: 'a@example.com', password: PASSWORD }))
        .status,
    ).toBe(401);
    expect((await b.agent.get(`/documents/${bDoc.documentId}`)).status).toBe(200);
  });
});
