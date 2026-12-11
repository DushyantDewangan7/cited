import type { ChunkDraft, ParsedDoc } from './types';

/** Rough token count for sizing chunks; exactness doesn't matter here. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'table'; header: string[]; rows: string[] }
  | { type: 'text'; text: string };

const TABLE_LINE = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR = /^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/;
const HEADING = /^(#{1,6})\s+(.*\S)\s*$/;

/** Splits markdown into headings, pipe tables (header + separator + rows) and paragraphs. */
export function parseBlocks(markdown: string): Block[] {
  const lines = markdown.split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    const text = para.join('\n').trim();
    if (text) blocks.push({ type: 'text', text });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ type: 'heading', level: heading[1]?.length ?? 1, text: heading[2] ?? '' });
      continue;
    }
    if (TABLE_LINE.test(line) && TABLE_SEPARATOR.test(lines[i + 1] ?? '')) {
      flush();
      const header = [line.trim(), (lines[i + 1] ?? '').trim()];
      const rows: string[] = [];
      i += 2;
      while (i < lines.length && TABLE_LINE.test(lines[i] ?? ''))
        rows.push((lines[i++] ?? '').trim());
      i--;
      blocks.push({ type: 'table', header, rows });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    para.push(line);
  }
  flush();
  return blocks;
}

export function countTables(doc: ParsedDoc): number {
  return doc.pages.reduce(
    (n, p) => n + parseBlocks(p.markdown).filter((b) => b.type === 'table').length,
    0,
  );
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+/).filter(Boolean);
}

/** Last whole sentences of a passage, up to `tokens`, to repeat at the start of the next chunk. */
function tail(text: string, tokens: number): string {
  const parts = sentences(text);
  const kept: string[] = [];
  let size = 0;
  for (let i = parts.length - 1; i >= 0; i--) {
    const s = parts[i] ?? '';
    if (size + estimateTokens(s) > tokens && kept.length > 0) break;
    kept.unshift(s);
    size += estimateTokens(s);
  }
  return kept.join(' ');
}

