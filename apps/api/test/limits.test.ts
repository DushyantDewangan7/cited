import { beforeEach, describe, expect, it } from 'vitest';
import { createAnswerer } from '../src/ai/answer';
import { createHashEmbedder } from '../src/ai/embeddings';
import { createRewriter } from '../src/ai/rewrite';
import { createDiskStore } from '../src/files/store';
import { processNextJob } from '../src/ingest/worker';
import { ask, fakeLlm } from './fakes';
import { makePdf, signedIn } from './fixtures';
import { makeApp, ownerQuery, resetDb, testConfig } from './helpers';

async function setup() {
  const config = testConfig({ MAX_UPLOADS_PER_DAY: '2', MAX_QUESTIONS_PER_DAY: '2' });
  const llm = fakeLlm(() => 'The flood deductible is 2,500 per claim [1].');
  return makeApp({
    config,
    store: createDiskStore(config.FILES_DIR),
    embedder: createHashEmbedder(),
    answerer: createAnswerer(llm),
    rewriter: createRewriter(llm),
  });
}

const pdf = (text: string) => makePdf([[text]]);

describe('daily limits per user', () => {
  beforeEach(resetDb);

  it('refuses uploads past the daily limit, saying when to try again, and only for that user', async () => {
    const { app } = await setup();
    const a = await signedIn(app, 'a@example.com');
    for (const n of [1, 2]) {
      const res = await a.agent
        .post('/documents')
        .attach('file', await pdf(`File ${n}`), `${n}.pdf`);
      expect(res.status).toBe(201);
    }
    const third = await a.agent.post('/documents').attach('file', await pdf('File 3'), '3.pdf');
    expect(third.status).toBe(429);
    expect(third.body).toMatchObject({ error: 'upload_limit' });
    expect(third.body.message).toMatch(/try again in about 24 hours/i);
    expect(Date.parse(third.body.resetsAt)).toBeGreaterThan(Date.now());

    const b = await signedIn(app, 'b@example.com');
    const other = await b.agent.post('/documents').attach('file', await pdf('B file'), 'b.pdf');
    expect(other.status).toBe(201);

    // A day later the window has moved on: the uploads it counted were started 25 hours ago.
    await ownerQuery().query(`update upload_tickets set created_at = now() - interval '25 hours'`);
    const later = await a.agent.post('/documents').attach('file', await pdf('File 4'), '4.pdf');
    expect(later.status).toBe(201);
  });

  it('refuses questions past the daily limit before any search or model call', async () => {
    const { app, deps } = await setup();
    const a = await signedIn(app, 'a@example.com');
    await a.agent
      .post('/documents')
      .attach('file', await pdf('The flood deductible is 2,500 per claim.'), 'p.pdf');
    await processNextJob(deps, 'w');
    const chat = (await a.agent.post('/chats').send({})).body.id as string;
    for (let i = 0; i < 2; i++) {
      expect((await ask(a.agent, chat, { content: 'What is the flood deductible?' })).status).toBe(
        200,
      );
    }
    const third = await ask(a.agent, chat, { content: 'What is the flood deductible?' });
    expect(third.status).toBe(429);
    expect(third.json).toMatchObject({ error: 'question_limit' });
    const asked = await ownerQuery().query(
      `select count(*)::int as n from messages where role = 'user'`,
    );
    expect(asked.rows).toEqual([{ n: 2 }]);

    const b = await signedIn(app, 'b@example.com');
    const bChat = (await b.agent.post('/chats').send({})).body.id as string;
    expect((await ask(b.agent, bChat, { content: 'Anything?' })).status).toBe(200);
  });
});
