import { z } from 'zod';

// ---------- Accounts ----------

const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Enter a valid email address.').max(254));

export const SignupBody = z.object({
  email,
  password: z
    .string()
    .min(10, 'Use at least 10 characters.')
    .max(200, 'Use at most 200 characters.'),
});
export type SignupBody = z.infer<typeof SignupBody>;

export const LoginBody = z.object({
  email,
  password: z.string().min(1, 'Enter your password.').max(200),
});
export type LoginBody = z.infer<typeof LoginBody>;

export type UserDto = { id: string; email: string; createdAt: string };

export const DeleteAccountBody = z.object({
  password: z.string().min(1, 'Enter your password.').max(200),
});
export type DeleteAccountBody = z.infer<typeof DeleteAccountBody>;

/** What deleting an account removed. */
export type AccountDeletionDto = {
  documents: number;
  versions: number;
  passages: number;
  chats: number;
};

// ---------- Documents ----------

export type VersionStatus =
  | 'queued'
  | 'reading'
  | 'transcribing'
  | 'embedding'
  | 'ready'
  | 'failed'
  | 'superseded';

/** What indexing made of a document, shown on its card so nothing is silently skipped. */
export type ParseReport = {
  /** Page count for PDFs; null for formats without pages. */
  pages: number | null;
  textPages: number;
  transcribedPages: number;
  /** Pages with no readable text (1-based). */
  unreadablePages: number[];
  /** Scanned pages not read (1-based): past the per-document cap, or the service was busy. */
  skippedPages: number[];
  /** The skipped pages that went unread only because the service was busy; can be read again. */
  busyPages?: number[];
  tables: number;
  chunks: number;
};

/** What a document is about, written when it's indexed, for someone who hasn't read it. */
export type DocumentOverview = {
  summary: string;
  topics: string[];
  /** Questions the document answers; the chat offers them as starting points. */
  questions: string[];
};

export type DocumentVersionDto = {
  id: string;
  versionNo: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  /** SHA-256 of the file, so the browser can spot a re-upload of the same file before sending it. */
  sha256: string;
  status: VersionStatus;
  progress: { done: number; total: number } | null;
  /** An error code; see ingestErrorMessage(). */
  error: string | null;
  pageCount: number | null;
  parseReport: ParseReport | null;
  overview: DocumentOverview | null;
  /**
   * The overview is still being written: it can arrive after the version is ready. Absent from
   * an API older than this field.
   */
  overviewPending?: boolean;
  createdAt: string;
  readyAt: string | null;
};

/**
 * Whether a version's overview may still arrive, so the document list should keep checking:
 * while the API says it is being written, for at most five minutes after the version became
 * ready (longer than the overview may take; a job a killed worker left running says "pending"
 * until a later run picks it up), or, from an API that doesn't say, for one minute.
 */
export function overviewComing(v: DocumentVersionDto, now: number): boolean {
  if (v.overview) return false;
  const age = v.readyAt === null ? 0 : now - Date.parse(v.readyAt);
  if (v.overviewPending !== undefined) return v.overviewPending && age < 5 * 60_000;
  return v.readyAt !== null && age < 60_000;
}

export type DocumentDto = {
  id: string;
  title: string;
  /** The version answers come from; null until the first version is ready. */
  currentVersion: DocumentVersionDto | null;
  /** The newest upload, which may still be processing or may have failed. */
  latestVersion: DocumentVersionDto;
  /** Every version, newest first. Present on the single-document endpoint. */
  versions?: DocumentVersionDto[];
  createdAt: string;
  updatedAt: string;
};

export type UploadResultDto = { document: DocumentDto; version: DocumentVersionDto };

/** Asks for a ticket to upload a file straight to storage (the serverless deployment). */
export const StartUploadBody = z.object({
  filename: z.string().trim().min(1).max(255),
  size: z.number().int().positive(),
});
export type StartUploadBody = z.infer<typeof StartUploadBody>;

/** A single-use form post to storage: send the file as the field "file" after `fields`. */
export type UploadTicketDto = { uploadId: string; url: string; fields: Record<string, string> };

/** Registers a file uploaded with a ticket, as a new document or a new version of one. */
export const CompleteUploadBody = z.object({
  filename: z.string().trim().min(1).max(255),
  documentId: z.uuid().optional(),
});
export type CompleteUploadBody = z.infer<typeof CompleteUploadBody>;

