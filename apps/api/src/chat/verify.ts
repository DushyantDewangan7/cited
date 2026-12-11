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

/** One stem for words that say the same thing differently: notice and notifying, paid and payment. */
function stem(w: string): string {
  if (w.startsWith('notif')) return 'notic';
  if (/^(?:pay|pays|paid|paying|payment|payments|payable)$/.test(w)) return 'pay';
  // A plural is its singular: costs and cost, losses and loss, days and day.
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`.slice(0, 5);
  if (w.length > 4 && /(?:ss|ch|sh|x|z)es$/.test(w)) return w.slice(0, -2).slice(0, 5);
  if (w.length > 3 && w.endsWith('s') && !/(?:ss|us|is)$/.test(w))
    return w.slice(0, -1).slice(0, 5);
  return w.slice(0, 5);
}

/**
 * Content words, folded to their first five letters so "covers" matches "covered". Hyphens split
 * words, so "non-refundable" holds "refundable"; a possessive is the word itself.
 */
function words(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[\p{L}][\p{L}\p{N}'’]*/gu) ?? []) {
    const w = raw.replace(/['’]s?$/, '');
    if (!STOP_WORDS.has(w) && w.length > 1) out.add(stem(w));
  }
  return out;
}

/** Numbers as digits only: "2,500" and "$2500" both become "2500"; "2.5" stays "2.5". */
function numbers(text: string): string[] {
  return (text.match(/\d[\d,.]*\d|\d/g) ?? []).map((n) =>
    n.replace(/,(?=\d{3}\b)/g, '').replace(/\.$/, ''),
  );
}

function isYear(n: string): boolean {
  const value = Number(n);
  return Number.isInteger(value) && value >= 1900 && value <= 2100;
}

/** Years written as years: "2024", not the amount "2,024". */
function yearsIn(text: string): string[] {
  return (text.match(/(?<![\d,.])\b(?:19|20)\d{2}\b(?![,.]\d)/g) ?? []).filter(isYear);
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

/** Amounts in a text: its numbers less its years and the days of its dates. */
function amounts(text: string): string[] {
  const years = new Set(yearsIn(text));
  const days = dateDays(text);
  return numbers(text).filter((n) => !years.has(n) && !days.has(n));
}

const UNITS_WORDS =
  'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
const TENS_WORDS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');

/** A number written in words, "sixty" or "forty-five"; "a" and "an" are one, as in "a month". */
function wordNumber(said: string): number | undefined {
  const w = said.toLowerCase();
  if (w === 'a' || w === 'an') return 1;
  const [tens, unit] = w.split('-');
  const t = TENS_WORDS.indexOf(tens ?? '');
  if (t >= 0) {
    if (unit === undefined) return (t + 2) * 10;
    const u = UNITS_WORDS.indexOf(unit);
    return u >= 0 && u < 9 ? (t + 2) * 10 + u + 1 : undefined;
  }
  const u = UNITS_WORDS.indexOf(w);
  return u >= 0 ? u + 1 : undefined;
}

const NUMBER_WORD = `(?:(?:${TENS_WORDS.join('|')})(?:-(?:${UNITS_WORDS.slice(0, 9).join('|')}))?|${UNITS_WORDS.join('|')}|an?)`;

/** A period: "60 days", "sixty consecutive days", "a month", "a 12-month period", "(60) days". */
const PERIOD = new RegExp(
  String.raw`(?<![\w-])(\d[\d,.]*|${NUMBER_WORD})\)?(?:\s+|-)` +
    String.raw`(?:(?:consecutive|calendar|business|working|full|clear)\s+)?` +
    String.raw`(day|week|month|year|hour|minute)s?\b`,
  'gi',
);

/** Each period in a text, as its number and whether it was written in words. */
function periodsOf(text: string): { n: string; unit: string; worded: boolean }[] {
  return [...text.matchAll(PERIOD)].flatMap((m) => {
    const said = m[1] ?? '';
    const worded = /\d/.test(said) ? undefined : wordNumber(said);
    const n = String(worded ?? Number(said.replace(/,/g, '')));
    if (n === 'NaN' || isYear(n)) return [];
    return [{ n, unit: (m[2] ?? '').toLowerCase(), worded: worded !== undefined }];
  });
}

/** Periods with their units, which a claim and its quote must share: 60 days aren't 60 months. */
function periods(text: string): string[] {
  return periodsOf(text).map((p) => `${p.n} ${p.unit}`);
}

/** "Coverage A": in a policy the letter names what is covered, so it is checked like a figure. */
const COVERAGE = /\bcoverage\s+([A-Z])\b(?![’'-])/gi;

/**
 * Figures a claim and its quote must share: numbers, including those of periods written in words
 * ("one year"), months, since "March 2019" isn't May, and coverage letters. A lone "one" is no
 * figure: "the current one".
 */
function figures(text: string): string[] {
  return [
    ...numbers(text),
    ...[...text.matchAll(MONTH)].map((m) => m[0].slice(0, 3).toLowerCase()),
    ...periodsOf(text).flatMap((p) => (p.worded ? [p.n] : [])),
    ...[...text.matchAll(COVERAGE)].map((m) => `coverage ${(m[1] ?? '').toLowerCase()}`),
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

/**
 * Line items of accounts and of policies: a claim that names one needs a source that names it
 * too, so "the share of profits" can't stand on a row about the investment.
 */
const LINE_ITEMS = new Set(
  (
    'profit loss revenue income expense cost asset liability equity cash dividend tax share ' +
    'capital reserve debt borrowing inventory receivable payable provision depreciation ' +
    'amortisation amortization impairment interest lease investment goodwill intangible ' +
    'premium deductible'
  )
    .split(' ')
    .map(stem),
);

/** Years and months say little about which row holds an answer; the other figures say a lot. */
function figureWeight(f: string): number {
  return /^\d/.test(f) && !isYear(f) ? 3 : 1;
}

/** A line that is only dates with years: "31 December 2024 31 December 2023", a header. */
function isDateRow(line: string): boolean {
  const dates = [...line.matchAll(DATE)].filter((m) => /\d{4}/.test(m[0]));
  return dates.length >= 2 && line.replace(DATE, ' ').trim() === '';
}

/**
 * A line that reads like a table row: pipes, or mostly figures ("Online 4,320 2,960 46%"). A date
 * is one figure, so "For the year ended 31 December 2024" is a title, not a row.
 */
function isTableLine(line: string): boolean {
  if (line.trim().startsWith('|') || isDateRow(line)) return true;
  const tokens = line.replace(DATE, ' ').trim().split(/\s+/).filter(Boolean);
  const figureTokens = tokens.filter((t) => /\d/.test(t)).length;
  return figureTokens > 0 && figureTokens / tokens.length >= 0.3;
}

/** A row of years, with or without labels: "Segment 2025 2024", "| | Note | 2024 | 2023 |". */
function isYearRow(line: string): boolean {
  const n = numbers(line.replace(DATE, (d) => d.match(/\d{4}/)?.[0] ?? ' '));
  return n.length > 0 && n.every(isYear);
}

/** The line under a year row that names its units: "CU CU", "Shares Shares CU CU", "$ %". */
const UNIT_LINE =
  /^(?:(?:CU|USD|EUR|GBP|INR|AUD|NZD|CAD|SGD|HKD|JPY|CHF|ZAR|US\$|\$|€|£|¥|₹|Rs\.?|%|'000|\$'000|000s?|thousands?|millions?|units?|shares?)(?:\s+|$))+$/i;

/** Where a list item starts: "1.", "(2)", "a.", "(iv)", "-". */
const ITEM = /^(?:\(?\d{1,2}[.)]|\(?[a-z][.)]|\([ivx]{1,4}\)|[-•*])\s+/;
/** An item starting inside a line of PDF text, after the end of the one before it. */
const ITEM_INSIDE = /(?<=[.;:])\s+(?=(?:\(?\d{1,2}[.)]|\([a-z]\)|[a-z]\.|\([ivx]{1,4}\))\s)/;

/** A balance row's date says which year the rows after it belong to: "Balance at 1 January 2024". */
const DATED_ROW = /^\|?\s*\**\s*(?:balance|as at|at|opening|closing)\b/i;

/**
 * A passage sentence, list item or table row. A row keeps its table's header row, which names its
 * columns, the line naming their units, and its context: the titles, lead-in sentence and label
 * rows that say what the table holds, and the date at the top of the page. Its section is the
 * label row it sits under ("Current liabilities"); its period, the year of the last balance row
 * above it. A list item keeps the sentence that introduced its list ("We do not cover loss caused
 * by:"), which says whether what it lists is covered.
 */
type Unit = {
  text: string;
  body: string;
  header?: string;
  unitLine?: string;
  context?: string;
  section?: string;
  period?: string;
  row?: boolean;
  block?: { rows: number };
  item?: boolean;
  lead?: string;
};

/**
 * Passage sentences, list items and table rows: the units a quote is taken from. PDF text breaks
 * sentences at the end of each visual line, so prose lines are joined first; table rows stay on
 * their own. A table's first row is its header if it holds only labels and years ("Segment 2025
 * 2024"), and a later row of years or of column names starts a new header. A table runs on across
 * blank lines and the unit line under its header, and ends at the next title or sentence: a header
 * never carries into the next table. Titles and a lead-in ("... is set out below:") just before a
 * table are its context.
 */
function unitsOf(text: string): Unit[] {
  const units: Unit[] = [];
  let prose = '';
  let continues = false;
  let table: {
    header?: string;
    unitLine?: string;
    block: { rows: number };
    labels: string[];
    period?: string;
  } | null = null;
  let caption: string[] = [];
  let pageDate = '';
  let lead: string | undefined;
  const closeTable = () => {
    if (table) caption = [];
    table = null;
  };
  const addCaption = (line: string) => {
    caption = [...caption, line].slice(-4);
  };
  const context = () => [pageDate, ...caption].filter(Boolean).join('\n');
  const flush = () => {
    const chunks = prose.split(ITEM_INSIDE).map((c) => c.trim());
    prose = '';
    if (!chunks.some(Boolean)) return;
    closeTable();
    for (const chunk of chunks) {
      if (!chunk) continue;
      const item = ITEM.test(chunk);
      for (const sentence of chunk.split(/(?<=[.!?])\s+(?!\d)/).map((s) => s.trim())) {
        if (!sentence) continue;
        if (item) {
          units.push({
            text: sentence,
            body: sentence.replace(ITEM, ''),
            item,
            lead,
            context: context(),
          });
          continue;
        }
        units.push({ text: sentence, body: sentence });
        // A lead-in or a title says what follows; a full sentence moves on to something else.
        const title = !/[.!?]$/.test(sentence) && sentence.split(/\s+/).length <= 20;
        if (title && DATE.test(sentence) && /\d{4}/.test(sentence)) pageDate = sentence;
        DATE.lastIndex = 0;
        if (sentence.endsWith(':')) {
          addCaption(sentence);
          lead = sentence;
        } else if (title) {
          addCaption(sentence);
          lead = undefined;
        } else {
          caption = [];
          lead = undefined;
        }
      }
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
      const cells = line
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean);
      // "| | CU | CU |": the units of the header's columns.
      if (
        table.header &&
        table.block.rows === 0 &&
        cells.length > 0 &&
        cells.every((c) => UNIT_LINE.test(c))
      ) {
        table.unitLine = cells.join(' ');
        continue;
      }
      const named =
        line.startsWith('|') &&
        figures(line).length === 0 &&
        cells.filter((c) => /\p{L}/u.test(c)).length >= 2;
      if ((opens && line.startsWith('|')) || isYearRow(line) || named) {
        // A header, or a header repeated over the next part of the table.
        table.header = line;
        table.unitLine = undefined;
        table.block = { rows: 0 };
        table.labels = [];
        units.push({ text: line, body: line });
        continue;
      }
      if (figures(line).length === 0) {
        // A label row heading the rows under it: "| **Lease commitments - operating** | | |".
        table.labels = [...table.labels, line].slice(-2);
        units.push({ text: line, body: line });
        continue;
      }
      units.push({
        text: line,
        body: line,
        header: table.header,
        unitLine: table.unitLine,
        context: [context(), ...table.labels, table.unitLine ?? ''].filter(Boolean).join('\n'),
        section: table.labels.at(-1),
        period: table.period,
        row: true,
        block: table.block,
      });
      table.block.rows++;
      if (DATED_ROW.test(line)) {
        const year = [...line.matchAll(DATE)].map((m) => m[0].match(/\d{4}/)?.[0]).find(Boolean);
        if (year) table.period = year;
      }
      continue;
    }
    if (!line) {
      flush();
      continues = false;
      continue;
    }
    if (table?.header && table.block.rows === 0 && UNIT_LINE.test(line)) {
      table.unitLine = line;
      continue;
    }
    if (/^#{1,6}\s/.test(line)) {
      flush();
      closeTable();
      const heading = line.replace(/^#{1,6}\s+/, '');
      units.push({ text: heading, body: heading });
      addCaption(heading);
      lead = undefined;
      continues = false;
      continue;
    }
    // Only a long line without closing punctuation wraps into the next; short ones are titles. A
    // list item starts afresh.
    if (!continues || ITEM.test(line)) flush();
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
    String.raw`unavailable|uncovered|uninsured|unpaid|unlimited)\b|n['’]t\b|\bexclu`,
  'i',
);

