import OpenAI from 'openai';

/** Turns text into vectors. One model per index, never mixed: versions record which one they used. */
export interface Embedder {
  readonly model: string;
  readonly dims: number;
  embed(texts: string[]): Promise<number[][]>;
}

const DIMS = 1536;
const BATCH = 96;

export function createOpenAIEmbedder(apiKey: string, model: string): Embedder {
  const client = new OpenAI({ apiKey, maxRetries: 4, timeout: 60_000 });
  return {
    model,
    dims: DIMS,
    async embed(texts) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const input = texts.slice(i, i + BATCH).map((t) => t.trim() || '(empty)');
        const res = await client.embeddings.create({ model, input, encoding_format: 'float' });
        for (const d of [...res.data].sort((a, b) => a.index - b.index)) {
          if (d.embedding.length !== DIMS) {
            throw new Error(`${model} returned ${d.embedding.length} dimensions, expected ${DIMS}`);
          }
          out.push(d.embedding);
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
