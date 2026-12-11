import type { AnswerBlock } from './api';

/** One sentence or list line of a model's answer, with the [n] markers it ended with. */
export type AnswerSegment = { text: string; markers: number[] };

// A citation marker, with any spaces before it: " [1]", "[2, 4]", "[3;5]".
const MARKER = /^\s*\[(\d+(?:\s*[,;]\s*\d+)*)\]/;
const MARKERS_GLOBAL = /\s*\[(\d+(?:\s*[,;]\s*\d+)*)\]/g;

function numbers(group: string): number[] {
  return group.split(/[,;]/).map((s) => Number(s.trim()));
}

/**
 * Where a quote sits in a passage, allowing any whitespace between its words: quotes join a
 * PDF's wrapped lines with spaces, while the passage keeps the line breaks.
 */
export function locateQuote(text: string, quote: string): { start: number; end: number } | null {
  const words = quote.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const pattern = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  const match = new RegExp(pattern).exec(text);
  return match ? { start: match.index, end: match.index + match[0].length } : null;
}

/** The answer as a reader sees it: the same text with every [n] marker removed. */
export function stripMarkers(text: string): string {
  return text.replace(MARKERS_GLOBAL, '');
}

/**
 * Splits model output into sentences and list lines, moving each [n] marker onto the sentence it
 * belongs to (written before or just after the full stop). Joining the segments' text gives
 * stripMarkers(text) exactly. Decimal points ("2.5") and the "1." that opens a numbered list
 * line don't end sentences.
 */
export function splitAnswer(text: string): AnswerSegment[] {
  const out: AnswerSegment[] = [];
  let buf = '';
  let markers: number[] = [];

  const push = () => {
    if (!buf.trim() && markers.length === 0) {
      const last = out.at(-1);
      if (last) last.text += buf;
      buf = '';
      return;
    }
    out.push({ text: buf, markers: [...new Set(markers)] });
    buf = '';
    markers = [];
  };
  const takeMarkers = (i: number): number => {
    let at = i;
    let m = MARKER.exec(text.slice(at));
    while (m) {
      markers.push(...numbers(m[1] ?? ''));
      at += m[0].length;
      m = MARKER.exec(text.slice(at));
    }
    return at;
  };

  let i = 0;
  while (i < text.length) {
    const next = takeMarkers(i);
    if (next !== i) {
      i = next;
      continue;
    }
    const ch = text[i] ?? '';
    buf += ch;
    i++;
    if (ch === '\n') {
      push();
      continue;
    }
    if (ch === '.' || ch === '!' || ch === '?') {
      const decimal = ch === '.' && /\d/.test(text[i - 2] ?? '') && /\d/.test(text[i] ?? '');
      if (decimal) continue;
      // "1." opening a line numbers a list item: the item's sentence comes after it.
      const lineStart = text.lastIndexOf('\n', i - 1) + 1;
      if (
        ch === '.' &&
        /\s/.test(text[i] ?? '') &&
        /^[ \t]*\d{1,2}\.$/.test(text.slice(lineStart, i))
      ) {
        continue;
      }
      i = takeMarkers(i);
      if (i >= text.length || /\s/.test(text[i] ?? '')) {
        while (text[i] === ' ') {
          buf += ' ';
          i++;
        }
        push();
      }
    }
  }
  push();
  return out;
}

/** A piece of an answer line: text (flagged when unverified) or a citation chip. */
export type AnswerInline<C> = { text: string; flag?: AnswerBlock['flag'] } | { chip: C };
export type AnswerLine<C> = AnswerInline<C>[];

/** How an answer reads on screen: paragraphs, and the lists the model wrote with "-" or "1.". */
export type AnswerLayout<C> =
  | { kind: 'paragraph'; lines: AnswerLine<C>[] }
  | { kind: 'bullets'; items: AnswerLine<C>[] }
  | { kind: 'numbered'; start: number; items: AnswerLine<C>[] };

const BULLET = /^\s*[-*•](?:\s+|$)/;
const NUMBERED = /^\s*(\d{1,2})[.)](?:\s+|$)/;

