import {
  type AnswerBlock,
  type AnswerSegment,
  isRefusal,
  splitAnswer,
  stripMarkers,
} from '@cited/shared';
import type { Passage } from './retrieve';

export type CitationDraft = { n: number; passageIndex: number; citedText: string };

export type VerifiedAnswer = {
  /** The answer as shown: model text without [n] markers. */
  content: string;
  blocks: AnswerBlock[];
  citations: CitationDraft[];
  refused: boolean;
};

const STOP_WORDS = new Set(
  (
    'a an and are as at be been but by for from had has have how i if in into is it its of on or ' +
    'our so that the their them then there these they this those to was were what when where ' +
    'which who will with you your do does did can could should would may might must not no ' +
    'also only any all each per than such about after before over under up out more most ' +
    'both either neither nor never none non without except unless cannot ' +
    // Attribution: how an answer says where a fact comes from, not the fact itself.
    'according document documents version versions older newer earlier later previous ' +
    'previously current currently latest now states stated says said whereas while passage ' +
    'formerly originally presently'
  ).split(' '),
);

/**
 * Content words, folded to their first five letters so "covers" matches "covered". Hyphens split
 * words, so "non-refundable" holds "refundable".
 */
function words(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().match(/[\p{L}][\p{L}\p{N}']*/gu) ?? []) {
    if (!STOP_WORDS.has(w) && w.length > 1) out.add(w.slice(0, 5));
  }
  return out;
}

/** Numbers as digits only: "2,500" and "$2500" both become "2500"; "2.5" stays "2.5". */
function numbers(text: string): string[] {
  return (text.match(/\d[\d,.]*\d|\d/g) ?? []).map((n) =>
    n.replace(/,(?=\d{3}\b)/g, '').replace(/\.$/, ''),
  );
}

const MONTHS =
  'January February March April May June July August September October November December';

/** Month names, capitalised as in dates, as their first three letters ("Sept" too). */
const MONTH = new RegExp(
  String.raw`\b(?:${MONTHS.split(' ')
    .map((m) => `${m.slice(0, 3)}(?:${m.slice(3)})?`)
    .join('|')}|Sept)\b`,
  'g',
);

/** Figures a claim and its quote must share: numbers, and months, since "March 2019" isn't May. */
function figures(text: string): string[] {
  return [
    ...numbers(text),
    ...[...text.matchAll(MONTH)].map((m) => m[0].slice(0, 3).toLowerCase()),
  ];
}

function isYear(n: string): boolean {
  const value = Number(n);
  return Number.isInteger(value) && value >= 1900 && value <= 2100;
}

/** Years and months say little about which row holds an answer; the other figures say a lot. */
function figureWeight(f: string): number {
  return /^\d/.test(f) && !isYear(f) ? 3 : 1;
}

/** A line that reads like a table row: pipes, or mostly figures ("Online 4,320 2,960 46%"). */
function isTableLine(line: string): boolean {
  if (line.trim().startsWith('|')) return true;
  const tokens = line.trim().split(/\s+/);
  const figureTokens = tokens.filter((t) => /\d/.test(t)).length;
  return tokens.length > 0 && figureTokens / tokens.length >= 0.3;
}

/** A passage sentence or table row; a row keeps its table's header row, which names its columns. */
type Unit = { text: string; header?: string };

/**
 * Passage sentences and table rows: the units a quote is taken from. PDF text breaks sentences
 * at the end of each visual line, so prose lines are joined first; table rows stay on their own.
 * A table's first row is its header if it holds only labels and years ("Segment 2025 2024").
 */
function unitsOf(text: string): Unit[] {
  const units: Unit[] = [];
  let prose = '';
  let continues = false;
  let header: string | undefined;
  let inTable = false;
  const flush = () => {
    for (const sentence of prose.split(/(?<=[.!?])\s+/)) units.push({ text: sentence });
    prose = '';
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line && isTableLine(line)) {
      flush();
      if (inTable && header) units.push({ text: line, header });
      else units.push({ text: line });
      if (!inTable) header = numbers(line).every(isYear) ? line : undefined;
      inTable = true;
      continues = false;
      continue;
    }
    inTable = false;
    if (!line || /^#{1,6}\s/.test(line)) {
      flush();
      if (line) units.push({ text: line.replace(/^#{1,6}\s+/, '') });
      continues = false;
      continue;
    }
    // Only a long line without closing punctuation wraps into the next; short ones are titles.
    if (!continues) flush();
    prose = prose ? `${prose} ${line}` : line;
    continues = line.split(/\s+/).length >= 8 && !/[.!?:]$/.test(line);
  }
  flush();
  return units.map((u) => ({ ...u, text: u.text.trim() })).filter((u) => u.text);
}

/**
 * Negation and exclusion: a claim and its source must agree on these, like they must on numbers.
 * Some words negate by prefix or meaning: "non-refundable", "ineligible", "prohibited".
 */
const NEGATION = new RegExp(
  String.raw`\b(?:not|no|never|none|nor|neither|without|except|unless|cannot|non-\w+|` +
    'nonrefundable|ineligible|invalid|void|prohibited|forbidden|banned|disallowed|' +
    String.raw`unavailable|uncovered|uninsured|unpaid|unlimited)\b|n't\b|\bexclu`,
  'i',
);

function anyOf(list: string): RegExp {
  return new RegExp(String.raw`\b(?:${list.split(' ').join('|')})\b`, 'i');
}

/** Words that point one way: over and under, before and after, rising and falling. */
const DIRECTIONS: [RegExp, RegExp][] = [
  [
    anyOf('over above more greater higher exceed exceeds exceeding'),
    anyOf('under below less fewer lower'),
  ],
  [anyOf('before'), anyOf('after')],
  [
    anyOf(
      'rise rises rose risen rising increase increases increased increasing ' +
        'raise raises raised grew grow grows',
    ),
    anyOf(
      'fall falls fell fallen falling decrease decreases decreased decreasing ' +
        'reduce reduces reduced drop drops dropped decline declined declines cut cuts lowered',
    ),
  ],
];

/** Whether the claim points one way where its source points the other. */
function opposes(claim: string, source: string): boolean {
  const one = (a: RegExp, b: RegExp) =>
    a.test(claim) && !b.test(claim) && b.test(source) && !a.test(source);
  return DIRECTIONS.some(([a, b]) => one(a, b) || one(b, a));
}

const OLDER =
  'old|older|oldest|earlier|earliest|previous|prior|former|superseded|original|outdated';
const NEWER = 'new|newer|newest|current|latest|recent|updated|revised|amended';
const ADJECTIVE = `(?:${OLDER}|${NEWER})`;

/**
 * "The older version", "the current policy version", "the old and new versions": adjectives that
 * name a version. A noun for a version must follow, so "prior year" and "the new roof" name none.
 */
const NAMED_VERSION = new RegExp(
  String.raw`\b(${ADJECTIVE}(?:\s+(?:and|or)\s+${ADJECTIVE})*)\s+(?:[a-z]+\s+)?` +
    String.raw`(?:versions?|editions?|drafts?|uploads?)\b`,
  'gi',
);
const OLDER_WORD = new RegExp(`^(?:${OLDER})$`, 'i');
const OLDER_ADVERB = /\b(?:previously|formerly|originally)\b/i;
const NEWER_ADVERB = /\b(?:now|currently|presently|at present)\b/i;
/** "Both versions", "neither version": a claim about the older and the newer one alike. */
const EVERY_VERSION = /\b(?:both|all|every|each|either|neither)\s+(?:of\s+the\s+)?versions?\b/i;
const EVERY_VERSIONS = new RegExp(EVERY_VERSION.source, 'gi');
/** A sentence that puts its fact in the past, as one from a superseded version must. */
const PAST = /\b(?:was|were|had|used to)\b/i;

const COUNTS = 'one two three four five six seven eight nine ten'.split(' ');
const ORDINALS = 'first second third fourth fifth sixth seventh eighth ninth tenth'.split(' ');

/** "Version 2", "v2", "version two", "the second version"; not "version 2.1" or "v2.0". */
const NUMBERED_VERSION = new RegExp(
  String.raw`\b(?:versions?\s+(\d+|${COUNTS.join('|')})|v(\d+)|(${ORDINALS.join('|')})\s+` +
    String.raw`(?:[a-z]+\s+)?versions?)\b(?![.,]\d)`,
  'gi',
);

type VersionRefs = { older: boolean; newer: boolean; numbers: number[] };

/** The versions a text names: older, newer, or by number. */
function versionRefs(text: string): VersionRefs {
  const named = [...text.matchAll(NAMED_VERSION)].flatMap((m) =>
    (m[1] ?? '').split(/\s+(?:and|or)\s+/i),
  );
  const every = EVERY_VERSION.test(text);
  return {
    older: every || named.some((w) => OLDER_WORD.test(w)) || OLDER_ADVERB.test(text),
    newer: every || named.some((w) => !OLDER_WORD.test(w)) || NEWER_ADVERB.test(text),
    numbers: [...text.matchAll(NUMBERED_VERSION)].map((m) => {
      const word = (m[1] ?? m[2] ?? m[3] ?? '').toLowerCase();
      return /^\d+$/.test(word)
        ? Number(word)
        : Math.max(COUNTS.indexOf(word), ORDINALS.indexOf(word)) + 1;
    }),
  };
}

const NO_REFS: VersionRefs = { older: false, newer: false, numbers: [] };

function namesVersion(refs: VersionRefs): boolean {
  return refs.older || refs.newer || refs.numbers.length > 0;
}

/**
 * The text without its version references, for checking against passage text: the "2" of
 * "version 2" is checked against the passage's version, not looked for among its figures.
 */
function withoutVersionRefs(text: string): string {
  return text
    .replace(NAMED_VERSION, ' ')
    .replace(NUMBERED_VERSION, ' ')
    .replace(EVERY_VERSIONS, ' ');
}

/** Column of the cell holding the figure, counted from the right so row labels can vary. */
function columnOf(line: string, figure: string): number {
  const cells = line.includes('|')
    ? line
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean)
    : line.trim().split(/\s+/);
  const i = cells.findIndex((c) => numbers(c).includes(figure));
  return i < 0 ? -1 : cells.length - 1 - i;
}

/**
 * In a table, a year the claim gives a figure ("2,960 in 2025") must head that figure's column.
 * The figure is the one nearest the year in the claim, preferring one written before it.
 */
function inColumns(claim: string, row: string, header: string): boolean {
  const tokens = claim.split(/\s+/);
  const at = (f: string) => tokens.flatMap((t, i) => (numbers(t).includes(f) ? [i] : []));
  const inRow = numbers(row);
  const values = numbers(claim).filter((n) => !isYear(n) && inRow.includes(n));
  for (const year of numbers(claim).filter(isYear)) {
    if (inRow.includes(year) || !numbers(header).includes(year)) continue;
    const y = at(year)[0] ?? 0;
    let paired: string | undefined;
    let nearest = Number.POSITIVE_INFINITY;
    for (const value of values) {
      for (const i of at(value)) {
        const distance = Math.abs(i - y) + (i > y ? 0.5 : 0);
        if (distance < nearest) [nearest, paired] = [distance, value];
      }
    }
    if (paired !== undefined && columnOf(row, paired) !== columnOf(header, year)) return false;
  }
  return true;
}

/** Share of a claim's words and figures its quote must hold: a clear majority. */
const MAJORITY = 0.65;

/**
 * The passage sentence that backs the claim on its own, or null. It is the sentence sharing the
 * most words and figures with the claim, so a claim can't take its figure from one sentence and
 * its subject from another. It must hold every figure, agree on negation and direction, share
 * most of the claim's words, and not credit its fact to the opposite version.
 */
function quoteFor(claim: string, refs: VersionRefs, passage: string): string | null {
  const fact = withoutVersionRefs(claim);
  const claimWords = words(fact);
  const claimFigures = figures(fact);
  const units = unitsOf(passage).map((u) => ({
    ...u,
    words: words(u.text),
    figures: figures(withoutVersionRefs(u.text)),
  }));
  const shared = (w: Set<string>) => [...claimWords].filter((x) => w.has(x)).length;
  const score = (u: (typeof units)[number]) =>
    shared(u.words) +
    claimFigures.filter((f) => u.figures.includes(f)).reduce((s, f) => s + figureWeight(f), 0);
  const scores = units.map(score);
  const top = Math.max(0, ...scores);
  // Among the best matches, one that agrees on negation; a lower match never stands in, so
  // "Flood damage is not covered" can't lean on "Earthquake damage is not covered".
  const negative = NEGATION.test(fact);
  const quote = units.find((u, i) => scores[i] === top && NEGATION.test(u.text) === negative);
  if (!quote || top === 0) return null;
  if (opposes(fact, quote.text)) return null;
  const header = quote.header ?? '';
  const sourceFigures = [...quote.figures, ...figures(header)];
  if (claimFigures.some((f) => !sourceFigures.includes(f))) return null;
  const sourceWords = new Set([...quote.words, ...words(header)]);
  const total = claimWords.size + claimFigures.length;
  if (total === 0 || (shared(sourceWords) + claimFigures.length) / total < MAJORITY) return null;
  // Another sentence that matches the claim's words better but states other figures is where
  // the claim's subject is; the figure came from elsewhere.
  const own = shared(quote.words);
  const elsewhere = units.some(
    (u) => u !== quote && shared(u.words) > own && u.figures.some((f) => !claimFigures.includes(f)),
  );
  if (elsewhere) return null;
  // A claim word the quote lacks may lead to a sentence saying the opposite: "the main building
  // and garage are covered" beside "The garage is not covered".
  const lacking = [...claimWords].filter((w) => !sourceWords.has(w));
  const contradicted = units.some(
    (u) =>
      NEGATION.test(u.text) !== negative &&
      shared(u.words) >= 2 &&
      lacking.some((w) => u.words.has(w)),
  );
  if (contradicted) return null;
  if (quote.header && !inColumns(fact, quote.text, quote.header)) return null;
  const quoted = versionRefs(quote.text);
  if (refs.older && !refs.newer && quoted.newer && !quoted.older) return null;
  if (refs.newer && !refs.older && quoted.older && !quoted.newer) return null;
  return quote.text;
}

type Backing = { passageIndex: number; quote: string };

/**
 * The cited passages that back a clause, each on its own and from the version the clause names.
 * An older version or a version number the passage's own text names ("the previous version",
 * "v2") is part of what it says, not a claim about which upload it comes from. Empty when any
 * part is unbacked.
 */
function backClause(
  text: string,
  markers: number[],
  passages: Passage[],
  inherited: VersionRefs = NO_REFS,
  whole = true,
): Backing[] {
  const named = versionRefs(text);
  const refs = namesVersion(named) ? named : inherited;
  const kept: (Backing & { own: VersionRefs; mentioned: number[]; passage: Passage })[] = [];
  for (const marker of new Set(markers)) {
    const passage = passages[marker - 1];
    if (!passage) continue;
    const quote = quoteFor(text, refs, passage.content);
    if (quote === null) continue;
    const own = versionRefs(quote);
    const mentioned = versionRefs(passage.content).numbers;
    // A superseded passage's own "current version" is stale, so newer words always need a
    // current passage.
    const older = refs.older && !own.older;
    const newer = refs.newer;
    const numbered = refs.numbers.filter((n) => !mentioned.includes(n));
    if ((older || newer) && !(older && passage.superseded) && !(newer && !passage.superseded)) {
      continue;
    }
    if (numbered.length > 0 && !numbered.includes(passage.versionNo)) continue;
    // A superseded passage backs only a sentence that puts its fact in the past.
    const past = refs.older || PAST.test(text) || refs.numbers.includes(passage.versionNo);
    if (passage.superseded && !past) continue;
    kept.push({ passageIndex: marker - 1, quote, own, mentioned, passage });
  }
  // Each version the clause names needs a passage from it: "both the older and the current
  // version" needs one of each.
  const covered =
    (!refs.older || kept.some((k) => k.own.older || k.passage.superseded)) &&
    (!refs.newer || kept.some((k) => !k.passage.superseded)) &&
    refs.numbers.every((n) =>
      kept.some((k) => k.mentioned.includes(n) || k.passage.versionNo === n),
    );
  if (kept.length > 0 && covered) return kept;
  return whole ? backParts(text, markers, passages) : [];
}

/** Where a sentence joins two statements: ", and", ", while", "; ", "whereas". */
const CONJUNCTION = /,\s+(?=(?:and|but|while|whereas|although|though)\b)|;\s+|\s+(?=whereas\b)/i;

/** A piece of text that can say something on its own: two or more content words or figures. */
function standsAlone(text: string): boolean {
  const fact = withoutVersionRefs(text);
  return words(fact).size + figures(fact).length >= 2;
}

/**
 * A sentence no cited passage backs whole may join statements each passage backs alone: "the
 * older version set 2,500 [1], whereas the current one sets 5,000 [2]". Every part must then be
 * backed on its own, keeping the version named before it ("..., and it was 10,000").
 */
function backParts(text: string, markers: number[], passages: Passage[]): Backing[] {
  const parts: string[] = [];
  for (const piece of text.split(CONJUNCTION)) {
    const last = parts.length - 1;
    if (last >= 0 && !standsAlone(piece)) parts[last] += ` ${piece}`;
    else parts.push(piece);
  }
  if (parts.length < 2) return [];
  const backed: Backing[] = [];
  let scope = NO_REFS;
  for (const part of parts) {
    const named = versionRefs(part);
    if (namesVersion(named)) scope = named;
    const kept = backClause(part, markers, passages, scope, false);
    if (kept.length === 0) return [];
    backed.push(...kept);
  }
  return backed;
}

type Group = { at: number; markers: number[] };

/** Each run of markers in the answer, at its offset in the answer with markers removed. */
function markerGroups(text: string): Group[] {
  const groups: Group[] = [];
  let removed = 0;
  for (const m of text.matchAll(/(?:\s*\[\d+(?:\s*[,;]\s*\d+)*\])+/g)) {
    groups.push({ at: (m.index ?? 0) - removed, markers: (m[0].match(/\d+/g) ?? []).map(Number) });
    removed += m[0].length;
  }
  return groups;
}

type Clause = { text: string; markers: number[] };

/**
 * A sentence cut where a marker sits inside it: "X [1], while Y [2]." gives X with [1] and Y with
 * [2]. Text after the last marker belongs to the clause before it, and so does a piece too short
 * to say anything on its own.
 */
function clausesOf(segment: AnswerSegment, groups: Group[]): Clause[] {
  const hasText = (s: string) => /[\p{L}\p{N}]/u.test(s);
  const clauses: Clause[] = [];
  let from = 0;
  // Markers written before any text, or after the last of it.
  let loose: number[] = [];
  const add = (text: string, markers: number[]) => {
    const last = clauses.at(-1);
    if (last && (markers.length === 0 || !standsAlone(text))) {
      last.text += text;
      last.markers.push(...markers);
    } else clauses.push({ text, markers });
  };
  for (const group of groups) {
    const piece = segment.text.slice(from, group.at);
    if (!hasText(piece) || !hasText(segment.text.slice(group.at))) {
      loose.push(...group.markers);
      continue;
    }
    add(piece, [...loose, ...group.markers]);
    loose = [];
    from = group.at;
  }
  add(segment.text.slice(from), loose);
  // Markers that couldn't be placed: check the sentence whole against all of them.
  if (clauses.some((c) => c.markers.length === 0)) {
    return [{ text: segment.text, markers: segment.markers }];
  }
  return clauses;
}

/** A sentence that asserts something: four or more words and not a lead-in ending in a colon. */
function isClaim(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.endsWith(':')) return false;
  return (trimmed.match(/[\p{L}\p{N}]+/gu) ?? []).length >= 4;
}

/**
 * Turns model output with [n] markers into what the reader sees: sentences, citations that
 * survived verification (numbered in order of first use), and a flag on every claim that is
 * uncited or whose citations didn't hold up. A citation must back what it is attached to on its
 * own: passages that each hold part of a sentence don't show the parts belong together, so
 * pooling them would pass swapped figures or a year from one document beside an amount from
 * another. A sentence that joins two statements can still be backed part by part.
 */
export function verifyAnswer(text: string, passages: Passage[]): VerifiedAnswer {
  const citations: CitationDraft[] = [];
  const numberFor = new Map<string, number>();
  const cite = (passageIndex: number, quote: string): number => {
    const key = `${passageIndex}\u0000${quote}`;
    let n = numberFor.get(key);
    if (n === undefined) {
      n = citations.length + 1;
      numberFor.set(key, n);
      citations.push({ n, passageIndex, citedText: quote });
    }
    return n;
  };
  const segments = splitAnswer(text);
  const groups = markerGroups(text);
  let offset = 0;
  const blocks: AnswerBlock[] = segments.map((segment, i) => {
    const start = offset;
    offset += segment.text.length;
    // A marker at the start of a line opens the next sentence, as splitAnswer reads it; one
    // after a full stop stays inside its sentence's text, which keeps the space after it.
    const own = groups
      .filter((g) => g.at >= start && (g.at < offset || i === segments.length - 1))
      .map((g) => ({ ...g, at: g.at - start }));
    const clauses = segment.markers.length === 0 ? [] : clausesOf(segment, own);
    const backings = clauses.map((c) => backClause(c.text, c.markers, passages));
    const backed = backings.length > 0 && backings.every((b) => b.length > 0);
    const kept = backed
      ? [...new Set(backings.flat().map((b) => cite(b.passageIndex, b.quote)))]
      : [];
    const claim = isClaim(segment.text) && !isRefusal(segment.text);
    const flag: AnswerBlock['flag'] = !claim
      ? null
      : segment.markers.length === 0
        ? 'uncited'
        : kept.length === 0
          ? 'unsupported'
          : null;
    return { text: segment.text, citations: kept, flag };
  });
  return { content: stripMarkers(text), blocks, citations, refused: isRefusal(text) };
}
