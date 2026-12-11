import type { ErrorRequestHandler, RequestHandler } from 'express';
import { log } from '../lib/log';

/** An error the client is meant to see: `{ error: code, message?, ...extra }` with this status. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message ?? code);
  }
}

export const notFound: RequestHandler = (_req, res) => {
  res.status(404).json({ error: 'not_found' });
};

type BodyParserError = Error & { type?: string; status?: number };

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (err instanceof HttpError) {
    const body: Record<string, unknown> = { error: err.code, ...err.extra };
    if (err.message !== err.code) body.message = err.message;
    res.status(err.status).json(body);
    return;
  }
  const parserType = (err as BodyParserError).type;
  if (parserType === 'entity.too.large') {
    res.status(413).json({ error: 'body_too_large' });
    return;
  }
  if (parserType === 'entity.parse.failed') {
    res.status(400).json({ error: 'invalid_json' });
    return;
  }
  // Message only: pg error details can carry parameter values.
  log.error('request_failed', {
    method: req.method,
    route: req.route?.path ?? null,
    error: (err as Error)?.name ?? 'Error',
    message: (err as Error)?.message?.slice(0, 200) ?? null,
  });
  res.status(500).json({ error: 'internal' });
};
