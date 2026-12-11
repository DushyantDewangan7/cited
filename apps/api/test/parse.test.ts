import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow } from 'docx';
import { describe, expect, it } from 'vitest';
import { parseDocx } from '../src/ingest/parse/docx';
import { parsePdf } from '../src/ingest/parse/pdf';
import { parseText } from '../src/ingest/parse/text';
import { makeBlankPdf, makePdf, makeTablePdf } from './fixtures';

describe('parsePdf', () => {
  it('returns one page per PDF page, numbered from 1, text in order', async () => {
    const pdf = await makePdf([
      ['Section 4 Flood', 'We pay for flood damage.'],
      ['Section 5 Theft'],
      ['Section 6 Fire'],
    ]);
    const doc = await parsePdf(pdf, { maxPages: 500 });
    expect(doc.pageCount).toBe(3);
    expect(doc.pages.map((p) => p.pageNo)).toEqual([1, 2, 3]);
    expect(doc.pages.every((p) => p.method === 'text')).toBe(true);
    const first = doc.pages[0]?.markdown ?? '';
    expect(first.indexOf('Section 4 Flood')).toBeLessThan(
      first.indexOf('We pay for flood damage.'),
    );
    expect(doc.pages[1]?.markdown).toContain('Section 5 Theft');
  });

  it('marks pages with no text layer as empty', async () => {
    const doc = await parsePdf(await makeBlankPdf(2), { maxPages: 500 });
    expect(doc.pages.map((p) => p.method)).toEqual(['empty', 'empty']);
  });

  it('refuses a PDF over the page limit', async () => {
    const pdf = await makePdf([['one'], ['two'], ['three']]);
    await expect(parsePdf(pdf, { maxPages: 2 })).rejects.toMatchObject({ code: 'too_many_pages' });
  });

  it('marks a page of aligned figures as a table and scores it by its figures', async () => {
    const pdf = await makeTablePdf([
      ['Channel', '2025', '2024', 'Change'],
      ['Online', '4,320', '2,960', '46%'],
      ['Retail', '1,210', '1,380', '-12%'],
      ['Wholesale', '880', '910', '-3%'],
    ]);
    const [page] = (await parsePdf(pdf, { maxPages: 500 })).pages;
    expect(page).toMatchObject({ layout: 'table', method: 'text', tableScore: 11 });
    expect(page?.markdown).toContain('Online 4,320 2,960 46%');
  });

  it('keeps prose as prose, also when it is set in columns', async () => {
    const prose = await makePdf([
      ['Section 4 Flood', 'We pay up to 2,500 per claim.', 'Claims are filed within 30 days.'],
    ]);
    const columns = await makeTablePdf([
      ['The insurer pays', 'for flood damage', 'after the waiting'],
      ['period ends and', 'the claim form is', 'returned to us with'],
      ['the receipts for', 'every repair that', 'was carried out.'],
    ]);
    for (const pdf of [prose, columns]) {
      const [page] = (await parsePdf(pdf, { maxPages: 500 })).pages;
      expect(page).toMatchObject({ layout: 'prose', tableScore: 0 });
    }
  });

  it('reports a damaged PDF as unreadable', async () => {
    const junk = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('not really a pdf at all')]);
    await expect(parsePdf(junk, { maxPages: 500 })).rejects.toMatchObject({
      code: 'unreadable_file',
    });
  });
});

describe('parseDocx', () => {
  it('keeps headings as markdown headings and tables as pipe tables', async () => {
    const docx = new Document({
      sections: [
        {
          children: [
            new Paragraph({ text: 'Leave policy', heading: HeadingLevel.HEADING_1 }),
            new Paragraph('Staff accrue leave monthly.'),
            new Table({
              rows: [
                new TableRow({
                  children: [
                    new TableCell({ children: [new Paragraph('Grade')] }),
                    new TableCell({ children: [new Paragraph('Days')] }),
                  ],
                }),
                new TableRow({
                  children: [
                    new TableCell({ children: [new Paragraph('A | senior')] }),
                    new TableCell({ children: [new Paragraph('30')] }),
                  ],
                }),
              ],
            }),
          ],
        },
      ],
    });
    const doc = await parseDocx(Buffer.from(await Packer.toBuffer(docx)));
    const md = doc.pages[0]?.markdown ?? '';
    expect(doc.pageCount).toBeNull();
    expect(doc.pages[0]?.pageNo).toBeNull();
    expect(md).toContain('# Leave policy');
    expect(md).toContain('| Grade | Days |');
    expect(md).toContain('| --- | --- |');
    expect(md).toContain('| A \\| senior | 30 |');
  });

  it('reports a damaged DOCX as unreadable', async () => {
    const junk = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5]);
    await expect(parseDocx(junk)).rejects.toMatchObject({ code: 'unreadable_file' });
  });
});

describe('parseText', () => {
  it('strips a byte-order mark and keeps markdown as written', () => {
    const doc = parseText(Buffer.from('﻿# Notes\n\nHello', 'utf8'), 'markdown');
    expect(doc.pages).toEqual([{ pageNo: null, markdown: '# Notes\n\nHello', method: 'text' }]);
  });
});
