import { type AnswerBlock, isRefusal, splitAnswer, stripMarkers } from '@cited/shared';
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
    // Attribution: how an answer says where a fact comes from, not the fact itself.
    'according document documents version versions older newer earlier later previous ' +
    'previously current currently latest now states stated says said whereas while passage'
  ).split(' '),
);

/** Content words, folded to their first five letters so "covers" matches "covered". */
function words(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().match(/[\p{L}][\p{L}\p{N}'-]*/gu) ?? []) {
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

/** A line that reads like a table row: pipes, or mostly figures ("Online 4,320 2,960 46%"). */
function isTableLine(line: string): boolean {
  if (line.trim().startsWith('|')) return true;
  const tokens = line.trim().split(/\s+/);
  const figures = tokens.filter((t) => /\d/.test(t)).length;
  return tokens.length > 0 && figures / tokens.length >= 0.3;
}

/**
 * Passage sentences and table rows: the units a quote is taken from. PDF text breaks sentences
 * at the end of each visual line, so prose lines are joined first; table rows stay on their own.
 */
function sentencesOf(text: string): string[] {
  const units: string[] = [];
  let prose = '';
  let continues = false;
  const flush = () => {
    units.push(...prose.split(/(?<=[.!?])\s+/));
    prose = '';
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || isTableLine(line) || /^#{1,6}\s/.test(line)) {
      flush();
      if (line) units.push(line.replace(/^#{1,6}\s+/, ''));
      continues = false;
      continue;
    }
    // Only a long line without closing punctuation wraps into the next; short ones are titles.
    if (!continues) flush();
    prose = prose ? `${prose} ${line}` : line;
    continues = line.split(/\s+/).length >= 8 && !/[.!?:]$/.test(line);
  }
  flush();
  return units.map((s) => s.trim()).filter(Boolean);
}

/** Years say little about which row holds an answer; the other figures say a lot. */
function numberWeight(n: string): number {
  const value = Number(n);
  return Number.isInteger(value) && value >= 1900 && value <= 2100 ? 1 : 3;
}

/** Negation and exclusion: a claim and its source must agree on these, like they must on numbers. */
const NEGATION =
  /\b(?:not|no|never|none|nor|neither|without|except|unless|cannot)\b|n't\b|\bexclu/i;

/** Whether the claim's figures all occur in `source` and most of its words do too. */
function covers(claim: string, source: string): boolean {
  const claimNumbers = numbers(claim);
  const sourceNumbers = new Set(numbers(source));
  if (claimNumbers.some((n) => !sourceNumbers.has(n))) return false;
  const claimWords = words(claim);
  const sourceWords = words(source);
  let shared = 0;
  for (const w of claimWords) if (sourceWords.has(w)) shared++;
  // A real majority of the claim must be there; matched figures count as evidence.
  const total = claimWords.size + claimNumbers.length;
  return total > 0 && (shared + claimNumbers.length) / total >= 0.6;
}

/**
 * The passage sentence sharing the most words and figures with the claim, copied verbatim. It
 * must also agree in polarity: "is not covered" is never backed by "is covered".
 */
function bestQuote(claim: string, passage: string): string {
  const claimWords = words(claim);
  const claimNumbers = numbers(claim);
  const negative = NEGATION.test(claim);
  let best = '';
  let bestScore = 0;
  for (const sentence of sentencesOf(passage)) {
    if (NEGATION.test(sentence) !== negative) continue;
    const sw = words(sentence);
    let score = 0;
    for (const w of claimWords) if (sw.has(w)) score++;
    for (const n of claimNumbers) if (numbers(sentence).includes(n)) score += numberWeight(n);
    if (score > bestScore) {
      bestScore = score;
      best = sentence;
    }
  }
  return best;
}

/**
 * Does the passage back the claim? Every number in the claim must appear in the passage (wrong
 * numbers are the dangerous failure), and the claim's content words must largely appear there.
 * The quote is the passage sentence sharing the most words with the claim, copied verbatim.
 */
function support(claim: string, passage: string): { ok: boolean; quote: string } {
  if (!covers(claim, passage)) return { ok: false, quote: '' };
  const quote = bestQuote(claim, passage);
  return { ok: quote !== '', quote };
}

const OLDER = 'older|earlier|previous|prior|former|superseded|original';
const NEWER = 'newer|newest|current|latest|updated|new|revised';

/**
 * "The older version", "the current version": the adjective names the version a fact is from.
 * Only the word "version" makes a reference: "prior year" or "the new roof" names no version.
 * Group 1 is an older version, group 2 a newer one. Only the adjective is matched, so the
 * "version 2" in "the current version 2" still reads as a number.
 */
const NAMED_VERSION = new RegExp(String.raw`\b(?:(${OLDER})|(${NEWER}))(?=\s+versions?\b)`, 'gi');

/** "Version 2" or "v2", but not a software version such as "version 2.1" or "v2.0". */
const NUMBERED_VERSION = /\b(?:version\s+|v)(\d+)\b(?![.,]\d)/gi;

type VersionRef = { older: boolean; newer: boolean; numbers: number[] };

/** The version a sentence says its fact comes from, if it names one: older, newer or numbered. */
function versionRef(sentence: string): VersionRef {
  const named = [...sentence.matchAll(NAMED_VERSION)];
  return {
    older: named.some((m) => m[1] !== undefined),
    newer: named.some((m) => m[2] !== undefined),
    numbers: [...sentence.matchAll(NUMBERED_VERSION)].map((m) => Number(m[1])),
  };
}

/**
 * Whether the passage comes from the version the sentence names. A sentence naming both an older
 * and a newer version fails for every passage: no one passage can back both halves.
 */
function fromVersion(passage: Passage, ref: VersionRef): boolean {
  if (ref.older && !passage.superseded) return false;
  if (ref.newer && passage.superseded) return false;
  return ref.numbers.length === 0 || ref.numbers.includes(passage.versionNo);
}

/**
 * The sentence without its version references, for checking against the passage text: the
 * "2" of "version 2" is checked against the passage's version, not looked for among its figures.
 */
function withoutVersionRefs(sentence: string): string {
  return sentence.replace(NAMED_VERSION, ' ').replace(NUMBERED_VERSION, ' ');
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
 * uncited or whose citations didn't hold up. A citation must back its sentence on its own:
 * passages that each hold part of a sentence don't show the parts belong together, so pooling
 * them would pass swapped figures or a year from one document beside an amount from another.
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
  const blocks: AnswerBlock[] = splitAnswer(text).map((segment) => {
    const ref = versionRef(segment.text);
    const fact = withoutVersionRefs(segment.text);
    const kept: number[] = [];
    for (const marker of segment.markers) {
      const passage = passages[marker - 1];
      if (!passage || !fromVersion(passage, ref)) continue;
      const { ok, quote } = support(fact, passage.content);
      if (!ok) continue;
      const n = cite(marker - 1, quote);
      if (!kept.includes(n)) kept.push(n);
    }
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
