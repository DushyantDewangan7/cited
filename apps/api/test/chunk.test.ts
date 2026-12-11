import { describe, expect, it } from 'vitest';
import { chunkDocument, countTables, embeddingInput, estimateTokens } from '../src/ingest/chunk';
import type { ParsedDoc } from '../src/ingest/types';

const page = (pageNo: number | null, markdown: string) =>
  ({ pageNo, markdown, method: 'text' }) as const;

function table(rows: number): string {
  const lines = ['| Item | Limit | Excess |', '| --- | --- | --- |'];
  for (let i = 1; i <= rows; i++) lines.push(`| Item ${i} | ${i * 100} | ${i * 10} |`);
  return lines.join('\n');
}

function prose(sentences: number): string {
  return Array.from(
    { length: sentences },
    (_, i) => `Sentence number ${i + 1} explains one more detail of the cover in plain words.`,
  ).join(' ');
}

describe('chunkDocument', () => {
  it('keeps a 30-row table whole in a single chunk', () => {
    const doc: ParsedDoc = { pageCount: 1, pages: [page(1, `Limits below.\n\n${table(30)}`)] };
    const chunks = chunkDocument(doc);
    const withTable = chunks.filter((c) => c.content.includes('| Item 1 |'));
    expect(withTable).toHaveLength(1);
    expect(withTable[0]?.content).toContain('| Item 30 |');
    expect(withTable[0]?.kind).toBe('table');
  });

  it('splits a huge table by rows and repeats the header on every piece', () => {
    const doc: ParsedDoc = { pageCount: 1, pages: [page(1, table(400))] };
    const chunks = chunkDocument(doc);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.content.startsWith('| Item | Limit | Excess |\n| --- | --- | --- |')).toBe(true);
      expect(c.kind).toBe('table');
    }
    const rows = chunks.flatMap((c) => c.content.split('\n').slice(2));
    expect(rows).toHaveLength(400);
  });

  it('splits long prose near the target size with overlap between neighbours', () => {
    const doc: ParsedDoc = { pageCount: null, pages: [page(null, prose(120))] };
    const chunks = chunkDocument(doc);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const c of chunks) expect(estimateTokens(c.content)).toBeLessThanOrEqual(800);
    for (let i = 1; i < chunks.length; i++) {
      const tail = chunks[i - 1]?.content.split('. ').slice(-1)[0]?.slice(0, 40) ?? '';
      expect(chunks[i]?.content).toContain(tail);
    }
  });

  it('never mixes pages in one chunk', () => {
    const doc: ParsedDoc = {
      pageCount: 2,
      pages: [page(1, 'Short first page.'), page(2, 'Short second page.')],
    };
    const chunks = chunkDocument(doc);
    expect(chunks.map((c) => [c.pageStart, c.pageEnd])).toEqual([
      [1, 1],
      [2, 2],
    ]);
  });

  it('carries the heading path into later chunks', () => {
    const doc: ParsedDoc = {
      pageCount: 2,
      pages: [page(1, '# Policy\n\nIntro.\n\n## Exclusions'), page(2, 'War and nuclear risks.')],
    };
    const chunks = chunkDocument(doc);
    const last = chunks.at(-1);
    expect(last?.headingPath).toBe('Policy › Exclusions');
    expect(last?.content).toContain('War and nuclear risks.');
  });

  it('numbers chunks from 0 without gaps and skips empty pages', () => {
    const doc: ParsedDoc = {
      pageCount: 3,
      pages: [page(1, prose(60)), { pageNo: 2, markdown: '   ', method: 'empty' }, page(3, 'End.')],
    };
    const chunks = chunkDocument(doc);
    expect(chunks.map((c) => c.ordinal)).toEqual(chunks.map((_, i) => i));
    expect(chunks.some((c) => c.pageStart === 2)).toBe(false);
  });
});

describe('countTables', () => {
  it('counts each markdown table once', () => {
    const doc: ParsedDoc = {
      pageCount: 2,
      pages: [page(1, `${table(2)}\n\ntext\n\n${table(3)}`), page(2, table(1))],
    };
    expect(countTables(doc)).toBe(3);
  });
});

describe('embeddingInput', () => {
  it('prefixes the passage with its document, section and page', () => {
    const input = embeddingInput('Home policy.pdf', {
      ordinal: 0,
      pageStart: 12,
      pageEnd: 12,
      headingPath: 'Cover › Flood',
      kind: 'text',
      content: 'Deductible 2,500.',
    });
    expect(input).toBe('Home policy.pdf — Cover › Flood (page 12)\n\nDeductible 2,500.');
  });
});
