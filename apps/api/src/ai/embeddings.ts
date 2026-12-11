import type { GoogleGenAI } from '@google/genai';

export type EmbedKind = 'document' | 'query';

/** Turns text into vectors. One model per index, never mixed: versions record which one they used. */
export interface Embedder {
  /** Recorded on every indexed version; retrieval only searches versions with the current value. */
  readonly model: string;
  readonly dims: number;
  embed(texts: string[], kind?: EmbedKind): Promise<number[][]>;
}

const DIMS = 1536;

export type GeminiEmbedderOptions = {
  dims?: number;
  /** Per-request token budget. Free-tier limits are per minute, so smaller requests pace better. */
  maxBatchTokens?: number;
  maxBatchItems?: number;
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
};

const estimateTokens = (text: string) => Math.ceil(text.length / 4);

/** Groups texts into requests that stay under the token budget (a text over it goes alone). */
function batchByTokens(texts: string[], maxTokens: number, maxItems: number): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let tokens = 0;
  for (const text of texts) {
    const size = estimateTokens(text);
    if (current.length > 0 && (tokens + size > maxTokens || current.length >= maxItems)) {
      batches.push(current);
      current = [];
      tokens = 0;
    }
    current.push(text);
    tokens += size;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** How long to wait before retrying: the delay the API asked for, else exponential backoff. */
export function retryDelayMs(err: unknown, attempt: number): number {
  const message = String((err as Error)?.message ?? '');
  const asked = /retry in ([\d.]+)s/i.exec(message) ?? /"retryDelay":\s*"([\d.]+)s"/.exec(message);
  if (asked?.[1]) return Math.ceil(Number(asked[1]) * 1000) + 500;
  return Math.min(60_000, 2_000 * 2 ** (attempt - 1));
}

/**
 * Gemini embeddings at 1536 dimensions. Passages and questions are embedded as such
 * (RETRIEVAL_DOCUMENT / RETRIEVAL_QUERY), which Gemini tunes for search. Rate limits and
 * server errors are waited out per request, so a long document resumes where it stopped instead
 * of starting over; a request the API rejects as invalid fails at once.
 */
export function createGeminiEmbedder(
  ai: GoogleGenAI,
  model: string,
  opts: GeminiEmbedderOptions = {},
): Embedder {
  const dims = opts.dims ?? DIMS;
  const maxAttempts = opts.maxAttempts ?? 6;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  return {
    model: `${model}@${dims}`,
    dims,
    async embed(texts, kind = 'document') {
      const out: number[][] = [];
      const inputs = texts.map((t) => t.trim() || '(empty)');
      for (const batch of batchByTokens(
        inputs,
        opts.maxBatchTokens ?? 20_000,
        opts.maxBatchItems ?? 100,
      )) {
        for (let attempt = 1; ; attempt++) {
          try {
            const res = await ai.models.embedContent({
              model,
              contents: batch,
              config: {
                outputDimensionality: dims,
                taskType: kind === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT',
              },
            });
            const vectors = (res.embeddings ?? []).map((e) => e.values ?? []);
            if (vectors.length !== batch.length || vectors.some((v) => v.length !== dims)) {
              throw new Error(`${model} returned an unexpected embedding shape`);
            }
            out.push(...vectors);
            break;
          } catch (err) {
            const status = (err as { status?: number }).status ?? 0;
            const transient = status === 429 || status >= 500;
            if (!transient || attempt >= maxAttempts) throw err;
            await sleep(retryDelayMs(err, attempt));
          }
        }
      }
      return out;
    },
  };
}

const STOP_WORDS = new Set(
  (
    'a an and are as at be by for from has have how i in is it its of on or that the this to was ' +
    'were what when where which who why will with you your do does did can could should would ' +
    'about any all there their they them than then these those not no yes if into our we us'
  ).split(' '),
);

function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Offline stand-in for tests and keyless local runs: hashed word and bigram counts,
 * L2-normalised, so texts sharing words are similar and unrelated texts score near zero.
 */
export function createHashEmbedder(dims = DIMS): Embedder {
  return {
    model: `hash-${dims}`,
    dims,
    async embed(texts) {
      return texts.map((text) => {
        const v = new Float64Array(dims);
        const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
          (w) => !STOP_WORDS.has(w),
        );
        const features = [...words, ...words.slice(1).map((w, i) => `${words[i]} ${w}`)];
        for (const f of features) v[fnv1a(f) % dims] = (v[fnv1a(f) % dims] ?? 0) + 1;
        let norm = 0;
        for (const x of v) norm += x * x;
        norm = Math.sqrt(norm);
        if (norm === 0) {
          v[0] = 1;
          return Array.from(v);
        }
        return Array.from(v, (x) => x / norm);
      });
    },
  };
}
