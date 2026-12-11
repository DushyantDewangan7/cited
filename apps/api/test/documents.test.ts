import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createDiskStore } from '../src/files/store';
import { makePdf, signedIn } from './fixtures';
import { makeApp, ownerQuery, resetDb, testConfig } from './helpers';

async function appWithStore(overrides: Record<string, string> = {}) {
  const config = testConfig(overrides);
  return makeApp({ config, store: createDiskStore(config.FILES_DIR) });
}

describe('documents API', () => {
  beforeEach(resetDb);

  it('accepts a PDF, stores it privately and queues it for indexing', async () => {
    const { app, deps } = await appWithStore();
    const { agent, userId } = await signedIn(app, 'a@example.com');
    const pdf = await makePdf([['Flood damage is covered after a deductible of 2,500.']]);

    const res = await agent.post('/documents').attach('file', pdf, 'Home policy.pdf');
    expect(res.status).toBe(201);
    expect(res.body.document.title).toBe('Home policy.pdf');
    expect(res.body.version).toMatchObject({
      versionNo: 1,
      status: 'queued',
      mimeType: 'application/pdf',
    });

    const jobs = await ownerQuery().query('select status, user_id from jobs');
    expect(jobs.rows).toEqual([{ status: 'queued', user_id: userId }]);
    const stored = await deps.store.read(userId, res.body.version.id);
    expect(stored.equals(pdf)).toBe(true);
  });

  it('serves the original file back to its owner', async () => {
    const { app } = await appWithStore();
    const { agent } = await signedIn(app, 'a@example.com');
    const pdf = await makePdf([['Page one']]);
    const up = await agent.post('/documents').attach('file', pdf, 'Política 2025.pdf');
    const file = await agent
      .get(`/documents/${up.body.document.id}/versions/${up.body.version.id}/file`)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['content-disposition']).toContain(
      "filename*=UTF-8''Pol%C3%ADtica%202025.pdf",
    );
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect((file.body as Buffer).equals(pdf)).toBe(true);
  });

  it('answers 404, not a broken connection, when the stored file has gone missing', async () => {
    const { app, deps } = await appWithStore();
    const { agent, userId } = await signedIn(app, 'a@example.com');
    const up = await agent.post('/documents').attach('file', await makePdf([['Hi']]), 'a.pdf');
    await deps.store.removeVersion(userId, up.body.version.id);
    const res = await agent.get(
      `/documents/${up.body.document.id}/versions/${up.body.version.id}/file`,
    );
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('file_missing');
  });

  it('rejects malformed uploads as bad requests, not server errors', async () => {
    const { app } = await appWithStore();
    const { agent } = await signedIn(app, 'a@example.com');
    const pdf = await makePdf([['Hi']]);
    const two = await agent
      .post('/documents')
      .attach('file', pdf, 'a.pdf')
      .attach('file', pdf, 'b.pdf');
    expect(two.status).toBe(400);
    expect(two.body.error).toBe('invalid_upload');
    const wrongField = await agent.post('/documents').attach('document', pdf, 'a.pdf');
    expect(wrongField.status).toBe(400);
    expect(wrongField.body.error).toBe('invalid_upload');
  });

  it('keeps non-ASCII file names intact', async () => {
    const { app } = await appWithStore();
    const { agent } = await signedIn(app, 'a@example.com');
    await agent.post('/documents').attach('file', await makePdf([['x']]), 'Política 2025.pdf');
    const list = await agent.get('/documents');
    expect(list.body[0].title).toBe('Política 2025.pdf');
  });

  it('rejects an empty file', async () => {
    const { app } = await appWithStore();
    const { agent } = await signedIn(app, 'a@example.com');
    const res = await agent.post('/documents').attach('file', Buffer.alloc(0), 'empty.pdf');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('empty_file');
  });

  it('rejects a file over the size limit', async () => {
    const { app } = await appWithStore({ MAX_UPLOAD_MB: '1' });
    const { agent } = await signedIn(app, 'a@example.com');
    const big = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(1.5 * 1024 * 1024, 0x20)]);
    const res = await agent.post('/documents').attach('file', big, 'big.pdf');
    expect(res.status).toBe(413);
    expect(res.body.error).toBe('file_too_large');
  });

  it('rejects unsupported file types', async () => {
    const { app } = await appWithStore();
    const { agent } = await signedIn(app, 'a@example.com');
    const res = await agent
      .post('/documents')
      .attach('file', Buffer.from('MZ\x90\x00binary'), 'setup.exe');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('unsupported_type');
  });

  it('stores PDF bytes as a PDF even when named .txt', async () => {
    const { app } = await appWithStore();
    const { agent } = await signedIn(app, 'a@example.com');
    const res = await agent.post('/documents').attach('file', await makePdf([['x']]), 'report.txt');
    expect(res.status).toBe(201);
    expect(res.body.version.mimeType).toBe('application/pdf');
  });

  it('refuses the same file twice and points at the first copy', async () => {
    const { app } = await appWithStore();
    const { agent } = await signedIn(app, 'a@example.com');
    const pdf = await makePdf([['Same bytes']]);
    const first = await agent.post('/documents').attach('file', pdf, 'a.pdf');
    const second = await agent.post('/documents').attach('file', pdf, 'b.pdf');
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ error: 'duplicate', documentId: first.body.document.id });
  });

  it('handles two identical uploads racing each other without a 500', async () => {
    const { app } = await appWithStore();
    const { agent } = await signedIn(app, 'a@example.com');
    const pdf = await makePdf([['Racing bytes']]);
    const results = await Promise.all([
      agent.post('/documents').attach('file', pdf, 'one.pdf'),
      agent.post('/documents').attach('file', pdf, 'two.pdf'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const list = await agent.get('/documents');
    expect(list.body).toHaveLength(1);
  });

  it('adds a new version to an existing document', async () => {
    const { app } = await appWithStore();
    const { agent } = await signedIn(app, 'a@example.com');
    const v1 = await agent.post('/documents').attach('file', await makePdf([['v1']]), 'Policy.pdf');
    const v2 = await agent
      .post('/documents')
      .field('documentId', v1.body.document.id)
      .attach('file', await makePdf([['v2']]), 'Policy 2026.pdf');
    expect(v2.status).toBe(201);
    expect(v2.body.document.id).toBe(v1.body.document.id);
    expect(v2.body.version.versionNo).toBe(2);
    const detail = await agent.get(`/documents/${v1.body.document.id}`);
    expect(detail.body.versions.map((v: { versionNo: number }) => v.versionNo)).toEqual([2, 1]);
  });

  it('requires a signed-in user', async () => {
    const { app } = await appWithStore();
    const res = await request(app)
      .post('/documents')
      .attach('file', await makePdf([['x']]), 'a.pdf');
    expect(res.status).toBe(401);
  });

  it('answers 404 for everything belonging to someone else', async () => {
    const { app } = await appWithStore();
    const a = await signedIn(app, 'a@example.com');
    const b = await signedIn(app, 'b@example.com');
    const up = await a.agent
      .post('/documents')
      .attach('file', await makePdf([['secret']]), 's.pdf');
    const docId = up.body.document.id;
    const verId = up.body.version.id;

    expect((await b.agent.get('/documents')).body).toEqual([]);
    expect((await b.agent.get(`/documents/${docId}`)).status).toBe(404);
    expect((await b.agent.get(`/documents/${docId}/versions/${verId}/file`)).status).toBe(404);
    expect((await b.agent.post(`/documents/${docId}/versions/${verId}/retry`)).status).toBe(404);
    const newVersion = await b.agent
      .post('/documents')
      .field('documentId', docId)
      .attach('file', await makePdf([['b tries']]), 'x.pdf');
    expect(newVersion.status).toBe(404);
  });

  it('answers 404 for ids that are not UUIDs', async () => {
    const { app } = await appWithStore();
    const { agent } = await signedIn(app, 'a@example.com');
    expect((await agent.get('/documents/not-a-uuid')).status).toBe(404);
  });

  it('requeues a failed version, and only a failed one', async () => {
    const { app } = await appWithStore();
    const { agent } = await signedIn(app, 'a@example.com');
    const up = await agent.post('/documents').attach('file', await makePdf([['x']]), 'a.pdf');
    const url = `/documents/${up.body.document.id}/versions/${up.body.version.id}/retry`;
    expect((await agent.post(url)).status).toBe(409);

    await ownerQuery().query(
      "update document_versions set status = 'failed', error = 'unreadable_file'",
    );
    await ownerQuery().query("update jobs set status = 'failed', attempts = 3");
    const retry = await agent.post(url);
    expect(retry.status).toBe(202);
    const jobs = await ownerQuery().query('select status, attempts from jobs');
    expect(jobs.rows).toEqual([{ status: 'queued', attempts: 0 }]);
    const detail = await agent.get(`/documents/${up.body.document.id}`);
    expect(detail.body.versions[0]).toMatchObject({ status: 'queued', error: null });
  });
});
