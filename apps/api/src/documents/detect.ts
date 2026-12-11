export type FileKind = 'pdf' | 'docx' | 'text' | 'markdown';

export const MIME_TYPES: Record<FileKind, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  text: 'text/plain; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
};

const utf8 = new TextDecoder('utf-8', { fatal: true });

function extension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot === -1 ? '' : filename.slice(dot + 1).toLowerCase();
}

function isUtf8Text(buf: Buffer): boolean {
  const head = buf.subarray(0, 8192);
  if (head.includes(0)) return false;
  try {
    // A multi-byte character cut at the 8 KB boundary is still valid text.
    utf8.decode(buf.length > 8192 ? buf.subarray(0, 8188) : buf);
    return true;
  } catch {
    return false;
  }
}

/** Decides a file's kind from its bytes first, its name second. Null means "not supported". */
export function detectFileType(buf: Buffer, filename: string): FileKind | null {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  const ext = extension(filename);
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  if (isZip) return ext === 'docx' ? 'docx' : null;
  if (ext === 'md' || ext === 'markdown') return isUtf8Text(buf) ? 'markdown' : null;
  if (ext === 'txt') return isUtf8Text(buf) ? 'text' : null;
  return null;
}
