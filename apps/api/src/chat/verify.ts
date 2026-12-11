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

/**
 * Does the passage back the claim? Every number in the claim must appear in the passage (wrong
 * numbers are the dangerous failure), and the claim's content words must largely appear there.
 * The quote is the passage sentence sharing the most words with the claim, copied verbatim.
 */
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

function support(claim: string, passage: string): { ok: boolean; quote: string } {
  if (!covers(claim, passage)) return { ok: false, quote: '' };
  const quote = bestQuote(claim, passage);
  return { ok: quote !== '', quote };
}

/**
 * A claim that compares figures from several passages ("2,500 in the old version, 5,000 in the
 * new one [1][2]") is backed by them together: the passages jointly cover it, and each passage
 * kept supplies a quoted sentence holding at least one of the claim's figures. Every figure
 * must sit in some quote. Returns the quote per passage ('' for a passage that adds nothing),
 * or null when the passages don't back the claim even together.
 */
function supportTogether(claim: string, passages: string[]): string[] | null {
  const claimNumbers = numbers(claim);
  if (claimNumbers.length < 2 || !covers(claim, passages.join('\n'))) return null;
  const quotes = passages.map((p) => {
    const quote = bestQuote(claim, p);
    const held = numbers(quote);
    return claimNumbers.some((n) => held.includes(n)) ? quote : '';
  });
  const quoted = new Set(quotes.flatMap((q) => numbers(q)));
  return claimNumbers.every((n) => quoted.has(n)) ? quotes : null;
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
 * uncited or whose citations didn't hold up.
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
    const kept: number[] = [];
    const cited = segment.markers.filter((m) => passages[m - 1] !== undefined);
    for (const marker of cited) {
      const { ok, quote } = support(segment.text, passages[marker - 1]?.content ?? '');
      if (!ok) continue;
      const n = cite(marker - 1, quote);
      if (!kept.includes(n)) kept.push(n);
    }
    if (kept.length === 0 && cited.length > 1) {
      const quotes = supportTogether(
        segment.text,
        cited.map((m) => passages[m - 1]?.content ?? ''),
      );
      quotes?.forEach((quote, i) => {
        const marker = cited[i];
        if (!quote || marker === undefined) return;
        const n = cite(marker - 1, quote);
        if (!kept.includes(n)) kept.push(n);
      });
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
