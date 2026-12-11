import { PDFArray, PDFDict, type PDFDocument, PDFName, PDFNumber, PDFStream } from 'pdf-lib';
import type { ParsedPage } from './types';

/** What a PDF page draws besides its text layer. */
export type PageInk = {
  /** Pixel count of the largest image on the page; a scan is one big image. */
  imagePx: number;
  /** Size of the page's drawing instructions; zero on a blank page. */
  contentBytes: number;
};

export type HardPage = { pageNo: number; need: 'scan' | 'table' };

const IMAGE = PDFName.of('Image');
const FORM = PDFName.of('Form');

function largestImage(doc: PDFDocument, resources: PDFDict | undefined, depth: number): number {
  const xobjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!xobjects) return 0;
  let largest = 0;
  for (const [, value] of xobjects.entries()) {
    const stream = doc.context.lookup(value);
    if (!(stream instanceof PDFStream)) continue;
    const subtype = stream.dict.get(PDFName.of('Subtype'));
    if (subtype === IMAGE) {
      const width = stream.dict.lookupMaybe(PDFName.of('Width'), PDFNumber)?.asNumber() ?? 0;
      const height = stream.dict.lookupMaybe(PDFName.of('Height'), PDFNumber)?.asNumber() ?? 0;
      largest = Math.max(largest, width * height);
    } else if (subtype === FORM && depth < 3) {
      // Some producers wrap the page image in a form; look one level in.
      const inner = stream.dict.lookupMaybe(PDFName.of('Resources'), PDFDict);
      largest = Math.max(largest, largestImage(doc, inner, depth + 1));
    }
  }
  return largest;
}

export function pageInk(doc: PDFDocument, index: number): PageInk {
  const node = doc.getPage(index).node;
  const contents = node.Contents();
  let contentBytes = 0;
  if (contents instanceof PDFStream) contentBytes = contents.getContentsSize();
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const part = contents.lookup(i);
      if (part instanceof PDFStream) contentBytes += part.getContentsSize();
    }
  }
  return { imagePx: largestImage(doc, node.Resources(), 0), contentBytes };
}

const letters = (text: string) => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;

/** A page whose content is an image: almost no text but something drawn, or a page-sized image. */
function isScan(page: ParsedPage, ink: PageInk): boolean {
  const n = letters(page.markdown);
  if (n < 40 && (ink.imagePx > 0 || ink.contentBytes >= 2048)) return true;
  return n < 200 && ink.imagePx >= 250_000;
}

/**
 * Picks the PDF pages worth transcribing, in the order to transcribe them: scans first (they
 * have no other text), then table pages, densest first. Past the cap, scans are reported as
 * skipped; table pages simply keep their extracted text.
 */
export function chooseHardPages(
  pages: ParsedPage[],
  ink: (pageNo: number) => PageInk,
  cap: number,
): { chosen: HardPage[]; skipped: number[] } {
  const scans: HardPage[] = [];
  const tables: { pageNo: number; score: number }[] = [];
  for (const page of pages) {
    if (page.pageNo === null) continue;
    if (isScan(page, ink(page.pageNo))) scans.push({ pageNo: page.pageNo, need: 'scan' });
    else if (page.layout === 'table') {
      tables.push({ pageNo: page.pageNo, score: page.tableScore ?? 0 });
    }
  }
  tables.sort((a, b) => b.score - a.score || a.pageNo - b.pageNo);
  const order: HardPage[] = [
    ...scans,
    ...tables.map((t) => ({ pageNo: t.pageNo, need: 'table' as const })),
  ];
  const chosen = order.slice(0, Math.max(0, cap));
  const skipped = order
    .slice(chosen.length)
    .filter((p) => p.need === 'scan')
    .map((p) => p.pageNo)
    .sort((a, b) => a - b);
  return { chosen, skipped };
}
