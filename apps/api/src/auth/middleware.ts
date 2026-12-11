import { parseCookie } from 'cookie';
import type { Request, RequestHandler } from 'express';
import type { Db } from '../db/client';
import { findSessionUser, SESSION_COOKIE } from './sessions';

export function sessionToken(req: Request): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  return parseCookie(header)[SESSION_COOKIE] || undefined;
}

/** Rejects with 401 unless the request carries a live session; sets req.user. */
export function requireUser(db: Db): RequestHandler {
  return async (req, res, next) => {
    const token = sessionToken(req);
    const user = token ? await findSessionUser(db, token) : null;
    if (!user) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    req.user = user;
    next();
  };
}
