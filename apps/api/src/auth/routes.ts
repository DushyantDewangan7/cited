import {
  type AccountDeletionDto,
  DeleteAccountBody,
  LoginBody,
  SignupBody,
  type UserDto,
} from '@cited/shared';
import { count, eq } from 'drizzle-orm';
import { type CookieOptions, type Response, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { AppDeps } from '../app';
import { chats, chunks, documents, documentVersions, fileDeletions, users } from '../db/schema';
import { withUser } from '../db/withUser';
import { sweepFiles } from '../files/sweeper';
import { HttpError } from '../http/errors';
import { createRateStore } from '../http/rateStore';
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

  const windowMs = 15 * 60 * 1000;
  const limiter = rateLimit({
    windowMs,
    limit: 20,
    // One count for every server, so many Lambda instances can't each allow 20.
    store: createRateStore(db, windowMs),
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

  // Deletes the account and everything in it. The password is asked again: a session left open
  // on a shared computer shouldn't be enough to erase someone's documents.
  router.delete('/account', limiter, requireUser(db), async (req, res) => {
    const userId = req.user?.id ?? '';
    const body = parseBody(DeleteAccountBody, req.body);
    const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) throw new HttpError(401, 'unauthenticated');
    if (!(await verifyPassword(user.passwordHash, body.password))) {
      throw new HttpError(400, 'wrong_password', "That password isn't right.");
    }
    const removed: AccountDeletionDto = await withUser(db, userId, async (tx) => {
      const tally = async (
        table: typeof documents | typeof documentVersions | typeof chunks | typeof chats,
      ) => (await tx.select({ n: count() }).from(table))[0]?.n ?? 0;
      const summary = {
        documents: await tally(documents),
        versions: await tally(documentVersions),
        passages: await tally(chunks),
        chats: await tally(chats),
      };
      await tx.insert(fileDeletions).values({ userId, versionId: null });
      // Everything the user owns references the user row and goes with it, sessions included.
      await tx.delete(users).where(eq(users.id, userId));
      return summary;
    });
    // The account is gone; files the store refuses are retried by the worker, started now.
    const left = await sweepFiles(db, deps.store, { userId }).catch(() => 1);
    if (left > 0) await deps.kick('sweep');
    res.clearCookie(SESSION_COOKIE, cookieBase);
    res.json(removed);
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
