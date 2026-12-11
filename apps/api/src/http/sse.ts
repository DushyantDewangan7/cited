import type { ChatEvent } from '@cited/shared';
import type { Response } from 'express';

/**
 * Opens a server-sent-events response. no-transform keeps proxies and compression from
 * buffering the stream; a comment every 15 s keeps idle connections (and CDNs) from timing out.
 * `signal` aborts when the client goes away, so the model call can stop too.
 */
export function openSse(res: Response): {
  send(event: ChatEvent): void;
  close(): void;
  signal: AbortSignal;
} {
  const aborted = new AbortController();
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  res.write(': connected\n\n');
  const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
  let open = true;
  res.on('close', () => {
    clearInterval(ping);
    if (open) aborted.abort();
    open = false;
  });
  return {
    signal: aborted.signal,
    send(event) {
      if (open) res.write(`data: ${JSON.stringify(event)}\n\n`);
    },
    close() {
      clearInterval(ping);
      if (open) {
        open = false;
        res.end();
      }
    },
  };
}
