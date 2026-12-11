import type { ChatEvent } from '@cited/shared';
import type { Express } from 'express';
import type request from 'supertest';
import type { Llm, LlmRequest } from '../src/ai/llm';

/** A scripted model: replies by request, streams in small pieces, records every request. */
export function fakeLlm(
  reply: (req: LlmRequest) => string | Error,
  model = 'fake-model',
): Llm & { requests: LlmRequest[] } {
  const requests: LlmRequest[] = [];
  return {
    requests,
    async *stream(req) {
      requests.push(req);
      const out = reply(req);
      if (out instanceof Error) throw out;
      for (const piece of out.match(/[\s\S]{1,12}/g) ?? []) yield { model, text: piece };
    },
    async complete(req) {
      requests.push(req);
      const out = reply(req);
      if (out instanceof Error) throw out;
      return { text: out, model };
    },
  };
}

export const isRewrite = (req: LlmRequest) => req.prompt.includes('Latest question:');

/** Posts a question and reads the whole server-sent-event stream back. */
export async function ask(
  agent: ReturnType<typeof request.agent> | ReturnType<typeof request>,
  chatId: string,
  body: Record<string, unknown>,
): Promise<{ status: number; events: ChatEvent[]; json: Record<string, unknown> | null }> {
  const res = await (agent as ReturnType<typeof request.agent>)
    .post(`/chats/${chatId}/messages`)
    .send(body)
    .buffer(true)
    .parse((r, done) => {
      let data = '';
      r.setEncoding('utf8');
      r.on('data', (c: string) => {
        data += c;
      });
      r.on('end', () => done(null, data));
    });
  const text = String(res.body ?? '');
  if (res.status !== 200) return { status: res.status, events: [], json: JSON.parse(text || '{}') };
  const events = text
    .split('\n\n')
    .flatMap((block) => block.split('\n').filter((l) => l.startsWith('data:')))
    .map((l) => JSON.parse(l.slice(5)) as ChatEvent);
  return { status: res.status, events, json: null };
}

export type App = Express;
