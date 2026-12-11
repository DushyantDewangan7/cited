import { createHash, timingSafeEqual } from 'node:crypto';
import { PROXY_HEADER } from '@cited/shared';
import type { RequestHandler } from 'express';

/**
 * Only the web app's proxy may call the API: its address is public (a Lambda function URL), so
 * anyone else, sending no secret or the wrong one, gets what a path that doesn't exist gets.
 * That also keeps the client address the proxy forwards trustworthy for rate limits. Paths in
 * `open` need no secret: the health check the Lambda adapter polls before the first request.
 */
export function proxyOnly(secret: string, open: string[]): RequestHandler {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  const expected = digest(secret);
  return (req, res, next) => {
    if (open.includes(req.path) || timingSafeEqual(digest(req.get(PROXY_HEADER) ?? ''), expected)) {
      next();
      return;
    }
    res.status(404).json({ error: 'not_found' });
  };
}
