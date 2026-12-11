/** Lowercased name without extension or punctuation, for matching later versions. */
export function nameKey(filename: string): string {
  return normalise(withoutExtension(filename));
}

// nameKey in two steps, so versionKey can strip marks from the raw name in between.
function withoutExtension(filename: string): string {
  return filename.replace(/\.[^.]+$/, '');
}

function normalise(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// Anything but a letter or a digit separates words in a file name.
const SEP = String.raw`[^\p{L}\p{N}]`;
const NUMBER = String.raw`\d+(?:\.\d+)*`;
const YEAR = String.raw`(?:19|20)\d\d`;
const MONTH = '(?:0[1-9]|1[0-2])';
const DAY = String.raw`(?:0[1-9]|[12]\d|3[01])`;

// Marks of an edition or a copy. A bare number is not one: "Chapter 1" and "Chapter 2" are
// different documents.
const EDITION_MARKS = [
  // An edition word, with its number if it has one: "final", "copy 2", "version 3", "rev2".
  `(?:version|rev|revised|updated|latest|new|final|draft|copy)(?:${SEP}*${NUMBER})?`,
  `v${NUMBER}`, // v2, v10, v2.1
  `${YEAR}(?:[-_.]${MONTH}(?:[-_.]${DAY})?)?`, // 2026, 2026-01, 2026_01_15, 2026.01.15
  String.raw`\d{1,2}[-_.]\d{1,2}[-_.]${YEAR}`, // 15-01-2026, 15.01.2026
];

// The last mark of a name, or a browser's copy counter: "Report (1)", "Report(2)". Read on the
// raw name, because once punctuation is gone "Report (1)" looks like "Chapter 1".
const TRAILING_MARK = new RegExp(
  String.raw`(?:(?:^|${SEP})(?:${EDITION_MARKS.join('|')})|\(\d{1,3}\))${SEP}*$`,
  'iu',
);

/** The name without its trailing marks: "Policy_v3_final (2).pdf" reads "policy". */
function versionKey(filename: string): string {
  let name = withoutExtension(filename);
  while (TRAILING_MARK.test(name)) name = name.replace(TRAILING_MARK, '');
  return normalise(name);
}

/** Whether an upload looks like another edition of an existing document, by file name alone. */
export function sameDocumentName(a: string, b: string): boolean {
  const key = versionKey(a);
  return key !== '' && key === versionKey(b);
}
