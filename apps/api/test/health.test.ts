import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { makeApp } from './helpers';

describe('GET /health', () => {
  it('reports the API and its database as up', async () => {
    const { app } = await makeApp();
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, db: true });
  });

  it('answers unknown routes with a JSON 404', async () => {
    const { app } = await makeApp();
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not_found' });
  });
});
