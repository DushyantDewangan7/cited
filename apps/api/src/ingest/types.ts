export type ParsedPage = {
  /** 1-based page number; null for formats without pages (DOCX, text). */
  pageNo: number | null;
  markdown: string;
  method: 'text' | 'transcribed' | 'empty';
  /** PDF pages: whether the text layer is laid out like a table (see tableScore). */
  layout?: 'prose' | 'table';
  /** PDF pages: cells holding figures in table-like lines; ranks pages for transcription. */
  tableScore?: number;
};

export type ParsedDoc = { pages: ParsedPage[]; pageCount: number | null };

export type ChunkDraft = {
  ordinal: number;
  pageStart: number | null;
  pageEnd: number | null;
  headingPath: string | null;
  kind: 'text' | 'table';
  content: string;
};

export type IngestErrorCode =
  | 'unreadable_file'
  | 'password_protected'
  | 'too_many_pages'
  | 'no_text'
  | 'transcription_failed'
  | 'storage_missing'
  | 'embedding_failed'
  | 'internal';

/** A failure with a user-facing code. Retryable failures go back on the queue. */
export class IngestError extends Error {
  constructor(
    readonly code: IngestErrorCode,
    readonly retryable = false,
    override readonly cause?: unknown,
  ) {
    super(code);
  }
}
