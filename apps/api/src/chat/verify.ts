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
    'also only any all each per than such about after before over under up out more most'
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

/** Passage sentences and table rows: the units a quote is taken from. */
function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Does the passage back the claim? Every number in the claim must appear in the passage (wrong
 * numbers are the dangerous failure), and the claim's content words must largely appear there.
 * The quote is the passage sentence sharing the most words with the claim, copied verbatim.
 */
function support(claim: string, passage: string): { ok: boolean; quote: string } {
  const passageNumbers = new Set(numbers(passage));
  if (numbers(claim).some((n) => !passageNumbers.has(n))) return { ok: false, quote: '' };
  const claimWords = words(claim);
  const passageWords = words(passage);
  let shared = 0;
  for (const w of claimWords) if (passageWords.has(w)) shared++;
  const ok =
    claimWords.size === 0
      ? numbers(claim).length > 0
      : shared / claimWords.size >= 0.3 || shared >= 3;
  if (!ok) return { ok: false, quote: '' };
  let best = '';
  let bestScore = -1;
  for (const sentence of sentencesOf(passage)) {
    const sw = words(sentence);
    let score = 0;
    for (const w of claimWords) if (sw.has(w)) score++;
    for (const n of numbers(claim)) if (numbers(sentence).includes(n)) score += 2;
    if (score > bestScore) {
      bestScore = score;
      best = sentence;
    }
  }
  return { ok: true, quote: best || passage.slice(0, 300) };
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
  const blocks: AnswerBlock[] = splitAnswer(text).map((segment) => {
    const kept: number[] = [];
    for (const marker of segment.markers) {
      const passage = passages[marker - 1];
      if (!passage) continue;
      const { ok, quote } = support(segment.text, passage.content);
      if (!ok) continue;
      const key = `${marker - 1}\u0000${quote}`;
      let n = numberFor.get(key);
      if (n === undefined) {
        n = citations.length + 1;
        numberFor.set(key, n);
        citations.push({ n, passageIndex: marker - 1, citedText: quote });
      }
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
