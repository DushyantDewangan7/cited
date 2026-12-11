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
const BATCH = 100;

/**
 * Gemini embeddings at 1536 dimensions. Passages and questions are embedded as such
 * (RETRIEVAL_DOCUMENT / RETRIEVAL_QUERY), which Gemini tunes for search.
 */
export function createGeminiEmbedder(ai: GoogleGenAI, model: string, dims = DIMS): Embedder {
  return {
    model: `${model}@${dims}`,
    dims,
    async embed(texts, kind = 'document') {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const batch = texts.slice(i, i + BATCH).map((t) => t.trim() || '(empty)');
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
