import { sql } from 'drizzle-orm';
import type { Tx } from '../db/withUser';

/** One retrieved chunk with its provenance and scores. */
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
  /** Cosine similarity to the question (absolute, about -1..1). The refusal gate reads this. */
  similarity: number;
  /** Reciprocal-rank-fusion score. Orders results only; never a relevance threshold. */
  rrf: number;
  /** From a version that is no longer the document's current one. */
  superseded: boolean;
};

export type RetrieveArgs = {
  embedding: number[];
  query: string;
  /** The embedding model that produced `embedding`; only versions indexed with it are searched. */
  model: string;
  documentId?: string;
  includeSuperseded?: boolean;
  limit?: number;
};

type Row = {
  chunk_id: string;
  document_id: string;
  version_id: string;
  version_no: number;
  title: string;
  page_start: number | null;
  page_end: number | null;
  heading_path: string | null;
  kind: 'text' | 'table';
  content: string;
  similarity: number;
  rrf: number;
  superseded: boolean;
};

/**
 * Hybrid search over the signed-in user's passages, in one query (run inside withUser).
 * - Vector half: the 50 nearest passages by cosine distance (exact search, no ANN index).
 * - Keyword half: the 50 best passages matching ANY of the question's words (OR, not AND).
 * - Fused by reciprocal rank (k = 60), which only orders them. Every returned passage gets its
 *   own cosine similarity, which is what the refusal gate reads.
 * Row-level security already limits rows to the user; the explicit filter lets Postgres use
 * the (user_id, version_id) index.
 */
export async function retrieve(tx: Tx, args: RetrieveArgs): Promise<Passage[]> {
  const vector = JSON.stringify(args.embedding);
  const documentId = args.documentId ?? null;
  const includeSuperseded = args.includeSuperseded ?? false;
  const limit = args.limit ?? 8;

  const result = await tx.execute<Row>(sql`
    with qv as (
      select ${vector}::vector as v
    ),
    scoped as (
      select c.id, c.embedding, c.tsv
      from chunks c
      join document_versions dv on dv.id = c.version_id
      join documents d on d.id = c.document_id
      where c.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        and dv.embedding_model = ${args.model}
        and (${includeSuperseded} or d.current_version_id = c.version_id)
        and (${documentId}::uuid is null or c.document_id = ${documentId}::uuid)
    ),
    q as (
      select to_tsquery('simple', coalesce(string_agg(quote_literal(l), ' | '), '')) as query
      from unnest(tsvector_to_array(to_tsvector('english', ${args.query}))) as l
      where l ~ '^[[:alnum:]][[:alnum:]._-]*$'
    ),
    vec as (
      select s.id, row_number() over (order by s.embedding <=> qv.v) as r
      from scoped s, qv
      order by s.embedding <=> qv.v
      limit 50
    ),
    lex as (
      select s.id, row_number() over (order by ts_rank_cd(s.tsv, q.query) desc) as r
      from scoped s, q
      where s.tsv @@ q.query
      order by r
      limit 50
    ),
    fused as (
      select id, sum(1.0 / (60 + r))::float8 as rrf
      from (select id, r from vec union all select id, r from lex) hits
      group by id
    )
    select c.id as chunk_id, c.document_id, c.version_id, dv.version_no, d.title,
           c.page_start, c.page_end, c.heading_path, c.kind, c.content,
           (1 - (c.embedding <=> qv.v))::float8 as similarity,
           f.rrf,
           (d.current_version_id is distinct from c.version_id) as superseded
    from fused f
    join chunks c on c.id = f.id
    join document_versions dv on dv.id = c.version_id
    join documents d on d.id = c.document_id
    cross join qv
    order by f.rrf desc, similarity desc
    limit ${limit}`);

  return result.rows.map((r) => ({
    chunkId: r.chunk_id,
    documentId: r.document_id,
    versionId: r.version_id,
    versionNo: r.version_no,
    title: r.title,
    pageStart: r.page_start,
    pageEnd: r.page_end,
    headingPath: r.heading_path,
    kind: r.kind,
    content: r.content,
    similarity: Number(r.similarity),
    rrf: Number(r.rrf),
    superseded: r.superseded,
  }));
}

/** True when at least one passage is similar enough to be worth answering from. */
export function passesGate(passages: Passage[], minSimilarity: number): boolean {
  return passages.some((p) => p.similarity >= minSimilarity);
}
