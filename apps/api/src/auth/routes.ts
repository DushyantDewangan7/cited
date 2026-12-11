import { LoginBody, SignupBody, type UserDto } from '@cited/shared';
import { eq } from 'drizzle-orm';
import { type CookieOptions, type Response, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { AppDeps } from '../app';
import { users } from '../db/schema';
import { HttpError } from '../http/errors';
import { parseBody } from '../http/validate';
import { requireUser, sessionToken } from './middleware';
import { burnPasswordCheck, hashPassword, verifyPassword } from './passwords';
import { createSession, deleteSession, SESSION_COOKIE } from './sessions';

const UNIQUE_VIOLATION = '23505';

function toDto(u: { id: string; email: string; createdAt: Date }): UserDto {
  return { id: u.id, email: u.email, createdAt: u.createdAt.toISOString() };
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === UNIQUE_VIOLATION || e?.cause?.code === UNIQUE_VIOLATION;
}

export function authRouter(deps: AppDeps): Router {
  const { db, config } = deps;
  const router = Router();
  const cookieBase: CookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.COOKIE_SECURE,
    path: '/',
  };

  async function startSession(res: Response, userId: string): Promise<void> {
    const { token, expiresAt } = await createSession(db, userId, config.SESSION_DAYS);
    res.cookie(SESSION_COOKIE, token, { ...cookieBase, expires: expiresAt });
  }

  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => config.NODE_ENV === 'test',
    handler: (_req, res) => {
      res
        .status(429)
        .json({ error: 'rate_limited', message: 'Too many attempts. Try again soon.' });
    },
  });

  router.post('/signup', limiter, async (req, res) => {
    const body = parseBody(SignupBody, req.body);
    const passwordHash = await hashPassword(body.password);
    let created: { id: string; email: string; createdAt: Date } | undefined;
    try {
      [created] = await db.insert(users).values({ email: body.email, passwordHash }).returning();
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new HttpError(409, 'email_taken', 'An account with this email already exists.');
      }
      throw err;
    }
    if (!created) throw new Error('user insert returned nothing');
    await startSession(res, created.id);
    res.status(201).json(toDto(created));
  });

  router.post('/login', limiter, async (req, res) => {
    const body = parseBody(LoginBody, req.body);
    const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
    const ok = user ? await verifyPassword(user.passwordHash, body.password) : false;
    if (!user) await burnPasswordCheck(body.password);
    if (!user || !ok) throw new HttpError(401, 'invalid_credentials');
    await startSession(res, user.id);
    res.json(toDto(user));
  });

  router.post('/logout', async (req, res) => {
    const token = sessionToken(req);
    if (token) await deleteSession(db, token);
    res.clearCookie(SESSION_COOKIE, cookieBase);
    res.status(204).end();
  });

  router.get('/me', requireUser(db), async (req, res) => {
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, req.user?.id ?? ''))
      .limit(1);
    if (!user) throw new HttpError(401, 'unauthenticated');
    res.json(toDto(user));
  });

  return router;
}
