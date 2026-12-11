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
const ORDINAL_WORDS = 'first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth';
const ORDINAL = String.raw`(?:\d+(?:st|nd|rd|th)|${ORDINAL_WORDS})`;
const YEAR = String.raw`(?:19|20)\d\d`;
const MONTH = '(?:0[1-9]|1[0-2])';
const DAY = String.raw`(?:0[1-9]|[12]\d|3[01])`;
const DATE_SEP = '[-_.]';
const COUNTER = String.raw`\(\d{1,3}\)`; // a copy counter from a browser or Windows: "(1)"

// Marks of an edition or a copy. A bare number is not one: "Chapter 1" and "Chapter 2" are
// different documents.
const EDITION_MARKS = [
  // An edition word, with its number if it has one: "final", "copy 2", "version 3", "Rev. 3".
  `(?:version|revision|rev|revised|updated|latest|new|final|draft|copy)(?:${SEP}*${NUMBER})?`,
  `(?:rev${SEP}*|revision${SEP}+)[a-z]`, // a letter revision: "Rev A", "RevB"
  `v(?:er)?${SEP}*${NUMBER}`, // v2, v.2, V 2, Ver.2, v2.1
  `(?:${ORDINAL}|${YEAR})${SEP}*ed(?:ition)?`, // 11th Edition, Second Edition, 2nd ed.
  `edition${SEP}*${NUMBER}`, // Edition 3
];

// A year, a school or fiscal year, or a whole date. A year and month alone is not one: it also
// numbers documents ("Notice 2024-05" is notice 5), and the name can't tell which. A lone year
// can't be told from a number either ("Invoice 2001"), but yearly editions are far more common.
const DATE_MARKS = [
  `${YEAR}(?:${DATE_SEP}${MONTH}${DATE_SEP}${DAY}|${MONTH}${DAY})?`, // 2026, 2026-01-15, 20260115
  String.raw`(?<from>${YEAR})[-_–](?<to>\d\d)`, // 2024-25, 2024–25; isMark checks they follow on
  String.raw`\d{1,2}${DATE_SEP}\d{1,2}${DATE_SEP}${YEAR}`, // 15-01-2026, 1.15.2026
  // 15.01.26, 01-15-26. A two-digit year needs a two-digit day and month: "Section 3.1.12" stays.
  String.raw`(?:${DAY}${DATE_SEP}${MONTH}|${MONTH}${DATE_SEP}${DAY})${DATE_SEP}\d\d`,
];

// A number after "#" or "No." is never a year or a date: "Invoice #2001", "Order No. 2025".
const NOT_AFTER_NUMBER_SIGN = String.raw`(?<!(?:[#№]|(?<![\p{L}\p{N}])n(?:o|º|r|umber))${SEP}*)`;
const DATES = `${NOT_AFTER_NUMBER_SIGN}(?:${DATE_MARKS.join('|')})`;

// The last mark of a name, or a copy counter: "Report (1)", "Report(2)". Read on the raw name,
// because once punctuation is gone "Report (1)" looks like "Chapter 1".
const TRAILING_MARK = new RegExp(
  `(?:(?:^|${SEP})(?:${EDITION_MARKS.join('|')}|${DATES})|${COUNTER})${SEP}*$`,
  'iu',
);

// The "Copy of" that Google Drive and older Windows put first, or a date at the start, unless it
// runs on into another number, as in "2024-05 Notice".
const COPY_OF = `copy(?:${SEP}*${COUNTER})?${SEP}+of`;
const RUNS_ON = String.raw`[-_.–]\d`;
const LEADING_MARK = new RegExp(`^${SEP}*(?:${COPY_OF}|${DATES}(?!${RUNS_ON}))(?:${SEP}+|$)`, 'iu');

/** The name without the marks at either end: "Copy of Policy_v3_final (2).pdf" reads "policy". */
function versionKey(filename: string): string {
  let name = withoutExtension(filename);
  for (;;) {
    const rest = stripMark(name);
    if (rest === name) return normalise(name);
    name = rest;
  }
}

/** The name without one mark from its start or its end, or the name itself if it has none. */
function stripMark(name: string): string {
  for (const mark of [LEADING_MARK, TRAILING_MARK]) {
    const match = mark.exec(name);
    if (match && isMark(match)) {
      return name.slice(0, match.index) + name.slice(match.index + match[0].length);
    }
  }
  return name;
}

// "2024-25" is a school or fiscal year only when the second year follows the first: "Notice
// 2024-15" is notice 15. No other mark fits where a range fails, so a failed range strips nothing.
function isMark(match: RegExpExecArray): boolean {
  const from = match.groups?.from;
  const to = match.groups?.to;
  return to === undefined || (Number(from) + 1) % 100 === Number(to);
}

/** Whether an upload looks like another edition of an existing document, by file name alone. */
export function sameDocumentName(a: string, b: string): boolean {
  const key = versionKey(a);
  return key !== '' && key === versionKey(b);
}

/** Whether two file names are the same name, ignoring case and spaces at either end. */
export function sameFileName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Which of a document's names an upload has exactly: its title, the file name of its newest
 * version (which can differ while that version is still being read, or failed), or neither.
 */
export function exactNameMatch(
  file: string,
  doc: { title: string; latestVersion: { filename: string } },
): 'title' | 'version' | null {
  if (sameFileName(file, doc.title)) return 'title';
  if (sameFileName(file, doc.latestVersion.filename)) return 'version';
  return null;
}
