import { InvokeCommand, type LambdaClient } from '@aws-sdk/client-lambda';
import { log } from '../lib/log';

/**
 * Starts the indexing worker. In the serverless deployment the worker is its own Lambda, which
 * runs only when something asks it to: an upload, a retry, the document list noticing work
 * still waiting (a crashed or timed-out run, a retry whose wait has passed), or a delete whose
 * files the store refused. Locally the in-process worker polls on its own, so this does nothing.
 */
export type WorkerKick = (reason: 'upload' | 'poll' | 'sweep') => void | Promise<void>;

export const noKick: WorkerKick = () => undefined;

export function createLambdaKick(
  client: LambdaClient,
  functionName: string,
  now: () => number = Date.now,
): WorkerKick {
  let lastPoll = Number.NEGATIVE_INFINITY;
  return async (reason) => {
    // Polls come every 2 s from each open browser; one worker start per 30 s is plenty.
    if (reason === 'poll') {
      if (now() - lastPoll < 30_000) return;
      lastPoll = now();
    }
    try {
      await client.send(
        new InvokeCommand({
          FunctionName: functionName,
          InvocationType: 'Event',
          Payload: Buffer.from(JSON.stringify({ reason })),
        }),
      );
    } catch (err) {
      // The job is safely queued; the next poll starts the worker again.
      log.warn('worker_kick_failed', { reason, error: (err as Error)?.name ?? 'Error' });
    }
  };
}
