import { setTimeout as sleep } from 'node:timers/promises';
import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import {
  anthropicCompatibleProvider,
  createLlmChain,
  type LlmProvider,
  LlmStalledError,
  LlmUnavailableError,
} from '../src/ai/llm';

type Behaviour = 'ok' | 'fail' | 'hang' | 'rate-limited' | 'fail-after-first' | 'empty';

function provider(id: string, behaviour: Behaviour, calls: string[] = []): LlmProvider {
  return {
    id,
    async *stream(_req, signal) {
      calls.push(id);
      if (behaviour === 'fail') throw new Error('boom');
      if (behaviour === 'rate-limited') throw Object.assign(new Error('quota'), { status: 429 });
      if (behaviour === 'hang') {
        await sleep(5_000, undefined, { signal });
        return;
      }
      if (behaviour === 'empty') return;
      yield `${id} says `;
      if (behaviour === 'fail-after-first') throw new Error('dropped mid-answer');
      yield 'hello';
    },
  };
}

const request = { system: 's', prompt: 'p', maxTokens: 64 };

async function collect(chain: ReturnType<typeof createLlmChain>) {
  const chunks: { model: string; text: string }[] = [];
  for await (const chunk of chain.stream(request)) chunks.push(chunk);
  return chunks;
}

describe('createLlmChain', () => {
  it('uses the first provider when it answers', async () => {
    const chain = createLlmChain([provider('gemini', 'ok'), provider('glm', 'ok')], {
      firstTokenTimeoutMs: 1_000,
    });
    const chunks = await collect(chain);
    expect(chunks.map((c) => c.text).join('')).toBe('gemini says hello');
    expect(new Set(chunks.map((c) => c.model))).toEqual(new Set(['gemini']));
  });

  it('falls back when the first provider fails before answering, and says why', async () => {
    const skipped: { id: string; reason: string }[] = [];
    const chain = createLlmChain([provider('gemini', 'fail'), provider('glm', 'ok')], {
      firstTokenTimeoutMs: 1_000,
      onSkip: (id, reason) => skipped.push({ id, reason }),
    });
    expect((await collect(chain)).map((c) => c.text).join('')).toBe('glm says hello');
    expect(skipped).toEqual([{ id: 'gemini', reason: 'Error' }]);
  });

  it('names a timeout and a rate limit as the reason for skipping', async () => {
    const skipped: string[] = [];
    const chain = createLlmChain(
      [provider('slow', 'hang'), provider('limited', 'rate-limited'), provider('glm', 'ok')],
      { firstTokenTimeoutMs: 50, onSkip: (id, reason) => skipped.push(`${id}:${reason}`) },
    );
    await collect(chain);
    expect(skipped).toEqual(['slow:timeout', 'limited:rate_limited']);
  });

  it('falls back when the first provider sends nothing in time', async () => {
    const chain = createLlmChain([provider('gemini', 'hang'), provider('glm', 'ok')], {
      firstTokenTimeoutMs: 50,
    });
    const started = Date.now();
    expect((await collect(chain))[0]?.model).toBe('glm');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('treats an empty answer as unavailable', async () => {
    const chain = createLlmChain([provider('gemini', 'empty'), provider('glm', 'ok')], {
      firstTokenTimeoutMs: 1_000,
    });
    expect((await collect(chain))[0]?.model).toBe('glm');
  });

  it('never switches models once an answer has started', async () => {
    const chain = createLlmChain([provider('gemini', 'fail-after-first'), provider('glm', 'ok')], {
      firstTokenTimeoutMs: 1_000,
    });
    await expect(collect(chain)).rejects.toThrow('dropped mid-answer');
  });

  it('ends an answer that stalls after it has started, keeping what arrived', async () => {
    const stalls: LlmProvider = {
      id: 'stalls',
      async *stream(_req, signal) {
        yield 'The flood deductible ';
        await sleep(5_000, undefined, { signal });
        yield 'never';
      },
    };
    const chain = createLlmChain([stalls], { firstTokenTimeoutMs: 1_000, stallTimeoutMs: 50 });
    const got: string[] = [];
    const run = (async () => {
      for await (const chunk of chain.stream(request)) got.push(chunk.text);
    })();
    await expect(run).rejects.toBeInstanceOf(LlmStalledError);
    expect(got).toEqual(['The flood deductible ']);
  });

  it('stops the model when the reader stops early', async () => {
    let aborted = false;
    const long: LlmProvider = {
      id: 'long',
      async *stream(_req, signal) {
        signal.addEventListener('abort', () => {
          aborted = true;
        });
        for (let i = 0; i < 100; i++) yield `piece ${i} `;
      },
    };
    const chain = createLlmChain([long], { firstTokenTimeoutMs: 1_000 });
    for await (const _ of chain.stream(request)) break;
    expect(aborted).toBe(true);
  });

  it('skips a rate-limited provider until its cooldown ends', async () => {
    const calls: string[] = [];
    let now = 0;
    const chain = createLlmChain(
      [provider('gemini', 'rate-limited', calls), provider('glm', 'ok', calls)],
      { firstTokenTimeoutMs: 1_000, cooldownMs: 60_000, now: () => now },
    );
    await collect(chain);
    await collect(chain);
    expect(calls).toEqual(['gemini', 'glm', 'glm']);
    now = 61_000;
    await collect(chain);
    expect(calls).toEqual(['gemini', 'glm', 'glm', 'gemini', 'glm']);
  });

  it('reports when every provider is unavailable', async () => {
    const chain = createLlmChain([provider('gemini', 'fail'), provider('glm', 'fail')], {
      firstTokenTimeoutMs: 1_000,
    });
    await expect(collect(chain)).rejects.toBeInstanceOf(LlmUnavailableError);
  });

  it('completes a whole answer and says which model wrote it', async () => {
    const chain = createLlmChain([provider('gemini', 'fail'), provider('glm', 'ok')], {
      firstTokenTimeoutMs: 1_000,
    });
    expect(await chain.complete(request)).toEqual({ text: 'glm says hello', model: 'glm' });
  });
});

describe('anthropicCompatibleProvider', () => {
  it('ends with an error when the model hit its token limit, after what it wrote', async () => {
    const client = {
      messages: {
        stream: () =>
          (async function* () {
            yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Cut ' } };
            yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'off' } };
            yield { type: 'message_delta', delta: { stop_reason: 'max_tokens' } };
          })(),
      },
    } as unknown as Anthropic;
    const got: string[] = [];
    const run = (async () => {
      for await (const t of anthropicCompatibleProvider(client, 'glm-x').stream(
        request,
        new AbortController().signal,
      ))
        got.push(t);
    })();
    await expect(run).rejects.toThrow(/max_tokens/);
    expect(got.join('')).toBe('Cut off');
  });
});
