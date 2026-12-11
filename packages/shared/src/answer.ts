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
 * stripMarkers(text) exactly. Decimal points ("2.5") don't end sentences.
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