/** Breaks a run of text with no sentence ends into pieces at word boundaries. */
function hardSplit(text: string, tokens: number): string[] {
  const words = text.split(/\s+/);
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    if (cur && estimateTokens(`${cur} ${w}`) > tokens) {
      out.push(cur);
      cur = w;
    } else {
      cur = cur ? `${cur} ${w}` : w;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export type ChunkOptions = {
  targetTokens?: number;
  overlapTokens?: number;
  maxTableTokens?: number;
};

/**
 * Splits a parsed document into passages for retrieval.
 * - ~700 tokens each, with ~100 tokens of overlap between consecutive prose passages.
 * - A table stays whole unless it is over 1,200 tokens; then it splits by rows and every piece
 *   repeats the header, so no piece is a column of numbers without its labels.
 * - PDF passages never cross a page boundary, so a citation names one page.
 */
export function chunkDocument(doc: ParsedDoc, opts: ChunkOptions = {}): ChunkDraft[] {
  const target = opts.targetTokens ?? 700;
  const overlap = opts.overlapTokens ?? 100;
  const maxTable = opts.maxTableTokens ?? 1200;
  const out: ChunkDraft[] = [];
  const headings: string[] = [];
  const path = () => (headings.length ? headings.filter(Boolean).join(' › ') : null);

  for (const page of doc.pages) {
    if (page.method === 'empty' || !page.markdown.trim()) continue;
    let parts: string[] = [];
    let tokens = 0;
    let hasTable = false;
    let hasContent = false;
    let chunkPath = path();
    let lastProse = '';

    const emit = () => {
      const content = parts.join('\n\n').trim();
      if (content && hasContent) {
        out.push({
          ordinal: out.length,
          pageStart: page.pageNo,
          pageEnd: page.pageNo,
          headingPath: chunkPath,
          kind: hasTable ? 'table' : 'text',
          content,
        });
      }
      parts = [];
      tokens = 0;
      hasTable = false;
      hasContent = false;
      chunkPath = path();
    };
    const add = (text: string, isTable = false) => {
      parts.push(text);
      tokens += estimateTokens(text);
      hasContent = true;
      if (isTable) hasTable = true;
    };
    const emitWithOverlap = () => {
      const carry = !hasTable && lastProse ? tail(lastProse, overlap) : '';
      emit();
      if (carry) add(carry);
      lastProse = carry;
    };

    for (const block of parseBlocks(page.markdown)) {
      if (block.type === 'heading') {
        if (hasContent && tokens >= target / 3) {
          emit();
          lastProse = '';
        }
        headings.length = block.level - 1;
        headings[block.level - 1] = block.text;
        if (!hasContent) chunkPath = path();
        parts.push(`${'#'.repeat(block.level)} ${block.text}`);
        tokens += estimateTokens(block.text);
        continue;
      }

      if (block.type === 'table') {
        const header = block.header.join('\n');
        const whole = [header, ...block.rows].join('\n');
        if (estimateTokens(whole) <= maxTable) {
          if (hasContent && tokens + estimateTokens(whole) > target) emit();
          add(whole, true);
          lastProse = '';
          if (tokens >= target) emit();
          continue;
        }
        if (hasContent) emit();
        let piece: string[] = [];
        for (const row of block.rows) {
          const next = [header, ...piece, row].join('\n');
          if (piece.length && estimateTokens(next) > target) {
            add([header, ...piece].join('\n'), true);
            emit();
            piece = [];
          }
          piece.push(row);
        }
        if (piece.length) {
          add([header, ...piece].join('\n'), true);
          emit();
        }
        lastProse = '';
        continue;
      }

      const size = estimateTokens(block.text);
      if (size <= target) {
        if (hasContent && tokens + size > target) emitWithOverlap();
        add(block.text);
        lastProse = lastProse ? `${lastProse} ${block.text}` : block.text;
        continue;
      }
      // A paragraph too long for one chunk is packed sentence by sentence. Sentences of the same
      // paragraph join with a space; the overlap carried into a new chunk continues it.
      let inParagraph = false;
      for (const sentence of sentences(block.text)) {
        const pieces = estimateTokens(sentence) > target ? hardSplit(sentence, target) : [sentence];
        for (const piece of pieces) {
          if (hasContent && tokens + estimateTokens(piece) > target) {
            emitWithOverlap();
            inParagraph = parts.length > 0;
          }
          if (inParagraph && parts.length > 0) {
            parts[parts.length - 1] = `${parts.at(-1)} ${piece}`;
            tokens += estimateTokens(piece) + 1;
            hasContent = true;
          } else {
            add(piece);
          }
          inParagraph = true;
          lastProse = lastProse ? `${lastProse} ${piece}` : piece;
        }
      }
    }
    emit();
  }
  return out.map((c, i) => ({ ...c, ordinal: i }));
}

/** The text that gets embedded: the passage plus where it lives, so short passages keep context. */
export function embeddingInput(title: string, c: ChunkDraft): string {
  const section = c.headingPath ? ` — ${c.headingPath}` : '';
  const page = c.pageStart ? ` (page ${c.pageStart})` : '';
  return `${title}${section}${page}\n\n${c.content}`;
}

/**
 * The text an overview is written from: a short document whole, a long one as an even sample
 * of its passages from start to end, within `budget` characters.
 */
export function overviewText(drafts: ChunkDraft[], budget = 24_000): string {
  const sep = '\n\n';
  const total = drafts.reduce((n, d) => n + d.content.length + sep.length, 0);
  if (total <= budget) return drafts.map((d) => d.content).join(sep);
  const count = Math.max(1, Math.floor(budget / (total / drafts.length)));
  const picked: string[] = [];
  let used = 0;
  for (let i = 0; i < count; i++) {
    const index = Math.round((i * (drafts.length - 1)) / Math.max(1, count - 1));
    const content = drafts[index]?.content ?? '';
    if (used + content.length + sep.length > budget) break;
    picked.push(content);
    used += content.length + sep.length;
  }
  return picked.join(sep);
}
