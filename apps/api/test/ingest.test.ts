import type { Express } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHashEmbedder, type Embedder } from '../src/ai/embeddings';
import { createDiskStore } from '../src/files/store';
import { type PageTranscriber, TranscriptionError } from '../src/ingest/transcribe';
import { processNextJob } from '../src/ingest/worker';
import { log } from '../src/lib/log';
import { fakeTranscriber } from './fakes';
import { joinPdfs, makeBlankPdf, makePdf, makeScanPdf, makeTablePdf, signedIn } from './fixtures';
import { makeApp, ownerQuery, resetDb, testConfig } from './helpers';

async function setup(
  opts: {
    embedder?: Embedder;
    transcriber?: PageTranscriber;
    config?: Record<string, string>;
  } = {},
) {
  const config = testConfig(opts.config);
  const { app, deps } = await makeApp({
    config,
    store: createDiskStore(config.FILES_DIR),
    embedder: opts.embedder ?? createHashEmbedder(),
    transcriber: opts.transcriber ?? null,
  });
  return { app, deps };
}

const passages = async () =>
  (await ownerQuery().query('select kind, content from chunks order by ordinal')).rows as {
    kind: string;
    content: string;
  }[];

const SALES = [
  ['Channel', '2025', '2024', 'Change'],
  ['Online', '4,320', '2,960', '46%'],
  ['Retail', '1,210', '1,380', '-12%'],
  ['Wholesale', '880', '910', '-3%'],
];
const salesTable = (online = '4,320') =>
  [
    '| Channel | 2025 | 2024 | Change |',
    '| --- | --- | --- | --- |',
    `| Online | ${online} | 2,960 | 46% |`,
    '| Retail | 1,210 | 1,380 | -12% |',
    '| Wholesale | 880 | 910 | -3% |',
  ].join('\n');

async function upload(
  app: Express,
  agent: Awaited<ReturnType<typeof signedIn>>['agent'],
  file: Buffer,
  name: string,
  documentId?: string,
) {
  const req = agent.post('/documents');
  if (documentId) req.field('documentId', documentId);
  const res = await req.attach('file', file, name);
  if (res.status !== 201)
    throw new Error(`upload failed: ${res.status} ${JSON.stringify(res.body)}`);
  void app;
  return res.body as { document: { id: string }; version: { id: string } };
}

