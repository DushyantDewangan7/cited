import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { chooseHardPages, type PageInk, pageInk } from '../src/ingest/triage';
import type { ParsedPage } from '../src/ingest/types';
import { makeBlankPdf, makePdf, makeScanPdf } from './fixtures';

const page = (pageNo: number, markdown: string, tableScore = 0): ParsedPage => ({
  pageNo,
  markdown,
  method: markdown.trim() ? 'text' : 'empty',
  layout: tableScore > 0 ? 'table' : 'prose',
  tableScore,
});

const PROSE = 'We pay for flood damage after a waiting period of ninety days from the start.';
const SCANNED: PageInk = { imagePx: 480_000, contentBytes: 40 };
const DRAWN: PageInk = { imagePx: 0, contentBytes: 300 };
const BLANK: PageInk = { imagePx: 0, contentBytes: 0 };

describe('pageInk', () => {
  it('measures page images and drawing, so blank pages can be told from scans', async () => {
    const scan = await PDFDocument.load(await makeScanPdf(1, 'CONFIDENTIAL'));
    const text = await PDFDocument.load(await makePdf([['Section 4 Flood']]));
    const blank = await PDFDocument.load(await makeBlankPdf(1));
    expect(pageInk(scan, 0).imagePx).toBe(600 * 800);
    expect(pageInk(text, 0)).toMatchObject({ imagePx: 0 });
    expect(pageInk(text, 0).contentBytes).toBeGreaterThan(0);
    expect(pageInk(blank, 0)).toEqual({ imagePx: 0, contentBytes: 0 });
  });
});

describe('chooseHardPages', () => {
  it('sends pages that are images, with or without a text stamp, as scans', () => {
    const pages = [
      page(1, ''),
      page(2, 'CONFIDENTIAL 2'),
      page(3, 'Exhibit B. Signed copy of the agreement, scanned at the registry office.'),
      page(4, PROSE),
    ];
    const ink = (n: number) => (n === 4 ? DRAWN : SCANNED);
    expect(chooseHardPages(pages, ink, 40)).toEqual({
      chosen: [
        { pageNo: 1, need: 'scan' },
        { pageNo: 2, need: 'scan' },
        { pageNo: 3, need: 'scan' },
      ],
      skipped: [],
    });
  });

  it('leaves blank pages and short text pages alone', () => {
    const pages = [page(1, ''), page(2, 'Part II'), page(3, PROSE)];
    const ink = (n: number) => (n === 1 ? BLANK : DRAWN);
    expect(chooseHardPages(pages, ink, 40)).toEqual({ chosen: [], skipped: [] });
  });

  it('sends table pages after scans, densest first', () => {
    const pages = [page(1, 'Revenue 10 20 30', 6), page(2, ''), page(3, 'Assets 1 2 3', 15)];
    const ink = (n: number) => (n === 2 ? SCANNED : DRAWN);
    expect(chooseHardPages(pages, ink, 40).chosen).toEqual([
      { pageNo: 2, need: 'scan' },
      { pageNo: 3, need: 'table' },
      { pageNo: 1, need: 'table' },
    ]);
  });

  it('stops at the cap, listing the scans it could not read; tables keep their text', () => {
    const pages = [page(1, ''), page(2, ''), page(3, 'Assets 1 2 3', 9), page(4, '')];
    const ink = (n: number) => (n === 3 ? DRAWN : SCANNED);
    expect(chooseHardPages(pages, ink, 2)).toEqual({
      chosen: [
        { pageNo: 1, need: 'scan' },
        { pageNo: 2, need: 'scan' },
      ],
      skipped: [4],
    });
  });
});
