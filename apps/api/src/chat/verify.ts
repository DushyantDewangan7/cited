import {
  type AnswerBlock,
  type AnswerSegment,
  isRefusal,
  REFUSAL_SENTENCE,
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
    'formerly originally presently ' +
    // Where in the document a fact sits ("in Section I"), not the fact.
    'section sections clause clauses paragraph paragraphs page pages article articles chapter ' +
    'chapters appendix ' +
    // How an answer frames a figure ("the company's total revenue was worth"): words a table row
    // never repeats. "End" is checked against "beginning" as a direction instead.
    'company companies total totals totalled totaled totalling totaling worth amount amounts ' +
    'amounted value valued balance balances consist consists consisted comprise comprises ' +
    'comprised comprising reported recorded end'
  ).split(' '),
);

/**
 * Content words, folded to their first five letters so "covers" matches "covered". Hyphens split
 * words, so "non-refundable" holds "refundable"; a possessive is the word itself.
 */
function words(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[\p{L}][\p{L}\p{N}']*/gu) ?? []) {
    const w = raw.replace(/'s?$/, '');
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

/** A month name, capitalised as in dates, or its first three letters ("Sept" too). */
const MONTH_NAME = `(?:${MONTHS.split(' ')
  .map((m) => `${m.slice(0, 3)}(?:${m.slice(3)})?`)
  .join('|')}|Sept)`;
const MONTH = new RegExp(String.raw`\b${MONTH_NAME}\b`, 'g');

/** A date: "31 December 2024", "1 May", "December 31, 2024". */
const DATE = new RegExp(
  String.raw`\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH_NAME}\b(?:,?\s+\d{4}\b)?|` +
    String.raw`\b${MONTH_NAME}\s+\d{1,2}(?:st|nd|rd|th)?\b(?:,?\s+\d{4}\b)?`,
  'g',
);

/** The days of the dates in a text: the "31" of "31 December 2024" is no amount. */
function dateDays(text: string): Set<string> {
  return new Set(
    [...text.matchAll(DATE)].flatMap((m) =>
      (m[0].match(/\b\d{1,2}\b/g) ?? []).map((d) => String(Number(d))),
    ),
  );
}

const NUMBER_WORDS: Record<string, number> = Object.fromEntries([
  ...'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'
    .split(' ')
    .map((w, i) => [w, i + 1] as const),
  ...'thirty forty fifty sixty seventy eighty ninety'.split(' ').map((w, i) => [w, 30 + i * 10]),
]);

/** A period: "60 days", "sixty consecutive days", "a 12-month period", "(60) days". */
const PERIOD = new RegExp(
  String.raw`\b(\d[\d,.]*|${Object.keys(NUMBER_WORDS).join('|')})\)?(?:\s+|-)` +
    String.raw`(?:(?:consecutive|calendar|business|working|full|clear)\s+)?` +
    String.raw`(day|week|month|year|hour|minute)s?\b`,
  'gi',
);

/** Each period in a text, as its number and its number written in words: "sixty days" is 60. */
function periodsOf(text: string): { n: string; unit: string; worded: boolean }[] {
  return [...text.matchAll(PERIOD)].flatMap((m) => {
    const said = (m[1] ?? '').toLowerCase();
    const worded = NUMBER_WORDS[said];
    const n = String(worded ?? Number(said.replace(/,/g, '')));
    if (n === 'NaN' || isYear(n)) return [];
    return [{ n, unit: (m[2] ?? '').toLowerCase(), worded: worded !== undefined }];
  });
}

/** Periods with their units, which a claim and its quote must share: 60 days aren't 60 months. */
function periods(text: string): string[] {
  return periodsOf(text).map((p) => `${p.n} ${p.unit}`);
}

/**
 * Figures a claim and its quote must share: numbers, including those of periods written in words
 * ("one year"), and months, since "March 2019" isn't May. A lone "one" is no figure: "the current
 * one".
 */
function figures(text: string): string[] {
  return [
    ...numbers(text),
    ...[...text.matchAll(MONTH)].map((m) => m[0].slice(0, 3).toLowerCase()),
    ...periodsOf(text).flatMap((p) => (p.worded ? [p.n] : [])),
  ];
}

/**
 * The words that say what a table row is about. Unlike other words, they keep "current", which
 * marks a class of assets here rather than a version: total current assets aren't total assets.
 */
function subjectWords(text: string): Set<string> {
  const plain = text.replace(/\bnon-current\b/gi, 'noncurrent');
  const out = words(plain);
  if (/\bcurrent\b/i.test(plain)) out.add('curre');
  return out;
}

function isYear(n: string): boolean {
  const value = Number(n);
  return Number.isInteger(value) && value >= 1900 && value <= 2100;
}

/** Years and months say little about which row holds an answer; the other figures say a lot. */
function figureWeight(f: string): number {
  return /^\d/.test(f) && !isYear(f) ? 3 : 1;
}

/**
 * A line that reads like a table row: pipes, or mostly figures ("Online 4,320 2,960 46%"). A date
 * is one figure, so "For the year ended 31 December 2024" is a title, not a row.
 */
function isTableLine(line: string): boolean {
  if (line.trim().startsWith('|')) return true;
  const tokens = line.replace(DATE, ' ').trim().split(/\s+/).filter(Boolean);
  const figureTokens = tokens.filter((t) => /\d/.test(t)).length;
  return figureTokens > 0 && figureTokens / tokens.length >= 0.3;
}

/** A row of years, with or without labels: "Segment 2025 2024", "| | Note | 2024 | 2023 |". */
function isYearRow(line: string): boolean {
  const n = numbers(line);
  return n.length > 0 && n.every(isYear);
}

/** The line under a year row that names its units: "CU CU", "Shares Shares CU CU", "$ %". */
const UNIT_LINE =
  /^(?:(?:CU|USD|EUR|GBP|INR|AUD|NZD|CAD|SGD|HKD|JPY|CHF|ZAR|US\$|\$|€|£|¥|₹|Rs\.?|%|'000|\$'000|000s?|thousands?|millions?|units?|shares?)(?:\s+|$))+$/i;

/**
 * A passage sentence or table row. A row keeps its table's header row, which names its columns,
 * and its context: the titles, lead-in sentence and label rows that say what the table holds. Its
 * block counts the rows under the same header.
 */
type Unit = {
  text: string;
  header?: string;
  context?: string;
  row?: boolean;
  block?: { rows: number };
};

/**
 * Passage sentences and table rows: the units a quote is taken from. PDF text breaks sentences
 * at the end of each visual line, so prose lines are joined first; table rows stay on their own.
 * A table's first row is its header if it holds only labels and years ("Segment 2025 2024"), and
 * a later row of years starts a new header. A table runs on across blank lines and the unit line
 * under its header, and ends at the next title or sentence: a header never carries into the next
 * table. Titles and a lead-in ("... is set out below:") just before a table are its context.
 */
function unitsOf(text: string): Unit[] {
  const units: Unit[] = [];
  let prose = '';
  let continues = false;
  let table: { header?: string; block: { rows: number }; labels: string[] } | null = null;
  let caption: string[] = [];
  const closeTable = () => {
    if (table) caption = [];
    table = null;
  };
  const addCaption = (line: string) => {
    caption = [...caption, line].slice(-4);
  };
  const flush = () => {
    const sentences = prose
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    prose = '';
    if (sentences.length === 0) return;
    closeTable();
    for (const sentence of sentences) {
      units.push({ text: sentence });
      // A lead-in or a title says what follows; a full sentence moves on to something else.
      const title = !/[.!?]$/.test(sentence) && sentence.split(/\s+/).length <= 20;
      if (sentence.endsWith(':') || title) addCaption(sentence);
      else caption = [];
    }
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line && isTableLine(line)) {
      flush();
      continues = false;
      if (/^\|[\s:|-]+$/.test(line)) continue; // the |---|---| rule under a header
      const opens = table === null;
      table ??= { block: { rows: 0 }, labels: [] };
      if ((opens && line.startsWith('|')) || isYearRow(line)) {
        table.header = line;
        table.block = { rows: 0 };
        table.labels = [];
        units.push({ text: line });
        continue;
      }
      if (figures(line).length === 0) {
        // A label row heading the rows under it: "| **Lease commitments - operating** | | |".
        table.labels = [...table.labels, line].slice(-2);
        units.push({ text: line });
        continue;
      }
      const context = [...caption, ...table.labels].join('\n');
      units.push({ text: line, header: table.header, context, row: true, block: table.block });
      table.block.rows++;
      continue;
    }
    if (!line) {
      flush();
      continues = false;
      continue;
    }
    if (table?.header && table.block.rows === 0 && UNIT_LINE.test(line)) {
      table.labels = [...table.labels, line];
      continue;
    }
    if (/^#{1,6}\s/.test(line)) {
      flush();
      closeTable();
      const heading = line.replace(/^#{1,6}\s+/, '');
      units.push({ text: heading });
      addCaption(heading);
      continues = false;
      continue;
    }
    // Only a long line without closing punctuation wraps into the next; short ones are titles.
    if (!continues) flush();
    prose = prose ? `${prose} ${line}` : line;
    continues = line.split(/\s+/).length >= 8 && !/[.!?:]$/.test(line);
  }
  flush();
  return units.filter((u) => u.text);
}

/**
 * Negation and exclusion: a claim and its source must agree on these, like they must on numbers.
 * Some words negate by prefix or meaning: "non-refundable", "ineligible", "prohibited". Accounts
 * name classes with "non-" that negate nothing: "non-current liabilities".
 */
const NEGATION = new RegExp(
  String.raw`\b(?:not|no|never|none|nor|neither|without|except|unless|cannot|` +
    String.raw`non-(?!(?:current|controlling|cash|financial|operating|recurring|executive|trading)\b)\w+|` +
    'nonrefundable|ineligible|invalid|void|prohibited|forbidden|banned|disallowed|' +
    String.raw`unavailable|uncovered|uninsured|unpaid|unlimited)\b|n't\b|\bexclu`,
  'i',
);

/** A duty: "must", "required", "only if". */
const DUTY =
  /\b(?:must|required|requires|need(?:s|ed)? to|ha(?:s|ve|d) to|only (?:if|when|after|before|within))\b/i;
/** A rule that negates twice: "no action ... unless it is started within one year". */
const NOT_UNLESS = /(?:\b(?:no|not|never|cannot)\b|n't\b)[^.;:]*?\b(?:unless|until|except)\b/i;

/**
 * Whether a claim and its source agree on negation. "No action shall be brought unless it is
 * started within one year" states the duty "you must start the action within one year".
 */
function sameSense(claim: string, source: string): boolean {
  if (NEGATION.test(claim) === NEGATION.test(source)) return true;
  return (
    (DUTY.test(claim) && NOT_UNLESS.test(source)) || (DUTY.test(source) && NOT_UNLESS.test(claim))
  );
}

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
  // An opening balance isn't the closing one.
  [
    anyOf('beginning begin begins opening start starts started starting'),
    anyOf('end ends closing'),
  ],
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
 * The figure is the one nearest the year in the claim, preferring one written before it; the day
 * of a date ("31 December 2024") is no figure.
 */
function inColumns(claim: string, row: string, header: string): boolean {
  const tokens = claim.split(/\s+/);
  const at = (f: string) => tokens.flatMap((t, i) => (numbers(t).includes(f) ? [i] : []));
  const inRow = numbers(row);
  const days = dateDays(claim);
  const values = numbers(claim).filter((n) => !isYear(n) && !days.has(n) && inRow.includes(n));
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
 * The passage sentence or table row that backs the claim on its own, or null. It is the unit
 * sharing the most words and figures with the claim, so a claim can't take its figure from one
 * sentence and its subject from another; a row is read with its header and the titles above its
 * table. It must hold every figure, agree on negation and direction, share most of the claim's
 * words, and not credit its fact to the opposite version. A row must also be about what the claim
 * is about: the revenue row doesn't back a claim about profit.
 */
function quoteFor(claim: string, refs: VersionRefs, passage: string): string | null {
  const fact = withoutVersionRefs(claim);
  const claimWords = words(fact);
  const claimFigures = figures(fact);
  const claimPeriods = periods(fact);
  const units = unitsOf(passage).map((u) => {
    // "Note 31" in a title refers to a note; it states no figure.
    const around = `${u.header ?? ''}\n${u.context ?? ''}`.replace(/\bnotes?\s+\d+\b/gi, ' ');
    const own = words(u.text);
    const stated = figures(withoutVersionRefs(u.text));
    return {
      ...u,
      own,
      words: new Set([...own, ...words(around)]),
      stated,
      figures: [...stated, ...figures(around)],
      periods: [...periods(u.text), ...periods(around)],
    };
  });
  const shared = (w: Set<string>) => [...claimWords].filter((x) => w.has(x)).length;
  const score = (u: (typeof units)[number]) =>
    shared(u.words) +
    claimFigures.filter((f) => u.figures.includes(f)).reduce((s, f) => s + figureWeight(f), 0);
  const scores = units.map(score);
  const top = Math.max(0, ...scores);
  if (top === 0) return null;
  // Among the best matches, one that agrees on negation and direction; a lower match never stands
  // in, so "Flood damage is not covered" can't lean on "Earthquake damage is not covered".
  const quote = units.find(
    (u, i) => scores[i] === top && sameSense(fact, u.text) && !opposes(fact, u.text),
  );
  if (!quote) return null;
  if (claimFigures.some((f) => !quote.figures.includes(f))) return null;
  if (claimPeriods.some((p) => !quote.periods.includes(p))) return null;
  // Most of the claim's words and figures together, and at least half its words.
  const have = shared(quote.words);
  const total = claimWords.size + claimFigures.length;
  if (total === 0 || (have + claimFigures.length) / total < MAJORITY) return null;
  if (have < claimWords.size / 2) return null;
  // A row must be about what the claim is about: the revenue row doesn't back a claim about
  // profit. A table of one row is about what its title or lead-in says.
  if (quote.row) {
    const label = subjectWords(quote.text);
    const subject =
      quote.block?.rows === 1 ? new Set([...label, ...subjectWords(quote.context ?? '')]) : label;
    const about = subjectWords(fact);
    if ([...subject].filter((w) => about.has(w)).length < Math.min(2, label.size)) return null;
  }
  // Another sentence that matches the claim's words better but states other figures is where
  // the claim's subject is; the figure came from elsewhere.
  const elsewhere = units.some(
    (u) => u !== quote && shared(u.words) > have && u.stated.some((f) => !claimFigures.includes(f)),
  );
  if (elsewhere) return null;
  // A specific claim word the quote lacks may lead to a sentence saying the opposite: "the main
  // building and garage are covered" beside "The garage is not covered". A word the passage
  // keeps using ("policy") or a title ("POLICY DEFINITIONS") leads nowhere in particular.
  const negative = NEGATION.test(fact);
  const lacking = [...claimWords].filter(
    (w) => !quote.words.has(w) && units.filter((u) => u.own.has(w)).length <= 2,
  );
  const contradicted = units.some(
    (u) =>
      /[.!?;]$/.test(u.text) &&
      NEGATION.test(u.text) !== negative &&
      shared(u.own) >= 2 &&
      lacking.some((w) => u.own.has(w)),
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
  const joined: string[] = [];
  for (const piece of text.split(CONJUNCTION)) {
    const last = joined.length - 1;
    if (last >= 0 && !standsAlone(piece)) joined[last] += ` ${piece}`;
    else joined.push(piece);
  }
  for (const parts of [joined, listItems(text)]) {
    if (parts.length < 2) continue;
    const backed = backEach(parts, markers, passages);
    if (backed.length > 0) return backed;
  }
  return [];
}

/**
 * The items of a list of figures: "cash on hand of 12,643, cash at bank of 1,689,499, and cash on
 * deposit of 1,190,537". Every item must state a figure and what it is, so a comma that only sets
 * off a phrase ("The flood deductible, for policies issued in 2024, is 5,000") splits nothing.
 */
function listItems(text: string): string[] {
  const items = text.split(/,\s+/);
  const states = (item: string) => numbers(item).some((n) => !isYear(n)) && words(item).size > 0;
  return items.length > 1 && items.every(states) ? items : [];
}

/** Each part backed on its own, keeping the version named before it; empty if any part fails. */
function backEach(parts: string[], markers: number[], passages: Passage[]): Backing[] {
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
  // A refusal says only that. What the model adds about the passages can't be checked like a
  // claim; the closest passages, shown under the refusal, say what the documents do hold.
  if (isRefusal(text)) {
    const block: AnswerBlock = { text: REFUSAL_SENTENCE, citations: [], flag: null };
    return { content: REFUSAL_SENTENCE, blocks: [block], citations: [], refused: true };
  }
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
  return { content: stripMarkers(text), blocks, citations, refused: false };
}
