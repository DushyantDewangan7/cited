import { PROXY_HEADER } from '@cited/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { makeApp, testConfig } from './helpers';

// Deployed, the API's address is public (a Lambda function URL), but only the web app's proxy
// may use it: the proxy sends a secret, and anyone else is answered as if nothing were there.
const SECRET = 'a-proxy-secret-long-enough-to-guess-at-never';

describe('the API behind the web proxy', () => {
  it('answers a request without the secret as it answers a path that does not exist', async () => {
    const { app } = await makeApp({ config: testConfig({ PROXY_SECRET: SECRET }) });
    for (const secret of [undefined, 'not-the-secret']) {
      const req = request(app).get('/documents');
      const res = secret ? await req.set(PROXY_HEADER, secret) : await req;
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'not_found' });
    }
  });

  it('lets the proxy through', async () => {
    const { app } = await makeApp({ config: testConfig({ PROXY_SECRET: SECRET }) });
    const res = await request(app).get('/documents').set(PROXY_HEADER, SECRET);
    expect(res.status).toBe(401);
  });

  it('keeps the health check open for the Lambda adapter', async () => {
    const { app } = await makeApp({ config: testConfig({ PROXY_SECRET: SECRET }) });
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
  });

  it('asks for nothing when no secret is set, as in local runs', async () => {
    const { app } = await makeApp();
    const res = await request(app).get('/documents');
    expect(res.status).toBe(401);
  });

  it('refuses to start with a secret short enough to guess', () => {
    expect(() => testConfig({ PROXY_SECRET: 'short' })).toThrow();
  });
});
