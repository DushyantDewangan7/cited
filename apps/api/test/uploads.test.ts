import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { UploadStaging } from '../src/files/s3';
import { createDiskStore } from '../src/files/store';
import { makePdf, signedIn } from './fixtures';
import { makeApp, ownerQuery, resetDb, testConfig } from './helpers';

/** Stands in for S3: the test "uploads" by putting bytes where the browser's POST would. */
function fakeStaging() {
  const staged = new Map<string, Buffer>();
  const tickets: { userId: string; uploadId: string; maxBytes: number }[] = [];
  const staging: UploadStaging = {
    async createUpload(userId, uploadId, maxBytes) {
      tickets.push({ userId, uploadId, maxBytes });
      return {
        url: 'https://bucket.s3.example/',
        fields: { key: `uploads/${userId}/${uploadId}` },
      };
    },
    async readUpload(userId, uploadId) {
      return staged.get(`${userId}/${uploadId}`) ?? null;
    },
    async discardUpload(userId, uploadId) {
      staged.delete(`${userId}/${uploadId}`);
    },
  };
  return { staging, staged, tickets };
}

async function setup(opts: { staging?: boolean; perDay?: number } = {}) {
  const config = testConfig({ MAX_UPLOAD_MB: '5', MAX_UPLOADS_PER_DAY: String(opts.perDay ?? 30) });
  const fake = fakeStaging();
  const kicks: string[] = [];
  const { app, deps } = await makeApp({
    config,
    store: createDiskStore(config.FILES_DIR),
    staging: opts.staging === false ? null : fake.staging,
    kick: (reason) => {
      kicks.push(reason);
    },
  });
  return { app, deps, ...fake, kicks, filesDir: config.FILES_DIR };
}