/** What deleting a document removed: the proof shown after a delete. */
export type DeletionReceiptDto = {
  title: string;
  versions: number;
  passages: number;
  files: number;
  /** Answers that quoted or drew on the document, now replaced by REDACTED_ANSWER. */
  answersRedacted: number;
};

// ---------- Chat ----------

/** What an answer reads once a document it drew on has been deleted. */
export const REDACTED_ANSWER = 'This answer drew on a document that has since been deleted.';

/** The exact sentence every refusal starts with, whether the gate or the model refused. */
export const REFUSAL_SENTENCE = "I couldn't find this in your documents.";

function normalize(text: string): string {
  return text.replace(/[‘’]/g, "'").toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * True when an answer is a refusal, tolerating curly apostrophes, spacing, and the quotes or
 * bold that models wrap around a sentence they were told to say exactly.
 */
export function isRefusal(text: string): boolean {
  const opening = normalize(text).replace(/^["'“”*_\s]+/, '');
  return opening.startsWith(normalize(REFUSAL_SENTENCE).replace(/\.$/, ''));
}

export const AskBody = z.object({
  content: z
    .string()
    .trim()
    .min(1, 'Type a question.')
    .max(2000, 'Keep questions under 2,000 characters.'),
  /** Ask about one document instead of all of them. */
  documentId: z.uuid().optional(),
  /** Also search versions that a newer upload replaced. Off by default. */
  includeSuperseded: z.boolean().optional(),
});
export type AskBody = z.infer<typeof AskBody>;

export type ChatDto = { id: string; title: string; createdAt: string; updatedAt: string };

/** A passage the answer was given to work from, numbered [1], [2]… in the order sent. */
export type PassageDto = {
  chunkId: string;
  documentId: string;
  versionId: string;
  versionNo: number;
  title: string;
  pageStart: number | null;
  pageEnd: number | null;
  headingPath: string | null;
  content: string;
  similarity: number;
  /** From a version a newer upload replaced (only searched when asked for). */
  superseded: boolean;
};

/** A citation that passed verification: the passage, and the sentence in it that supports the claim. */
export type CitationDto = {
  n: number;
  documentId: string;
  versionId: string;
  versionNo: number;
  chunkId: string | null;
  title: string;
  pageStart: number | null;
  pageEnd: number | null;
  /** Copied verbatim from the passage, never written by the model. */
  citedText: string;
  /** The whole passage the quote sits in, for reading it in context. Null once deleted. */
  passage: string | null;
  /** The cited version has since been replaced by a newer one. */
  superseded: boolean;
};

/**
 * One sentence (or list line) of an answer. `flag` marks text the reader shouldn't take on trust:
 * `uncited` states something without a source; `unsupported` cites a passage that doesn't back it.
 */
export type AnswerBlock = {
  text: string;
  citations: number[];
  flag: 'uncited' | 'unsupported' | null;
};

/** `incomplete`: the answer stopped partway; what was shown is kept, verified as usual. */
export type MessageStatus = 'answered' | 'refused' | 'error' | 'redacted' | 'incomplete';

export type MessageDto = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: MessageStatus | null;
  blocks: AnswerBlock[] | null;
  citations: CitationDto[];
  /** For refusals: the closest passages found, shown as "not a match". */
  passages: PassageDto[] | null;
  /** Which model wrote the answer. */
  model: string | null;
  createdAt: string;
};

/** Server-sent events of POST /chats/:id/messages, in order. */
export type ChatEvent =
  | { type: 'status'; stage: 'searching' | 'answering' }
  | { type: 'sources'; passages: PassageDto[] }
  | { type: 'text'; text: string }
  | { type: 'refusal'; passages: PassageDto[] }
  | { type: 'done'; message: MessageDto }
  | { type: 'error'; error: string };

/** Body of every non-2xx JSON response from the API. */
export type ApiErrorBody = {
  error: string;
  message?: string;
  fields?: Record<string, string>;
  [extra: string]: unknown;
};

/**
 * The header the web app's proxy sends the API's secret in. Deployed, the API's address is
 * public, and it answers only requests that carry the secret.
 */
export const PROXY_HEADER = 'x-cited-proxy';