/** A lead-in's own polarity, before any exception it makes: "We cover ..., unless excluded:". */
function leadNegative(lead: string): boolean {
  return NEGATION.test(lead.split(/\b(?:unless|except|other than|provided|if)\b/i)[0] ?? '');
}

/** A list item says what its lead-in says of it: "4. vandalism" under "We do not cover:". */
function negativeUnit(u: Pick<Unit, 'body' | 'lead'>): boolean {
  return NEGATION.test(u.body) !== (u.lead ? leadNegative(u.lead) : false);
}

/** A duty: "must", "required", "only if". */
const DUTY = /\b(?:must|required|requires|need(?:s|ed)? to|ha(?:s|ve|d) to|only if)\b/i;
/** A rule that negates twice: "no action ... unless it is started within one year". */
const NOT_UNLESS = /(?:\b(?:no|not|never|cannot)\b|n['’]t\b)[^.;:]*?\b(?:unless|until|except)\b/i;

/**
 * Whether a claim and its source agree on negation. "No action shall be brought unless it is
 * started within one year" states the duty "you must start the action within one year".
 */
function sameSense(claim: string, unit: Unit): boolean {
  if (NEGATION.test(claim) === negativeUnit(unit)) return true;
  return (
    (DUTY.test(claim) && NOT_UNLESS.test(unit.body)) ||
    (DUTY.test(unit.body) && NOT_UNLESS.test(claim))
  );
}

/**
 * Words that a source sets apart from what it says: "including structures attached to the
 * dwelling other than fences, driveways or walkways". A claim that they are what it says is wrong.
 */
function exceptedWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(
    /\b(?:other than|except(?: for)?|excluding|but not)\b([^.;:]*)/gi,
  )) {
    for (const w of words(m[1] ?? '')) out.add(w);
  }
  return out;
}

