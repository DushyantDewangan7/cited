import type { RequestHandler } from 'express';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF guard on top of SameSite=Lax: a state-changing request that carries an Origin header
 * must come from the app's own origin. Requests without Origin (curl, server-to-server) pass;
 * they carry no ambient browser cookie risk.
 */
export function originCheck(appOrigin: string): RequestHandler {
  const allowed = new URL(appOrigin).origin;
  return (req, res, next) => {
    const origin = req.get('origin');
    if (!SAFE.has(req.method) && origin && origin !== allowed) {
      res.status(403).json({ error: 'bad_origin' });
      return;
    }
    next();
  };
}
