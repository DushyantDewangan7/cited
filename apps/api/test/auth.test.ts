import { createHash } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeApp, ownerQuery, resetDb, testConfig } from './helpers';

const password = 'correct horse battery';

function sessionCookie(res: request.Response): string | undefined {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  return raw?.find((c) => c.startsWith('cited_session='));
}

describe('accounts and sessions', () => {
  beforeEach(resetDb);

  it('signs up, sets an httpOnly SameSite=Lax session cookie, and remembers the user', async () => {
    const { app } = await makeApp();
    const agent = request.agent(app);
    const res = await agent.post('/auth/signup').send({ email: 'ana@example.com', password });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ email: 'ana@example.com' });
    const cookie = sessionCookie(res);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).not.toMatch(/Secure/i);

    const me = await agent.get('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body).toEqual(res.body);
  });

  it('marks the cookie Secure when COOKIE_SECURE is on', async () => {
    const { app } = await makeApp({ config: testConfig({ COOKIE_SECURE: 'true' }) });
    const res = await request(app)
      .post('/auth/signup')
      .send({ email: 'sec@example.com', password });
    expect(sessionCookie(res)).toMatch(/Secure/i);
  });

  it('treats email addresses case-insensitively', async () => {
    const { app } = await makeApp();
    await request(app).post('/auth/signup').send({ email: ' Ana@Example.COM ', password });
    const login = await request(app)
      .post('/auth/login')
      .send({ email: 'ana@example.com', password });
    expect(login.status).toBe(200);
    const again = await request(app)
      .post('/auth/signup')
      .send({ email: 'ANA@example.com', password });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('email_taken');
  });

  it('rejects a short password with a field message', async () => {
    const { app } = await makeApp();
    const res = await request(app)
      .post('/auth/signup')
      .send({ email: 'b@example.com', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_body');
    expect(res.body.fields.password).toBeTruthy();
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const { app } = await makeApp();
    await request(app).post('/auth/signup').send({ email: 'c@example.com', password });
    const wrong = await request(app)
      .post('/auth/login')
      .send({ email: 'c@example.com', password: 'nope-nope-nope' });
    const unknown = await request(app)
      .post('/auth/login')
      .send({ email: 'who@example.com', password });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual({ error: 'invalid_credentials' });
    expect(unknown.body).toEqual(wrong.body);
  });

  it('signs out: the old cookie stops working', async () => {
    const { app } = await makeApp();
    const agent = request.agent(app);
    await agent.post('/auth/signup').send({ email: 'd@example.com', password });
    const out = await agent.post('/auth/logout');
    expect(out.status).toBe(204);
    expect((await agent.get('/auth/me')).status).toBe(401);
  });

  it('refuses an expired session', async () => {
    const { app } = await makeApp();
    const agent = request.agent(app);
    await agent.post('/auth/signup').send({ email: 'e@example.com', password });
    await ownerQuery().query("update sessions set expires_at = now() - interval '1 minute'");
    const me = await agent.get('/auth/me');
    expect(me.status).toBe(401);
    expect(me.body).toEqual({ error: 'unauthenticated' });
  });

  it('stores only a hash of the session token', async () => {
    const { app } = await makeApp();
    const res = await request(app).post('/auth/signup').send({ email: 'f@example.com', password });
    const token = decodeURIComponent(sessionCookie(res)?.split(';')[0]?.split('=')[1] ?? '');
    const { rows } = await ownerQuery().query<{ token_hash: string }>(
      'select token_hash from sessions',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash).not.toBe(token);
    expect(rows[0]?.token_hash).toBe(createHash('sha256').update(token).digest('hex'));
  });

  it('stores passwords as argon2id hashes', async () => {
    const { app } = await makeApp();
    await request(app).post('/auth/signup').send({ email: 'g@example.com', password });
    const { rows } = await ownerQuery().query<{ password_hash: string }>(
      'select password_hash from users',
    );
    expect(rows[0]?.password_hash).toMatch(/^\$argon2id\$/);
  });

  it('blocks state-changing requests from another origin', async () => {
    const { app } = await makeApp();
    const res = await request(app)
      .post('/auth/signup')
      .set('Origin', 'https://evil.example')
      .send({ email: 'h@example.com', password });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'bad_origin' });
  });

  it('answers malformed JSON with 400, not 500', async () => {
    const { app } = await makeApp();
    const res = await request(app)
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email":');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'invalid_json' });
  });
});