describe('uploads straight to storage', () => {
  beforeEach(resetDb);

  it('registers a staged upload: queued, stored, staged copy discarded, worker started', async () => {
    const { app, staged, tickets, kicks, filesDir } = await setup();
    const { agent, userId } = await signedIn(app, 'a@example.com');
    const pdf = await makePdf([['The flood deductible is 2,500 per claim.']]);

    const ticket = await agent
      .post('/documents/uploads')
      .send({ filename: 'Policy.pdf', size: pdf.length });
    expect(ticket.status).toBe(201);
    expect(ticket.body).toMatchObject({ url: 'https://bucket.s3.example/' });
    expect(tickets).toEqual([
      { userId, uploadId: ticket.body.uploadId, maxBytes: 5 * 1024 * 1024 },
    ]);

    staged.set(`${userId}/${ticket.body.uploadId}`, pdf);
    const done = await agent
      .post(`/documents/uploads/${ticket.body.uploadId}/complete`)
      .send({ filename: 'Policy.pdf' });
    expect(done.status).toBe(201);
    expect(done.body.version).toMatchObject({ status: 'queued', filename: 'Policy.pdf' });
    expect(existsSync(join(filesDir, userId, done.body.version.id))).toBe(true);
    expect(staged.size).toBe(0);
    expect(kicks).toEqual(['upload']);
    const jobs = await ownerQuery().query('select status from jobs');
    expect(jobs.rows).toEqual([{ status: 'queued' }]);
  });

  it('registers a ticket once: completing it again finds nothing', async () => {
    const { app, staged } = await setup();
    const { agent, userId } = await signedIn(app, 'a@example.com');
    const pdf = await makePdf([['Uploaded once.']]);
    const ticket = await agent
      .post('/documents/uploads')
      .send({ filename: 'a.pdf', size: pdf.length });
    const complete = () =>
      agent.post(`/documents/uploads/${ticket.body.uploadId}/complete`).send({ filename: 'a.pdf' });
    staged.set(`${userId}/${ticket.body.uploadId}`, pdf);
    expect((await complete()).status).toBe(201);
    // S3 doesn't track a POST policy's use, so the same ticket can upload again within its life.
    staged.set(`${userId}/${ticket.body.uploadId}`, await makePdf([['A different file.']]));
    expect((await complete()).status).toBe(404);
  });

  it('counts tickets toward the daily limit, so a user cannot gather more than it allows', async () => {
    const { app } = await setup({ perDay: 2 });
    const { agent } = await signedIn(app, 'a@example.com');
    const ask = () => agent.post('/documents/uploads').send({ filename: 'a.pdf', size: 100 });
    expect((await ask()).status).toBe(201);
    expect((await ask()).status).toBe(201);
    const third = await ask();
    expect(third.status).toBe(429);
    expect(third.body.error).toBe('upload_limit');
  });

  it("doesn't give an upload back when its document is deleted", async () => {
    const { app, staged } = await setup({ perDay: 1 });
    const { agent, userId } = await signedIn(app, 'a@example.com');
    const pdf = await makePdf([['Uploaded, then deleted.']]);
    const ticket = await agent
      .post('/documents/uploads')
      .send({ filename: 'a.pdf', size: pdf.length });
    staged.set(`${userId}/${ticket.body.uploadId}`, pdf);
    const done = await agent
      .post(`/documents/uploads/${ticket.body.uploadId}/complete`)
      .send({ filename: 'a.pdf' });
    expect((await agent.delete(`/documents/${done.body.document.id}`)).status).toBe(200);
    const again = await agent.post('/documents/uploads').send({ filename: 'b.pdf', size: 100 });
    expect(again.status).toBe(429);
  });

  it('refuses a file over the size limit before handing out a ticket', async () => {
    const { app } = await setup();
    const { agent } = await signedIn(app, 'a@example.com');
    const res = await agent
      .post('/documents/uploads')
      .send({ filename: 'big.pdf', size: 6 * 1024 * 1024 });
    expect(res.status).toBe(413);
    expect(res.body.error).toBe('file_too_large');
  });

  it("answers 404 for an upload id with nothing staged under the caller's own id", async () => {
    const { app, staged } = await setup();
    const a = await signedIn(app, 'a@example.com');
    const b = await signedIn(app, 'b@example.com');
    const ticket = await a.agent.post('/documents/uploads').send({ filename: 'a.pdf', size: 100 });
    staged.set(`${a.userId}/${ticket.body.uploadId}`, await makePdf([['A only']]));
    const stolen = await b.agent
      .post(`/documents/uploads/${ticket.body.uploadId}/complete`)
      .send({ filename: 'a.pdf' });
    expect(stolen.status).toBe(404);
    expect(staged.size).toBe(1);
  });

  it('applies the same checks as a direct upload: duplicates are refused', async () => {
    const { app, staged } = await setup();
    const { agent, userId } = await signedIn(app, 'a@example.com');
    const pdf = await makePdf([['Same file twice']]);
    for (const expected of [201, 409]) {
      const ticket = await agent
        .post('/documents/uploads')
        .send({ filename: 'x.pdf', size: pdf.length });
      staged.set(`${userId}/${ticket.body.uploadId}`, pdf);
      const res = await agent
        .post(`/documents/uploads/${ticket.body.uploadId}/complete`)
        .send({ filename: 'x.pdf' });
      expect(res.status).toBe(expected);
    }
  });

  it('tells the browser to post the file itself when storage is the local disk', async () => {
    const { app } = await setup({ staging: false });
    const { agent } = await signedIn(app, 'a@example.com');
    const res = await agent.post('/documents/uploads').send({ filename: 'a.pdf', size: 100 });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('direct_upload');
  });

  it('starts the worker when the list shows a document still waiting, and on a retry', async () => {
    const { app, kicks } = await setup({ staging: false });
    const { agent } = await signedIn(app, 'a@example.com');
    await agent.post('/documents').attach('file', await makePdf([['Waiting']]), 'w.pdf');
    expect(kicks).toEqual(['upload']);
    await agent.get('/documents');
    expect(kicks).toEqual(['upload', 'poll']);
  });
});
