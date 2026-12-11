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
  /** Pages not processed because a per-document cap was reached (1-based). */
  skippedPages: number[];
  tables: number;
  chunks: number;
};

export type DocumentVersionDto = {
  id: string;
  versionNo: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  status: VersionStatus;
  progress: { done: number; total: number } | null;
  /** An error code; see ingestErrorMessage(). */
  error: string | null;
  pageCount: number | null;
  parseReport: ParseReport | null;
  createdAt: string;
  readyAt: string | null;
};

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

/** Body of every non-2xx JSON response from the API. */
export type ApiErrorBody = {
  error: string;
  message?: string;
  fields?: Record<string, string>;
  [extra: string]: unknown;
};
