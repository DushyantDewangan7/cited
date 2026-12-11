import type Anthropic from '@anthropic-ai/sdk';
import type { GoogleGenAI } from '@google/genai';

export type LlmRequest = {
  system: string;
  prompt: string;
  maxTokens: number;
  signal?: AbortSignal;
};

/** One model behind one API. Streams text pieces; throws when it can't answer. */
export interface LlmProvider {
  readonly id: string;
  stream(req: LlmRequest, signal: AbortSignal): AsyncIterable<string>;
}

/** A chain of providers that behaves like one model. */
export interface Llm {
  stream(req: LlmRequest): AsyncGenerator<{ model: string; text: string }>;
  complete(req: LlmRequest): Promise<{ text: string; model: string }>;
}

export class LlmUnavailableError extends Error {
  constructor(readonly causes: unknown[]) {
    super('No model provider could answer');
  }
}

class FirstTokenTimeout extends Error {}

/** The model stopped sending partway through an answer; what it sent before stands. */
export class LlmStalledError extends Error {
  constructor(readonly model: string) {
    super(`${model} stopped sending partway through the answer`);
  }
}

/** Waits for the next piece, failing with LlmStalledError after `ms` of silence. */
async function nextWithin<T>(
  it: AsyncIterator<T>,
  ms: number,
  model: string,
): Promise<IteratorResult<T>> {
  let timer: NodeJS.Timeout | undefined;
  const next = it.next();
  // The losing promise still settles later (the provider is aborted); nobody needs that result.
  next.catch(() => undefined);
  try {
    return await Promise.race([
      next,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new LlmStalledError(model)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function isRateLimit(err: unknown): boolean {
  return (err as { status?: number })?.status === 429;
}

/**
 * Tries providers in order. A provider is skipped when it fails, returns nothing, or sends no
 * text within `firstTokenTimeoutMs`; a rate-limited one sits out `cooldownMs`. Once text has
 * started flowing the chain is committed to that provider: a later failure is an error, never a
 * silent switch to a different model halfway through an answer. A provider that goes quiet for
 * `stallTimeoutMs` mid-answer ends it with LlmStalledError, and one whose reader stops early is
 * aborted, so it stops generating.
 */
export function createLlmChain(
  providers: LlmProvider[],
  opts: {
    firstTokenTimeoutMs: number;
    stallTimeoutMs?: number;
    cooldownMs?: number;
    now?: () => number;
    /** Called when a provider is passed over: 'timeout', 'rate_limited', or the error's name. */
    onSkip?: (providerId: string, reason: string) => void;
  },
): Llm {
  const cooldownMs = opts.cooldownMs ?? 60_000;
  const stallTimeoutMs = opts.stallTimeoutMs ?? 30_000;
  const now = opts.now ?? Date.now;
  const coolingUntil = new Map<string, number>();

  async function* stream(req: LlmRequest): AsyncGenerator<{ model: string; text: string }> {
    const failures: unknown[] = [];
    for (const provider of providers) {
      if ((coolingUntil.get(provider.id) ?? 0) > now()) continue;
      const attempt = new AbortController();
      const relay = () => attempt.abort();
      req.signal?.addEventListener('abort', relay);
      const it = provider.stream(req, attempt.signal)[Symbol.asyncIterator]();
      let first: IteratorResult<string>;
      let timer: NodeJS.Timeout | undefined;
      try {
        const firstText = (async () => {
          let r = await it.next();
          while (!r.done && !r.value) r = await it.next();
          return r;
        })();
        firstText.catch(() => undefined);
        first = await Promise.race([
          firstText,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new FirstTokenTimeout()), opts.firstTokenTimeoutMs);
          }),
        ]);
        if (first.done) throw new Error(`${provider.id} returned an empty answer`);
      } catch (err) {
        attempt.abort();
        req.signal?.removeEventListener('abort', relay);
        if (req.signal?.aborted) throw err;
        if (isRateLimit(err)) coolingUntil.set(provider.id, now() + cooldownMs);
        const status = (err as { status?: number })?.status;
        opts.onSkip?.(
          provider.id,
          err instanceof FirstTokenTimeout
            ? 'timeout'
            : isRateLimit(err)
              ? 'rate_limited'
              : `${(err as Error)?.name ?? 'Error'}${status ? ` ${status}` : ''}`,
        );
        failures.push(err);
        continue;
      } finally {
        clearTimeout(timer);
      }
      let finished = false;
      try {
        yield { model: provider.id, text: first.value };
        for (;;) {
          const r = await nextWithin(it, stallTimeoutMs, provider.id);
          if (r.done) break;
          if (r.value) yield { model: provider.id, text: r.value };
        }
        finished = true;
        return;
      } finally {
        req.signal?.removeEventListener('abort', relay);
        // Stalled, failed, or the reader stopped early: stop the model generating.
        if (!finished) {
          attempt.abort();
          void it.return?.(undefined)?.catch(() => undefined);
        }
      }
    }
    throw new LlmUnavailableError(failures);
  }

  return {
    stream,
    async complete(req) {
      let text = '';
      let model = '';
      for await (const chunk of stream(req)) {
        text += chunk.text;
        model = chunk.model;
      }
      return { text, model };
    },
  };
}

