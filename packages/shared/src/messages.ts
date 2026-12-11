const INGEST_ERRORS: Record<string, string> = {
  unreadable_file: "This file couldn't be read. It may be damaged; try exporting it again.",
  password_protected: 'This PDF is password-protected. Remove the password and upload it again.',
  too_many_pages: 'This PDF has more than 500 pages. Split it into parts and upload those.',
  no_text:
    "No readable text was found in this file. If it's a scan, its page images couldn't be read.",
  transcription_failed:
    "The page images couldn't be read: the reading service is busy or out of quota for today. Retry later.",
  storage_missing: 'The uploaded file is missing. Upload it again.',
  embedding_failed: 'Indexing stopped while contacting the search service. Retry in a minute.',
  interrupted:
    'Indexing kept stopping on this file. It may be unusually large or complex; try splitting it.',
  internal: 'Something went wrong while indexing. Retry, or upload the file again.',
};

/** The sentence a document card shows for a failed version's error code. */
export function ingestErrorMessage(code: string | null | undefined): string {
  return (code && INGEST_ERRORS[code]) || INGEST_ERRORS.internal || '';
}
