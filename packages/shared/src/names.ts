/** Lowercased name without extension or punctuation, for matching later versions. */
export function nameKey(filename: string): string {
  const base = filename.replace(/\.[^.]+$/, '');
  return base
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// Trailing words that mark a copy or an edition rather than a different document.
const VERSION_MARK = /^(v\d+|\d+|copy|final|draft|rev\d*|revised|updated|new|latest|version)$/;

/** nameKey without trailing version marks: "Policy v2 (final)" and "Policy 2026" both read "policy". */
function versionKey(filename: string): string {
  const words = nameKey(filename).split(' ').filter(Boolean);
  while (words.length > 0 && VERSION_MARK.test(words.at(-1) ?? '')) words.pop();
  return words.join(' ');
}

/** Whether an upload looks like another edition of an existing document, by file name alone. */
export function sameDocumentName(a: string, b: string): boolean {
  const key = versionKey(a);
  return key !== '' && key === versionKey(b);
}
