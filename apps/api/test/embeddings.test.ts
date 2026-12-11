import type { GoogleGenAI } from '@google/genai';
import { describe, expect, it } from 'vitest';
import { createGeminiEmbedder } from '../src/ai/embeddings';

type Request = { contents: string[] };

/** A fake Gemini embeddings endpoint: fails the calls listed in `failures`, then answers. */
function fakeAi(failures: Record<number, unknown> = {}) {
  const requests: Request[] = [];
  const ai = {
    models: {
      async embedContent(params: Request & { config: { outputDimensionality: number } }) {
        requests.push({ contents: params.contents });
        const failure = failures[requests.length];
        if (failure) throw failure;
        return {
          embeddings: params.contents.map(() => ({
            values: Array.from({ length: params.config.outputDimensionality }, () => 0.1),
          })),
        };
      },
    },
  } as unknown as GoogleGenAI;
  return { ai, requests };
}

const rateLimited = (message = 'Resource exhausted') =>
  Object.assign(new Error(message), { status: 429 });

describe('createGeminiEmbedder', () => {
  it('sizes each request by a token budget, not just a count', async () => {
    const { ai, requests } = fakeAi();
    const embedder = createGeminiEmbedder(ai, 'gemini-embedding-001', {
      maxBatchTokens: 1_000,
      sleep: async () => undefined,
    });
    const text = 'x'.repeat(1_600); // about 400 tokens each
    const vectors = await embedder.embed([text, text, text, text, text]);
    expect(vectors).toHaveLength(5);
    expect(requests.map((r) => r.contents.length)).toEqual([2, 2, 1]);
  });

  it('waits out a rate limit and retries only the batch that failed', async () => {
    const { ai, requests } = fakeAi({ 2: rateLimited() });
    const waits: number[] = [];
    const embedder = createGeminiEmbedder(ai, 'gemini-embedding-001', {
      maxBatchTokens: 1_000,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    const text = 'x'.repeat(1_600);
    const vectors = await embedder.embed([text, text, text, text]);
    expect(vectors).toHaveLength(4);
    expect(requests.map((r) => r.contents.length)).toEqual([2, 2, 2]);
    expect(waits).toHaveLength(1);
  });

  it('honours the delay the API asks for', async () => {
    const { ai } = fakeAi({
      1: rateLimited('{"error":{"details":[{"retryDelay":"37s"}]}} Please retry in 37.2s.'),
    });
    const waits: number[] = [];
    const embedder = createGeminiEmbedder(ai, 'gemini-embedding-001', {
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    await embedder.embed(['hello']);
    expect(waits[0]).toBeGreaterThanOrEqual(37_000);
    expect(waits[0]).toBeLessThanOrEqual(40_000);
  });

  it('gives up after its attempts are used, so the job can fail visibly', async () => {
    const failures = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [i + 1, rateLimited()]),
    );
    const { ai } = fakeAi(failures);
    const embedder = createGeminiEmbedder(ai, 'gemini-embedding-001', {
      maxAttempts: 3,
      sleep: async () => undefined,
    });
    await expect(embedder.embed(['hello'])).rejects.toMatchObject({ status: 429 });
  });

  it('does not retry a request the API rejects as invalid', async () => {
    const { ai, requests } = fakeAi({ 1: Object.assign(new Error('bad'), { status: 400 }) });
    const embedder = createGeminiEmbedder(ai, 'gemini-embedding-001', {
      sleep: async () => undefined,
    });
    await expect(embedder.embed(['hello'])).rejects.toMatchObject({ status: 400 });
    expect(requests).toHaveLength(1);
  });
});
