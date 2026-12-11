import type { GoogleGenAI } from '@google/genai';
import { describe, expect, it } from 'vitest';
import { geminiProvider } from '../src/ai/llm';

type Call = { thinkingConfig?: Record<string, unknown> };

/** A fake Gemini client that only accepts one thinking setting, like the real models do. */
function fakeGemini(accepts: (thinking: Record<string, unknown> | undefined) => boolean) {
  const calls: Call[] = [];
  const ai = {
    models: {
      async generateContentStream(params: { config: Call }) {
        calls.push({ thinkingConfig: params.config.thinkingConfig });
        if (!accepts(params.config.thinkingConfig)) {
          throw Object.assign(new Error('Request contains an invalid argument.'), { status: 400 });
        }
        return (async function* () {
          yield { text: 'Cover starts after 90 days [1].' };
        })();
      },
    },
  } as unknown as GoogleGenAI;
  return { ai, calls };
}

async function run(provider: ReturnType<typeof geminiProvider>) {
  let text = '';
  for await (const t of provider.stream(
    { system: 's', prompt: 'p', maxTokens: 64 },
    new AbortController().signal,
  )) {
    text += t;
  }
  return text;
}

describe('geminiProvider', () => {
  it('finds the thinking setting a model accepts and remembers it', async () => {
    const { ai, calls } = fakeGemini((t) => t?.thinkingBudget === 0);
    const provider = geminiProvider(ai, 'gemini-x');
    expect(await run(provider)).toBe('Cover starts after 90 days [1].');
    expect(calls.map((c) => c.thinkingConfig)).toEqual([
      { thinkingLevel: 'minimal' },
      { thinkingBudget: 0 },
    ]);
    await run(provider);
    expect(calls.at(-1)?.thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(calls).toHaveLength(3);
  });

  it('ends with an error when the model was cut off, after what it wrote', async () => {
    const ai = {
      models: {
        async generateContentStream() {
          return (async function* () {
            yield { text: 'The flood deductible is ', candidates: [{}] };
            yield { text: '2,500 per', candidates: [{ finishReason: 'MAX_TOKENS' }] };
          })();
        },
      },
    } as unknown as GoogleGenAI;
    const provider = geminiProvider(ai, 'gemini-x');
    const got: string[] = [];
    const run = (async () => {
      for await (const t of provider.stream(
        { system: 's', prompt: 'p', maxTokens: 64 },
        new AbortController().signal,
      ))
        got.push(t);
    })();
    await expect(run).rejects.toThrow(/MAX_TOKENS/);
    expect(got.join('')).toBe('The flood deductible is 2,500 per');
  });

  it('passes on errors that are not about the request shape', async () => {
    const ai = {
      models: {
        async generateContentStream() {
          throw Object.assign(new Error('Resource exhausted'), { status: 429 });
        },
      },
    } as unknown as GoogleGenAI;
    await expect(run(geminiProvider(ai, 'gemini-x'))).rejects.toMatchObject({ status: 429 });
  });
});