/** Drops the spaces at either end of a line, and any text piece left empty by that. */
function trimLine<C>(line: AnswerLine<C>): AnswerLine<C> {
  const out = line.filter((p) => !('text' in p) || p.text !== '');
  while (out.length > 0) {
    const first = out[0];
    if (!first || !('text' in first)) break;
    const text = first.text.replace(/^\s+/, '');
    if (text) {
      out[0] = { ...first, text };
      break;
    }
    out.shift();
  }
  while (out.length > 0) {
    const last = out[out.length - 1];
    if (!last || !('text' in last)) break;
    const text = last.text.replace(/\s+$/, '');
    if (text) {
      out[out.length - 1] = { ...last, text };
      break;
    }
    out.pop();
  }
  return out;
}

/** The text a line opens with, up to its first chip; it may span several pieces. */
function leadOf<C>(line: AnswerLine<C>): string {
  let lead = '';
  for (const p of line) {
    if (!('text' in p)) break;
    lead += p.text;
  }
  return lead;
}

/** The line without the first `n` characters of its text, and without pieces that held only them. */
function dropLead<C>(line: AnswerLine<C>, n: number): AnswerLine<C> {
  const out: AnswerLine<C> = [];
  let left = n;
  for (const p of line) {
    if (left > 0 && 'text' in p) {
      if (p.text.length <= left) {
        left -= p.text.length;
        continue;
      }
      out.push({ ...p, text: p.text.slice(left) });
      left = 0;
      continue;
    }
    out.push(p);
  }
  return out;
}

/**
 * Lays an answer out in lines: consecutive "-", "*", "•" or "1." lines become a list without
 * their markers, and other lines group into paragraphs that a blank line ends. Citations and
 * flags stay on the line they belong to. A marker can sit in a piece of its own (older answers
 * were checked with "1." split from its sentence); it goes, flag and all. A marker whose item
 * hasn't streamed in yet shows nothing. A line that interrupts a numbered list ends it, and the
 * next item starts a new list at its own number, so no number is lost.
 */
export function layoutAnswer<C>(inlines: AnswerInline<C>[]): AnswerLayout<C>[] {
  const lines: AnswerLine<C>[] = [[]];
  for (const piece of inlines) {
    if (!('text' in piece)) {
      lines[lines.length - 1]?.push(piece);
      continue;
    }
    piece.text.split('\n').forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part) lines[lines.length - 1]?.push({ ...piece, text: part });
    });
  }

  const out: AnswerLayout<C>[] = [];
  let open: AnswerLayout<C> | null = null;
  let gap = false;
  for (const raw of lines) {
    const line = trimLine(raw);
    if (line.length === 0) {
      gap = true;
      continue;
    }
    const lead = leadOf(line);
    const bullet = BULLET.exec(lead);
    const numbered = bullet ? null : NUMBERED.exec(lead);
    const marker = bullet ?? numbered;
    if (marker) {
      const item = trimLine(dropLead(line, marker[0].length));
      if (item.length === 0) continue;
      // A blank line between two items of one list doesn't end the list.
      const kind = bullet ? 'bullets' : 'numbered';
      if (open && open.kind !== 'paragraph' && open.kind === kind) {
        open.items.push(item);
      } else {
        open =
          kind === 'bullets'
            ? { kind, items: [item] }
            : { kind, start: Number(numbered?.[1] ?? 1), items: [item] };
        out.push(open);
      }
    } else if (open?.kind === 'paragraph' && !gap) {
      open.lines.push(line);
    } else {
      open = { kind: 'paragraph', lines: [line] };
      out.push(open);
    }
    gap = false;
  }
  return out;
}

/** A checked answer's sentences as inlines: each sentence, its citations, then the space after it. */
export function inlinesFromBlocks(blocks: AnswerBlock[]): AnswerInline<number>[] {
  const out: AnswerInline<number>[] = [];
  for (const b of blocks) {
    const body = b.text.replace(/\s+$/, '');
    const tail = b.text.slice(body.length);
    if (body) out.push({ text: body, flag: b.flag });
    for (const n of b.citations) out.push({ chip: n });
    if (tail) out.push({ text: tail, flag: null });
  }
  return out;
}

/** Text still streaming in, as inlines: each complete [n] marker becomes a chip. */
export function inlinesFromText(text: string): AnswerInline<number>[] {
  const out: AnswerInline<number>[] = [];
  let last = 0;
  for (const m of text.matchAll(MARKERS_GLOBAL)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at) });
    for (const n of numbers(m[1] ?? '')) out.push({ chip: n });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}
