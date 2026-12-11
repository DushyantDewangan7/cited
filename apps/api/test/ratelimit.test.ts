import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createRateStore } from '../src/http/rateStore';
import { makeApp, ownerQuery, resetDb, testConfig, testDb } from './helpers';

const WINDOW_MS = 15 * 60 * 1000;

describe('the sign-in attempt counter', () => {
  beforeEach(resetDb);

  it('counts attempts from every server together, as Lambda runs many at once', async () => {
    const one = createRateStore(testDb().db, WINDOW_MS);
    const two = createRateStore(testDb().db, WINDOW_MS);
    expect((await one.increment('203.0.113.7')).totalHits).toBe(1);
    expect((await two.increment('203.0.113.7')).totalHits).toBe(2);
    expect((await one.increment('198.51.100.1')).totalHits).toBe(1);
  });

  it('starts counting again once the window has passed', async () => {
    const store = createRateStore(testDb().db, WINDOW_MS);
    await store.increment('203.0.113.7');
    await store.increment('203.0.113.7');
    await ownerQuery().query("update rate_limits set reset_at = now() - interval '1 second'");
    const next = await store.increment('203.0.113.7');
    expect(next.totalHits).toBe(1);
    expect(next.resetTime?.getTime()).toBeGreaterThan(Date.now() + WINDOW_MS - 60_000);
  });

  it('refuses the 21st sign-in in 15 minutes, whichever server answered the others', async () => {
    const config = testConfig({ NODE_ENV: 'production' });
    const one = (await makeApp({ config })).app;
    const two = (await makeApp({ config })).app;
    const statuses: number[] = [];
    for (let n = 0; n < 21; n++) {
      const res = await request(n % 2 === 0 ? one : two)
        .post('/auth/login')
        .set('x-forwarded-for', '203.0.113.7')
        .send({ email: 'nobody@example.com', password: 'wrong password' });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 20).every((s) => s === 401)).toBe(true);
    expect(statuses[20]).toBe(429);
  });
});
