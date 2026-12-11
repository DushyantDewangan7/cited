/** Turns text into vectors. One model per index, never mixed. Implemented by the ingest task. */
export interface Embedder {
  readonly model: string;
  readonly dims: number;
  embed(texts: string[]): Promise<number[][]>;
}