function anyOf(list: string): RegExp {
  return new RegExp(String.raw`\b(?:${list.split(' ').join('|')})\b`, 'i');
}

/**
 * Words that point one way: over and under, before and after, rising and falling, a lower bound
 * and an upper one, current and non-current, gross and net.
 */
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
  // "At least 10 days" isn't "no more than 10 days"; "within one year" isn't "only after" it.
  [
    /\bat least\b|\bno (?:less|fewer) than\b|\bnot (?:less|fewer) than\b|\bminimum\b|\d\S*\s+(?:\w+\s+)?or more\b|\bonly after\b/i,
    /\bat most\b|\bno more than\b|\bnot more than\b|\bmaximum\b|\bup to\b|\d\S*\s+(?:\w+\s+)?or less\b|\bwithin\b/i,
  ],
  [/(?<!non-)\bcurrent\b/i, /\bnon-current\b/i],
  [anyOf('gross'), anyOf('net')],
];

/** Whether the claim points one way where its source points the other. */
function opposes(claim: string, source: string): boolean {
  const one = (a: RegExp, b: RegExp) =>
    a.test(claim) && !b.test(claim) && b.test(source) && !a.test(source);
  return DIRECTIONS.some(([a, b]) => one(a, b) || one(b, a));
}

/** A claim about whether something is covered or paid: what a list item's lead-in decides. */
const COVERAGE_CLAIM =
  /\b(?:cover|covers|covered|coverage|insure|insured|insures|exclude|excluded|excludes|exclusion|pay|pays|paid|apply|applies)\b/i;