// Ways to keep thinking to a minimum, most preferred first. Gemini models disagree on which they
// accept (3.8 Flash refuses "minimal", 3.5 Flash-Lite refuses a zero budget), so each model
// learns its own on first use.
const THINKING: (Record<string, unknown> | undefined)[] = [
  { thinkingLevel: 'minimal' },
  { thinkingBudget: 0 },
  undefined,
];

/**
 * Runs a Gemini call with the least thinking its model accepts. The first call tries each
 * setting in turn (a 400 means "not this one"); the one that works is kept for later calls.
 */
export function minimalThinking(): <T>(
  call: (thinking: Record<string, unknown> | undefined) => Promise<T>,
) => Promise<T> {
  let known: number | null = null;
  return async (call) => {
    const options = known === null ? THINKING.map((_, i) => i) : [known];
    for (const [n, index] of options.entries()) {
      try {
        const result = await call(THINKING[index]);
        known = index;
        return result;
      } catch (err) {
        const badRequest = (err as { status?: number }).status === 400;
        if (badRequest && known === null && n < options.length - 1) continue;
        throw err;
      }
    }
    throw new Error('no thinking setting to try');
  };
}

/** Gemini through Google's SDK, with as little thinking as the model allows: it costs seconds. */
export function geminiProvider(ai: GoogleGenAI, model: string): LlmProvider {
  const withThinking = minimalThinking();
  return {
    id: model,
    async *stream(req, signal) {
      const response = await withThinking((thinking) =>
        ai.models.generateContentStream({
          model,
          contents: [{ role: 'user', parts: [{ text: req.prompt }] }],
          config: {
            systemInstruction: req.system,
            maxOutputTokens: req.maxTokens,
            ...(thinking ? { thinkingConfig: thinking } : {}),
            abortSignal: signal,
          },
        }),
      );
      let finish: string | undefined;
      for await (const chunk of response) {
        const text = chunk.text;
        if (text) yield text;
        finish = chunk.candidates?.[0]?.finishReason ?? finish;
      }
      // Cut off by the token limit or stopped by a filter: what was written so far isn't the
      // whole answer. Failing here (after it streamed) keeps it, marked incomplete.
      if (finish && finish !== 'STOP' && finish !== 'FINISH_REASON_UNSPECIFIED') {
        throw new Error(`${model} stopped early: ${finish}`);
      }
    },
  };
}

/** A model behind an Anthropic-compatible endpoint, such as GLM through a LiteLLM proxy. */
export function anthropicCompatibleProvider(client: Anthropic, model: string): LlmProvider {
  return {
    id: model,
    async *stream(req, signal) {
      const stream = client.messages.stream(
        {
          model,
          max_tokens: req.maxTokens,
          system: req.system,
          messages: [{ role: 'user', content: req.prompt }],
        },
        { signal },
      );
      let stop: string | null | undefined;
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          if (event.delta.text) yield event.delta.text;
        } else if (event.type === 'message_delta') {
          stop = event.delta.stop_reason ?? stop;
        }
      }
      // Cut off at the token limit: what was written so far isn't the whole answer.
      if (stop === 'max_tokens') throw new Error(`${model} stopped early: max_tokens`);
    },
  };
}

/** "gemini:gemini-3.8-flash,glm:glm-5" → [{ kind: 'gemini', model }, …]. */
export function parseChain(spec: string): { kind: 'gemini' | 'glm'; model: string }[] {
  return spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const [kind, ...rest] = entry.split(':');
      const model = rest.join(':').trim();
      if ((kind !== 'gemini' && kind !== 'glm') || !model) {
        throw new Error(`LLM_CHAIN entry "${entry}" must look like gemini:<model> or glm:<model>`);
      }
      return { kind, model };
    });
}
