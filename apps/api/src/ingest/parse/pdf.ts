import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { IngestError, type ParsedDoc, type ParsedPage } from '../types';

type Item = { str: string; x: number; y: number; w: number; h: number };
type Line = { y: number; h: number; items: Item[] };

/** Fewer letters or digits than this and the page has no usable text layer (a scan). */
const MIN_CHARS = 3;

function toItems(raw: unknown[]): Item[] {
  const items: Item[] = [];
  for (const it of raw as {
    str?: string;
    transform?: number[];
    width?: number;
    height?: number;
  }[]) {
    if (typeof it.str !== 'string' || !it.str.trim() || !it.transform) continue;
    items.push({
      str: it.str,
      x: it.transform[4] ?? 0,
      y: it.transform[5] ?? 0,
      w: it.width ?? 0,
      h: Math.abs(it.height ?? 0) || Math.abs(it.transform[3] ?? 0),
    });
  }
  return items;
}

/** Groups items into lines, top to bottom; items on a line stay in reading order later. */
function groupLines(items: Item[]): Line[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Line[] = [];
  for (const item of sorted) {
    const line = lines.at(-1);
    if (line && Math.abs(line.y - item.y) <= Math.max(2, Math.min(line.h, item.h) * 0.5)) {
      line.items.push(item);
      line.h = Math.max(line.h, item.h);
    } else {
      lines.push({ y: item.y, h: item.h, items: [item] });
    }
  }
  for (const line of lines) line.items.sort((a, b) => a.x - b.x);
  return lines;
}

/** Splits a line where the gap between items is wider than a word space: table cells, columns. */
function cells(line: Line): string[] {
  const out: string[] = [];
  let end = Number.NEGATIVE_INFINITY;
  for (const item of line.items) {
    if (out.length === 0 || item.x - end > Math.max(line.h, 6)) out.push(item.str.trim());
    else out[out.length - 1] = `${out.at(-1)} ${item.str.trim()}`;
    end = item.x + item.w;
  }
  return out;
}

/**
 * How table-like a page is: the number of cells holding figures, counted on lines that split
 * into three or more separate cells. Zero unless at least three such lines exist and figures
 * fill at least 30% of their cells, so prose set in columns doesn't count.
 */
export function tableScore(items: Item[]): number {
  let rows = 0;
  let total = 0;
  let figures = 0;
  for (const line of groupLines(items)) {
    const row = cells(line);
    if (row.length < 3) continue;
    rows++;
    total += row.length;
    figures += row.filter((c) => /\d/.test(c)).length;
  }
  return rows >= 3 && figures >= total * 0.3 ? figures : 0;
}

/** Rebuilds reading order: lines top to bottom, words left to right, blank lines at paragraph gaps. */
export function pageMarkdown(items: Item[]): string {
  if (items.length === 0) return '';
  const lines = groupLines(items);
  const heights = items.map((i) => i.h).sort((a, b) => a - b);
  const median = heights[Math.floor(heights.length / 2)] ?? 0;

  const out: string[] = [];
  let prev: Line | null = null;
  for (const line of lines) {
    let text = '';
    let end = Number.NEGATIVE_INFINITY;
    for (const item of line.items) {
      if (text && item.x - end > item.h * 0.15) text += ' ';
      text += item.str;
      end = item.x + item.w;
    }
    text = text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (prev && prev.y - line.y > Math.max(prev.h, line.h) * 1.8) out.push('');
    // Noticeably larger, short, unpunctuated lines read as headings; they give chunks a section path.
    const heading =
      median > 0 && line.h >= median * 1.25 && text.length <= 120 && !/[.:;,]$/.test(text);
    out.push(heading ? `## ${text}` : text);
    prev = line;
  }
  return out.join('\n');
}

// pdf.js needs its character maps (CJK and other non-Latin fonts) and standard font metrics
// from disk when it runs in Node; without them such PDFs extract as garbage or nothing.
const PDFJS_DIR = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
// pdf.js wants forward slashes and a trailing slash, on Windows too.
const asDirUrl = (path: string) => `${path.split('\\').join('/')}/`;
const CMAP_URL = asDirUrl(join(PDFJS_DIR, 'cmaps'));
const STANDARD_FONTS_URL = asDirUrl(join(PDFJS_DIR, 'standard_fonts'));

export async function parsePdf(buf: Buffer, opts: { maxPages: number }): Promise<ParsedDoc> {
  const task = getDocument({
    data: new Uint8Array(buf),
    cMapUrl: CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: STANDARD_FONTS_URL,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  try {
    let pdf: Awaited<typeof task.promise>;
    try {
      pdf = await task.promise;
    } catch (err) {
      const name = (err as Error)?.name;
      throw new IngestError(
        name === 'PasswordException' ? 'password_protected' : 'unreadable_file',
        false,
        err,
      );
    }
    if (pdf.numPages > opts.maxPages) throw new IngestError('too_many_pages');
    const pages: ParsedPage[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      // One broken page is reported as unreadable; it doesn't sink the whole document.
      let markdown = '';
      let score = 0;
      try {
        const page = await pdf.getPage(n);
        const content = await page.getTextContent();
        const items = toItems(content.items);
        markdown = pageMarkdown(items);
        score = tableScore(items);
        page.cleanup();
      } catch {
        markdown = '';
      }
      const chars = markdown.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
      pages.push({
        pageNo: n,
        markdown,
        method: chars < MIN_CHARS ? 'empty' : 'text',
        layout: score > 0 ? 'table' : 'prose',
        tableScore: score,
      });
    }
    return { pages, pageCount: pdf.numPages };
  } catch (err) {
    if (err instanceof IngestError) throw err;
    throw new IngestError('unreadable_file', false, err);
  } finally {
    await task.destroy();
  }
}