/** A passage whose lists may be exclusions. */
const EXCLUSION_CUE =
  /\b(?:exclusions?|excluded|we do not (?:cover|insure|pay)|not covered|losses we do not cover)\b/i;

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
/** A sentence that states a rule as it stands, whatever tense a clause in it uses. */
const PRESENT =
  /\b(?:is|are|has|have|does|do|will|shall|can|may|must|covers|applies|pays|includes|excludes|remains?)\b|(?:is|are|does|do|has|have|wo|ca)n['’]t\b/i;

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

/**
 * A row's cells, so columns can be counted from the right and row labels can vary. A pipe row
 * keeps its empty cells in place; a line of plain text counts only its figures, so "$", "%" and
 * footnote marks don't shift a column, and a date counts as its year.
 */
function cellsOf(line: string): string[] {
  if (line.trim().startsWith('|')) {
    return line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((c) => c.trim());
  }
  return line
    .replace(DATE, (d) => d.match(/\d{4}/)?.[0] ?? ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => /\d/.test(t));
}

/**
 * Columns, counted from the right, whose cell holds the figure. A plain-text row can hold figures
 * its header has no year over: a note number on the left ("Borrowings 20 612,278 594,174"), a
 * change on the right ("Online 4,320 2,960 46%"). Those are set aside first, to `width` columns.
 */
function columnsOf(line: string, figure: string, width?: number): number[] {
  let cells = cellsOf(line);
  if (width && !line.trim().startsWith('|')) {
    while (cells.length > width && /^\(?[+-]?\d+(?:\.\d+)?%\)?$/.test(cells.at(-1) ?? '')) {
      cells = cells.slice(0, -1);
    }
    while (cells.length > width && /^\d{1,3}$/.test(cells[0] ?? '')) cells = cells.slice(1);
  }
  return cells.flatMap((c, i) => (numbers(c).includes(figure) ? [cells.length - 1 - i] : []));
}

/** Units a claim names for a figure: a count of shares, or an amount of money. */
function claimedUnit(claim: string): 'shares' | 'money' | null {
  // "Share capital" is money; "14,790,386 shares" is a count.
  const shares = /\bshares\b/i.test(claim);
  const money = /\bCU\b|[$€£¥₹]|\b(?:USD|EUR|GBP|INR|AUD)\b/.test(claim);
  return shares === money ? null : shares ? 'shares' : 'money';
}

/** A header cell's own words: "Retained <br> profits <br> CU" says "retained profits". */
function columnName(cell: string): Set<string> {
  return words(cell.replace(/<br\s*\/?>/gi, ' ').replace(/\b(?:CU|note|notes)\b/gi, ' '));
}

/**
 * The year a claim gives a figure ("2,960 in 2025") must head the column holding it. Each year is
 * paired with a figure in the same part of the sentence ("29,006,299 as at 31 December 2023 and
 * 30,734,160 as at 31 December 2024"), the nearest one before it if there is one. A claim that
 * gives no year takes the one it was given in (a lead-in line, the sentence before). Where two
 * columns carry the year, the claim's unit picks one ("CU" or "shares"); where the columns are
 * named instead of dated, a column the claim names must hold its figure.
 */
function inColumns(claim: string, unit: Unit, scopeYear?: string): boolean {
  const row = unit.text;
  const header = unit.header ?? '';
  const inRow = numbers(row);
  const headerCells = cellsOf(header);
  const named = headerCells.flatMap((cell, i) => {
    const name = columnName(cell);
    if (name.size === 0 || yearsIn(cell).length > 0) return [];
    const said = words(claim);
    return [...name].every((w) => said.has(w)) ? [headerCells.length - 1 - i] : [];
  });
  const values = amounts(claim).filter((v) => inRow.includes(v));
  if (
    named.length === 1 &&
    values.some((v) => !columnsOf(row, v, headerCells.length).includes(named[0] ?? -1))
  ) {
    return false;
  }
  const years = yearsIn(claim);
  const pieces = claim
    .split(/,?\s+(?:and|while|whereas|but|versus|vs\.?)\s+|;\s+|\.\s+|\s*\(|\)\s*/i)
    .map((p) => ({
      years: yearsIn(p),
      values: amounts(p).filter((v) => inRow.includes(v)),
      text: p,
    }));
  const unitCols = (() => {
    const u = claimedUnit(claim);
    if (!u || !unit.unitLine) return null;
    const tokens = unit.unitLine.trim().split(/\s+/);
    return new Set(
      tokens.flatMap((t, i) =>
        (u === 'shares') === /^shares?$/i.test(t) ? [tokens.length - 1 - i] : [],
      ),
    );
  })();
  const check = (year: string, value: string) => {
    const yearCols = columnsOf(header, year).filter((c) => !unitCols || unitCols.has(c));
    if (yearCols.length === 0) return false;
    return columnsOf(row, value, headerCells.length).some((c) => yearCols.includes(c));
  };
  if (years.length === 0) {
    // No year of its own: every figure belongs to the year the claim was given in.
    if (!scopeYear || inRow.includes(scopeYear) || !numbers(header).includes(scopeYear))
      return true;
    return values.every((v) => check(scopeYear, v));
  }
  for (const year of years) {
    if (inRow.includes(year) || !numbers(header).includes(year)) continue;
    const piece = pieces.find((p) => p.years.includes(year));
    const tokens = (piece && piece.values.length > 0 ? piece.text : claim).split(/\s+/);
    const at = (f: string) => tokens.flatMap((t, i) => (numbers(t).includes(f) ? [i] : []));
    const y = at(year)[0] ?? 0;
    const candidates = piece && piece.values.length > 0 ? piece.values : values;
    let paired: string | undefined;
    let nearest = Number.POSITIVE_INFINITY;
    for (const value of candidates) {
      for (const i of at(value)) {
        // A figure written after its year is a second choice: "29,006,299 as at 2023 and ...".
        const distance = Math.abs(i - y) + (i > y ? 100 : 0);
        if (distance < nearest) [nearest, paired] = [distance, value];
      }
    }
    if (paired !== undefined && !check(year, paired)) return false;
  }
  return true;
}

/** Share of a claim's words and figures its quote must hold: a clear majority. */
const MAJORITY = 0.65;

type Scored = Unit & {
  own: Set<string>;
  words: Set<string>;
  stated: string[];
  figures: string[];
  periods: string[];
  unknown: boolean;
};

/**
 * The passage sentence, list item or table row that backs the claim on its own, or null. It is
 * the unit sharing the most words and figures with the claim, so a claim can't take its figure
 * from one sentence and its subject from another; a row is read with its header and the titles
 * above its table, a list item with the sentence that introduced its list. It must hold every
 * figure, agree on negation and direction, share most of the claim's words, name every line item
 * the claim names, and not credit its fact to the opposite version. A row must also be about what
 * the claim is about: the revenue row doesn't back a claim about profit. `scopeYear` is the year
 * a claim with none of its own was given in, for the column check.
 */
function quoteFor(
  claim: string,
  refs: VersionRefs,
  passage: string,
  scopeYear?: string,
): string | null {
  const fact = withoutVersionRefs(claim);
  const claimWords = words(fact);
  const claimFigures = figures(fact);
  const claimPeriods = periods(fact);
  const exclusions = EXCLUSION_CUE.test(passage);
  const units: Scored[] = unitsOf(passage).map((u) => {
    // The context says what a row is about; its years belong to the page, not the row. "Note 31"
    // in a title refers to a note, and states no figure.
    const around = `${u.context ?? ''}\n${u.lead ?? ''}`.replace(/\bnotes?\s+\d+\b/gi, ' ');
    const own = words(u.body);
    const stated = figures(withoutVersionRefs(u.body));
    return {
      ...u,
      own,
      words: new Set([...own, ...words(u.header ?? ''), ...words(around)]),
      stated,
      figures: [
        ...stated,
        ...figures(u.header ?? ''),
        ...(u.period ? [u.period] : []),
        ...figures(around).filter((f) => !isYear(f)),
      ],
      periods: [...periods(u.body), ...periods(around)],
      // A list item whose lead-in isn't in the passage: whether it is covered can't be told.
      unknown: Boolean(u.item && !u.lead && exclusions),
    };
  });
  const shared = (w: Set<string>) => [...claimWords].filter((x) => w.has(x)).length;
  const score = (u: Scored) =>
    shared(u.words) +
    claimFigures.filter((f) => u.figures.includes(f)).reduce((s, f) => s + figureWeight(f), 0);
  const scores = units.map(score);
  const top = Math.max(0, ...scores);
  if (top === 0) return null;
  const coverageClaim = COVERAGE_CLAIM.test(fact);
  // Among the best matches, one that agrees on negation and direction; a lower match never stands
  // in, so "Flood damage is not covered" can't lean on "Earthquake damage is not covered".
  const quote = units.find(
    (u, i) =>
      scores[i] === top &&
      !(u.unknown && coverageClaim) &&
      sameSense(fact, u) &&
      !opposes(fact, [u.body, u.section ?? ''].join('\n')),
  );
  if (!quote) return null;
  if (claimFigures.some((f) => !quote.figures.includes(f))) return null;
  if (claimPeriods.some((p) => !quote.periods.includes(p))) return null;
  // Most of the claim's words and figures together, and at least half its words.
  const have = shared(quote.words);
  const total = claimWords.size + claimFigures.length;
  if (total === 0 || (have + claimFigures.length) / total < MAJORITY) return null;
  if (have < claimWords.size / 2) return null;
  // Every line item the claim names, the quote names too. A table that names none ("Segment
  // results", rows by channel) takes its subject from the passage around it.
  const items = [...claimWords].filter((w) => LINE_ITEMS.has(w));
  if (items.length > 0) {
    const named = [...quote.words].some((w) => LINE_ITEMS.has(w));
    const pool = named ? quote.words : words(passage);
    if (items.some((w) => !pool.has(w))) return null;
  }
  // What the quote sets apart ("other than fences") isn't what it says.
  if (!NEGATION.test(fact)) {
    const excepted = exceptedWords(quote.body);
    const said = words(
      quote.body.replace(/\b(?:other than|except(?: for)?|excluding|but not)\b[^.;:]*/gi, ' '),
    );
    if ([...claimWords].some((w) => excepted.has(w) && !said.has(w))) return null;
  }
  // A row must be about what the claim is about: the revenue row doesn't back a claim about
  // profit. A row without a label is about the label row above it; a table of one row is about
  // what its title or lead-in says.
  if (quote.row && claimWords.size > 0) {
    const own = subjectWords(quote.body);
    const label = own.size > 0 ? own : subjectWords(quote.section ?? '');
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
  // A specific claim word the quote lacks may lead to a short sentence saying the opposite: "the
  // main building and garage are covered" beside "The garage is not covered". A word the passage
  // keeps using ("policy"), a title ("POLICY DEFINITIONS") or a long sentence of conditions leads
  // nowhere in particular.
  const negative = NEGATION.test(fact);
  const lacking = [...claimWords].filter(
    (w) => !quote.words.has(w) && units.filter((u) => u.own.has(w)).length <= 2,
  );
  const contradicted = units.some(
    (u) =>
      /[.!?;]$/.test(u.text) &&
      u.body.split(/\s+/).length <= 15 &&
      negativeUnit(u) !== negative &&
      shared(u.own) >= 2 &&
      lacking.some((w) => u.own.has(w)),
  );
  if (contradicted) return null;
  if (quote.header && !inColumns(fact, quote, scopeYear)) return null;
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
  scopeYear?: string,
): Backing[] {
  const named = versionRefs(text);
  const refs = namesVersion(named) ? named : inherited;
  const kept: (Backing & { own: VersionRefs; mentioned: number[]; passage: Passage })[] = [];
  for (const marker of new Set(markers)) {
    const passage = passages[marker - 1];
    if (!passage) continue;
    const quote = quoteFor(text, refs, passage.content, scopeYear);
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
    // A superseded passage backs only a sentence that puts its fact in the past: "was", not "is
    // not covered if the dwelling had been vacant".
    const past =
      refs.older ||
      (PAST.test(text) && !PRESENT.test(text)) ||
      refs.numbers.includes(passage.versionNo);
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
  return whole ? backParts(text, markers, passages, scopeYear) : [];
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
 * backed on its own, keeping the version named before it ("..., and it was 10,000") and the
 * sentence's year ("In 2024, revenue was X, and profit was Y").
 */
function backParts(
  text: string,
  markers: number[],
  passages: Passage[],
  scopeYear?: string,
): Backing[] {
  const joined: string[] = [];
  for (const piece of text.split(CONJUNCTION)) {
    const last = joined.length - 1;
    if (last >= 0 && !standsAlone(piece)) joined[last] += ` ${piece}`;
    else joined.push(piece);
  }
  const years = [...new Set(yearsIn(text))];
  const year = years.length === 1 ? years[0] : scopeYear;
  for (const parts of [joined, listItems(text)]) {
    if (parts.length < 2) continue;
    const backed = backEach(parts, markers, passages, year);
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
  const states = (item: string) => amounts(item).length > 0 && words(item).size > 0;
  return items.length > 1 && items.every(states) ? items : [];
}

/** Each part backed on its own, keeping the version named before it; empty if any part fails. */
function backEach(
  parts: string[],
  markers: number[],
  passages: Passage[],
  scopeYear?: string,
): Backing[] {
  const backed: Backing[] = [];
  let scope = NO_REFS;
  for (const part of parts) {
    const named = versionRefs(part);
    if (namesVersion(named)) scope = named;
    const kept = backClause(part, markers, passages, scope, false, scopeYear);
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

/**
 * A sentence that asserts something: four or more words, or a figure, and not a lead-in ending in
 * a colon. "- 9,999,999" under "The flood deductible:" says something.
 */
function isClaim(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.endsWith(':')) return false;
  return (trimmed.match(/[\p{L}\p{N}]+/gu) ?? []).length >= 4 || amounts(trimmed).length > 0;
}

/** An answer's list line: "- Revenue was ...", "2. Fire Department Service Charge". */
const LIST_LINE = /^\s*(?:[-*•]|\d{1,2}[.)])\s+/;
/** A sentence that goes on from the one before: "This was up from ...", "It is now ...". */
const FOLLOW_ON = /^\s*(?:This|That|These|Those|It|They|Its|Their)\b/;
/** A year given relative to another: such a sentence takes no year from the one before. */
const RELATIVE_YEAR =
  /\b(?:prior|previous|preceding|last|earlier|comparative|following|next|same)\s+(?:financial\s+)?(?:year|period)\b|\byear before\b/i;

function singleYear(text: string): string | undefined {
  const years = [...new Set(yearsIn(text))];
  return years.length === 1 ? years[0] : undefined;
}

/**
 * Turns model output with [n] markers into what the reader sees: sentences, citations that
 * survived verification (numbered in order of first use), and a flag on every claim that is
 * uncited or whose citations didn't hold up. A citation must back what it is attached to on its
 * own: passages that each hold part of a sentence don't show the parts belong together, so
 * pooling them would pass swapped figures or a year from one document beside an amount from
 * another. A sentence that joins two statements can still be backed part by part. A list line is
 * read with the lead-in above it, and a sentence that says "this" or "it" with the one before;
 * either way, a claim that gives no year is checked against the year it was given in.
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
  let lead: string | null = null;
  let previous: string | null = null;
  let previousYear: string | undefined;
  const blocks: AnswerBlock[] = segments.map((segment, i) => {
    const start = offset;
    offset += segment.text.length;
    const plain = segment.text.trim();
    const listLine = LIST_LINE.test(plain);
    if (!listLine) lead = plain.endsWith(':') ? plain : null;
    // A marker at the start of a line opens the next sentence, as splitAnswer reads it; one
    // after a full stop stays inside its sentence's text, which keeps the space after it.
    const own = groups
      .filter((g) => g.at >= start && (g.at < offset || i === segments.length - 1))
      .map((g) => ({ ...g, at: g.at - start }));
    const ownYear = yearsIn(plain).length > 0;
    const scopeYear = ownYear
      ? undefined
      : ((listLine && lead ? singleYear(lead) : undefined) ??
        (RELATIVE_YEAR.test(plain) ? undefined : previousYear));
    const before = listLine && lead ? lead : FOLLOW_ON.test(plain) ? previous : null;
    const clauses = segment.markers.length === 0 ? [] : clausesOf(segment, own);
    const backings = clauses.map((c) => {
      const body = c.text.replace(LIST_LINE, '');
      const alone = backClause(body, c.markers, passages, NO_REFS, true, scopeYear);
      return alone.length > 0 || !before
        ? alone
        : backClause(`${before} ${body}`, c.markers, passages, NO_REFS, true, scopeYear);
    });
    const backed = backings.length > 0 && backings.every((b) => b.length > 0);
    const kept = backed
      ? [...new Set(backings.flat().map((b) => cite(b.passageIndex, b.quote)))]
      : [];
    const claim = isClaim(segment.text) && !isRefusal(segment.text);
    if (claim) {
      previous = plain;
      if (ownYear) previousYear = singleYear(plain);
    }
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