describe('ingest pipeline', () => {
  beforeEach(resetDb);

  it('indexes a queued PDF and makes it the current version', async () => {
    const { app, deps } = await setup();
    const { agent, userId } = await signedIn(app, 'a@example.com');
    const pdf = await makePdf([['Flood cover', 'Deductible of 2,500 per claim.'], ['Theft cover']]);
    const { document, version } = await upload(app, agent, pdf, 'Policy.pdf');

    expect(await processNextJob(deps, 'test-worker')).toBe(true);

    const detail = await agent.get(`/documents/${document.id}`);
    expect(detail.body.currentVersion).toMatchObject({ id: version.id, status: 'ready' });
    expect(detail.body.currentVersion.parseReport).toMatchObject({
      pages: 2,
      textPages: 2,
      unreadablePages: [],
      chunks: 2,
    });
    const rows = await ownerQuery().query(
      'select c.user_id, c.page_start, v.embedding_model from chunks c join document_versions v on v.id = c.version_id order by c.ordinal',
    );
    expect(rows.rows).toEqual([
      { user_id: userId, page_start: 1, embedding_model: 'hash-1536' },
      { user_id: userId, page_start: 2, embedding_model: 'hash-1536' },
    ]);
    const jobs = await ownerQuery().query('select status from jobs');
    expect(jobs.rows).toEqual([{ status: 'done' }]);
  });

  it('switches to a new version only when it is ready, and supersedes the old one', async () => {
    const { app, deps } = await setup();
    const { agent } = await signedIn(app, 'a@example.com');
    const v1 = await upload(app, agent, await makePdf([['Deductible 2,500.']]), 'Policy.pdf');
    await processNextJob(deps, 'w');
    const v2 = await upload(
      app,
      agent,
      await makePdf([['Deductible 5,000.']]),
      'Policy 2026.pdf',
      v1.document.id,
    );

    const midway = await agent.get(`/documents/${v1.document.id}`);
    expect(midway.body.currentVersion.id).toBe(v1.version.id);

    await processNextJob(deps, 'w');
    const after = await agent.get(`/documents/${v1.document.id}`);
    expect(after.body.currentVersion.id).toBe(v2.version.id);
    expect(after.body.title).toBe('Policy 2026.pdf');
    const statuses = Object.fromEntries(
      after.body.versions.map((v: { versionNo: number; status: string }) => [
        v.versionNo,
        v.status,
      ]),
    );
    expect(statuses).toEqual({ 1: 'superseded', 2: 'ready' });
  });

  it('fails a PDF with no readable text instead of marking it ready', async () => {
    const reader = fakeTranscriber(() => new Error('blank pages are not worth a call'));
    const { app, deps } = await setup({ transcriber: reader });
    const { agent } = await signedIn(app, 'a@example.com');
    const { document } = await upload(app, agent, await makeBlankPdf(2), 'scan.pdf');
    await processNextJob(deps, 'w');
    const detail = await agent.get(`/documents/${document.id}`);
    expect(detail.body.latestVersion).toMatchObject({ status: 'failed', error: 'no_text' });
    expect(detail.body.currentVersion).toBeNull();
    expect(reader.calls).toHaveLength(0);
  });

  it('reads scanned pages through the transcriber and indexes what they say', async () => {
    // The second page is blank apart from its stamp; the reader says so.
    const reader = fakeTranscriber((n) =>
      n === 1 ? '## Schedule of cover\n\nFlood damage is covered up to 2,500 per claim.' : '',
    );
    const { app, deps } = await setup({
      transcriber: reader,
      config: { TRANSCRIBE_CONCURRENCY: '1' },
    });
    const { agent } = await signedIn(app, 'a@example.com');
    const scan = await makeScanPdf(2, 'CONFIDENTIAL');
    const { document } = await upload(app, agent, scan, 'Scanned policy.pdf');

    await processNextJob(deps, 'w');

    const detail = await agent.get(`/documents/${document.id}`);
    expect(detail.body.currentVersion.status).toBe('ready');
    expect(detail.body.currentVersion.parseReport).toMatchObject({
      pages: 2,
      transcribedPages: 1,
      unreadablePages: [2],
      skippedPages: [],
    });
    expect(reader.calls).toHaveLength(2);
    expect(reader.calls.every((pdf) => pdf.subarray(0, 5).toString() === '%PDF-')).toBe(true);
    const text = (await passages()).map((p) => p.content).join('\n');
    expect(text).toContain('Flood damage is covered up to 2,500 per claim.');
    expect(text).not.toContain('CONFIDENTIAL');
  });

  it('stops at the transcription cap and lists the scanned pages it skipped', async () => {
    const reader = fakeTranscriber(() => 'Flood damage is covered up to 2,500 per claim.');
    const { app, deps } = await setup({
      transcriber: reader,
      config: { MAX_TRANSCRIBED_PAGES: '1' },
    });
    const { agent } = await signedIn(app, 'a@example.com');
    const { document } = await upload(app, agent, await makeScanPdf(2), 'scan.pdf');
    await processNextJob(deps, 'w');
    const detail = await agent.get(`/documents/${document.id}`);
    expect(detail.body.currentVersion.parseReport).toMatchObject({
      transcribedPages: 1,
      skippedPages: [2],
      unreadablePages: [],
    });
    expect(reader.calls).toHaveLength(1);
  });

  it('turns a table page into a pipe table when the transcript keeps every figure', async () => {
    const { app, deps } = await setup({ transcriber: fakeTranscriber(() => salesTable()) });
    const { agent } = await signedIn(app, 'a@example.com');
    await upload(app, agent, await makeTablePdf(SALES), 'sales.pdf');
    await processNextJob(deps, 'w');
    const rows = await passages();
    expect(rows).toEqual([
      { kind: 'table', content: expect.stringContaining('| Online | 4,320 |') },
    ]);
  });

  it("keeps a table page's own text when the transcript changes a figure", async () => {
    const { app, deps } = await setup({
      transcriber: fakeTranscriber(() => salesTable('4,820')),
    });
    const { agent } = await signedIn(app, 'a@example.com');
    const { document } = await upload(app, agent, await makeTablePdf(SALES), 'sales.pdf');
    await processNextJob(deps, 'w');
    const text = (await passages()).map((p) => p.content).join('\n');
    expect(text).toContain('Online 4,320 2,960 46%');
    expect(text).not.toContain('4,820');
    const detail = await agent.get(`/documents/${document.id}`);
    expect(detail.body.currentVersion.parseReport.transcribedPages).toBe(0);
  });

  it('tries again later when scanned pages failed only because the service was busy', async () => {
    const reader = fakeTranscriber(() => new TranscriptionError(true));
    const { app, deps } = await setup({ transcriber: reader });
    const { agent } = await signedIn(app, 'a@example.com');
    const { document } = await upload(app, agent, await makeScanPdf(2), 'scan.pdf');
    await processNextJob(deps, 'w');
    const jobs = await ownerQuery().query('select status, last_error from jobs');
    expect(jobs.rows).toEqual([{ status: 'queued', last_error: 'transcription_failed' }]);
    expect((await agent.get(`/documents/${document.id}`)).body.latestVersion.status).toBe('queued');
  });

  it('does not transcribe the same page twice for one document', async () => {
    const reader = fakeTranscriber(() => 'Flood damage is covered up to 2,500 per claim.');
    const { app, deps } = await setup({ transcriber: reader });
    const { agent } = await signedIn(app, 'a@example.com');
    const v1 = await upload(app, agent, await makeScanPdf(2), 'scan.pdf');
    await processNextJob(deps, 'w');
    // Version 2 repeats both pages and adds a third: only the new page is read.
    await upload(app, agent, await makeScanPdf(3), 'scan.pdf', v1.document.id);
    await processNextJob(deps, 'w');
    const detail = await agent.get(`/documents/${v1.document.id}`);
    expect(detail.body.currentVersion).toMatchObject({ versionNo: 2, status: 'ready' });
    expect(detail.body.currentVersion.parseReport.transcribedPages).toBe(3);
    expect(reader.calls).toHaveLength(3);
    const cached = await ownerQuery().query('select count(*)::int as n from page_transcripts');
    expect(cached.rows).toEqual([{ n: 3 }]);
  });

  it('tries a stamped scan again later when the reader was too busy, indexing no stamps', async () => {
    const reader = fakeTranscriber(() => new TranscriptionError(true));
    const { app, deps } = await setup({ transcriber: reader });
    const { agent } = await signedIn(app, 'a@example.com');
    const { document } = await upload(app, agent, await makeScanPdf(3, 'CONFIDENTIAL'), 's.pdf');
    await processNextJob(deps, 'w');
    const jobs = await ownerQuery().query('select status, last_error from jobs');
    expect(jobs.rows).toEqual([{ status: 'queued', last_error: 'transcription_failed' }]);
    expect((await agent.get(`/documents/${document.id}`)).body.latestVersion.status).toBe('queued');
    expect(await passages()).toEqual([]);
  });

  it('on the last attempt, indexes what it read and lists the busy pages to read again', async () => {
    const reader = fakeTranscriber(() => new TranscriptionError(true));
    const { app, deps } = await setup({ transcriber: reader });
    const { agent } = await signedIn(app, 'a@example.com');
    const pdf = await joinPdfs(
      await makePdf([['Section 4 Flood', 'The flood deductible is 2,500 per claim.']]),
      await makeScanPdf(2, 'CONFIDENTIAL'),
    );
    const { document, version } = await upload(app, agent, pdf, 'mixed.pdf');
    await ownerQuery().query('update jobs set attempts = 2');
    await processNextJob(deps, 'w');

    const detail = await agent.get(`/documents/${document.id}`);
    expect(detail.body.currentVersion).toMatchObject({ id: version.id, status: 'ready' });
    expect(detail.body.currentVersion.parseReport).toMatchObject({
      textPages: 1,
      transcribedPages: 0,
      skippedPages: [2, 3],
      busyPages: [2, 3],
      unreadablePages: [],
    });
    const text = (await passages()).map((p) => p.content).join('\n');
    expect(text).toContain('The flood deductible is 2,500 per claim.');
    expect(text).not.toContain('CONFIDENTIAL');
  });

  it('reads the busy pages again on request, keeping the answers that cite the version', async () => {
    let busy = true;
    const reader = fakeTranscriber(() =>
      busy ? new TranscriptionError(true) : 'Theft cover applies to sheds up to 1,000.',
    );
    const { app, deps } = await setup({ transcriber: reader });
    const { agent } = await signedIn(app, 'a@example.com');
    const pdf = await joinPdfs(
      await makePdf([['The flood deductible is 2,500 per claim.']]),
      await makeScanPdf(1),
    );
    const { document, version } = await upload(app, agent, pdf, 'mixed.pdf');
    await ownerQuery().query('update jobs set attempts = 2');
    await processNextJob(deps, 'w');
    const retry = `/documents/${document.id}/versions/${version.id}/retry`;

    // A version with nothing left to read can't be retried.
    busy = false;
    const chunk = (await ownerQuery().query('select id from chunks')).rows[0] as { id: string };
    await ownerQuery().query(
      `insert into chats (id, user_id, title) select gen_random_uuid(), user_id, 'c' from documents`,
    );
    await ownerQuery().query(`
      insert into messages (id, user_id, chat_id, role, content, status, model)
      select gen_random_uuid(), c.user_id, c.id, 'assistant', 'The flood deductible is 2,500 per claim.', 'answered', 'fake'
      from chats c`);
    await ownerQuery().query(
      `insert into citations (user_id, message_id, n, document_id, version_id, chunk_id, page_start, page_end, cited_text)
       select m.user_id, m.id, 1, $1, $2, $3, 1, 1, 'The flood deductible is 2,500 per claim.' from messages m`,
      [document.id, version.id, chunk.id],
    );

    expect((await agent.post(retry)).status).toBe(202);
    await processNextJob(deps, 'w');

    const detail = await agent.get(`/documents/${document.id}`);
    expect(detail.body.currentVersion.parseReport).toMatchObject({
      transcribedPages: 1,
      skippedPages: [],
      busyPages: [],
    });
    const text = (await passages()).map((p) => p.content).join('\n');
    expect(text).toContain('Theft cover applies to sheds up to 1,000.');
    const kept = await ownerQuery().query('select cited_text, chunk_id from citations');
    expect(kept.rows).toEqual([
      { cited_text: 'The flood deductible is 2,500 per claim.', chunk_id: null },
    ]);
    expect((await agent.post(retry)).status).toBe(409);
  });

  it('lists a scanned page the reader cannot read as unreadable, and logs why', async () => {
    const warn = vi.spyOn(log, 'warn');
    const reader = fakeTranscriber(() => new TranscriptionError(false));
    const { app, deps } = await setup({ transcriber: reader });
    const { agent } = await signedIn(app, 'a@example.com');
    const pdf = await joinPdfs(
      await makePdf([['The flood deductible is 2,500 per claim.']]),
      await makeScanPdf(1, 'CONFIDENTIAL'),
    );
    const { document } = await upload(app, agent, pdf, 'mixed.pdf');
    await processNextJob(deps, 'w');
    const detail = await agent.get(`/documents/${document.id}`);
    expect(detail.body.currentVersion.parseReport).toMatchObject({
      textPages: 1,
      unreadablePages: [2],
      skippedPages: [],
    });
    expect((await passages()).map((p) => p.content).join('\n')).not.toContain('CONFIDENTIAL');
    expect(warn).toHaveBeenCalledWith(
      'transcribe_failed',
      expect.objectContaining({ pageNo: 2, transient: false }),
    );
    warn.mockRestore();
  });

  it("keeps a captioned page's own text when the transcript loses its figures", async () => {
    const caption = 'Figure 3. Claims paid in 2025 came to 4,320 across all regional offices';
    const { app, deps } = await setup({
      transcriber: fakeTranscriber(() => 'Figure 3. Claims paid across all regional offices.'),
    });
    const { agent } = await signedIn(app, 'a@example.com');
    await upload(app, agent, await makeScanPdf(1, caption), 'figure.pdf');
    await processNextJob(deps, 'w');
    const text = (await passages()).map((p) => p.content).join('\n');
    expect(text).toContain('4,320');
  });

  it('stops reading a document that is deleted while it is being read', async () => {
    let onFirstCall: () => Promise<unknown> = async () => undefined;
    const reader = fakeTranscriber(() => 'Page text.');
    // Deletes the document during the first page's transcription, then answers.
    const deletesMidway: PageTranscriber = {
      async transcribe(pdf) {
        const out = await reader.transcribe(pdf);
        if (reader.calls.length === 1) await onFirstCall();
        return out;
      },
    };
    const { app, deps } = await setup({
      transcriber: deletesMidway,
      config: { TRANSCRIBE_CONCURRENCY: '1' },
    });
    const { agent } = await signedIn(app, 'a@example.com');
    const { document } = await upload(app, agent, await makeScanPdf(4), 'scan.pdf');
    let deleted = 0;
    onFirstCall = async () => {
      deleted = (await agent.delete(`/documents/${document.id}`)).status;
    };
    expect(await processNextJob(deps, 'w')).toBe(true);
    expect(deleted).toBe(200);
    expect(reader.calls).toHaveLength(1);
    const left = await ownerQuery().query(
      'select (select count(*)::int from chunks) + (select count(*)::int from document_versions) + (select count(*)::int from page_transcripts) + (select count(*)::int from jobs) as n',
    );
    expect(left.rows).toEqual([{ n: 0 }]);
  });

  it('fails a damaged file at once and keeps processing the next job', async () => {
    const { app, deps } = await setup();
    const { agent } = await signedIn(app, 'a@example.com');
    const junk = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('garbage bytes')]);
    const bad = await upload(app, agent, junk, 'broken.pdf');
    const good = await upload(app, agent, await makePdf([['Fine text']]), 'fine.pdf');

    await processNextJob(deps, 'w');
    await processNextJob(deps, 'w');

    const badDetail = await agent.get(`/documents/${bad.document.id}`);
    expect(badDetail.body.latestVersion).toMatchObject({
      status: 'failed',
      error: 'unreadable_file',
    });
    const goodDetail = await agent.get(`/documents/${good.document.id}`);
    expect(goodDetail.body.latestVersion.status).toBe('ready');
    const jobs = await ownerQuery().query('select status, attempts from jobs order by created_at');
    expect(jobs.rows).toEqual([
      { status: 'failed', attempts: 1 },
      { status: 'done', attempts: 1 },
    ]);
  });

  it('retries a transient failure later instead of failing the document', async () => {
    let calls = 0;
    const base = createHashEmbedder();
    const flaky: Embedder = {
      model: base.model,
      dims: base.dims,
      async embed(texts) {
        calls++;
        if (calls === 1) throw new Error('connection reset');
        return base.embed(texts);
      },
    };
    const { app, deps } = await setup({ embedder: flaky });
    const { agent } = await signedIn(app, 'a@example.com');
    const { document } = await upload(app, agent, await makePdf([['Text']]), 'a.pdf');

    await processNextJob(deps, 'w');
    const waiting = await ownerQuery().query(
      'select status, attempts, run_after > now() as later from jobs',
    );
    expect(waiting.rows).toEqual([{ status: 'queued', attempts: 1, later: true }]);
    expect((await agent.get(`/documents/${document.id}`)).body.latestVersion.status).toBe('queued');

    await ownerQuery().query('update jobs set run_after = now()');
    await processNextJob(deps, 'w');
    expect((await agent.get(`/documents/${document.id}`)).body.latestVersion.status).toBe('ready');
  });

  it('indexes a text file with a stray NUL byte past its first 8 KB', async () => {
    const { app, deps } = await setup();
    const { agent } = await signedIn(app, 'a@example.com');
    const text = `${'Notes about the flood cover. '.repeat(400)}\u0000The deductible is 2,500.`;
    const { document } = await upload(app, agent, Buffer.from(text, 'utf8'), 'notes.txt');
    await processNextJob(deps, 'w');
    const detail = await agent.get(`/documents/${document.id}`);
    expect(detail.body.currentVersion?.status).toBe('ready');
    const all = (await passages()).map((p) => p.content).join('');
    expect(all).toContain('The deductible is 2,500.');
    expect(all).not.toContain('\u0000');
  });

  it('reports that there was nothing to do when the queue is empty', async () => {
    const { deps } = await setup();
    expect(await processNextJob(deps, 'w')).toBe(false);
  });
});
