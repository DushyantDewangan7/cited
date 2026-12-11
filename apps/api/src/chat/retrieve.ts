/** One retrieved chunk with its provenance and scores. Retrieval itself arrives with the search task. */
export type Passage = {
  chunkId: string;
  documentId: string;
  versionId: string;
  versionNo: number;
  title: string;
  pageStart: number | null;
  pageEnd: number | null;
  headingPath: string | null;
  kind: 'text' | 'table';
  content: string;
  /** Cosine similarity to the question, 0..1; 0 for keyword-only hits. The gate reads this. */
  similarity: number;
  /** Reciprocal-rank-fusion score. Orders results only; never a relevance threshold. */
  rrf: number;
};
