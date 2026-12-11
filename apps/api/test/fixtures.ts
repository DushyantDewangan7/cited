import { crc32, deflateSync } from 'node:zlib';
import type { Express } from 'express';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import request from 'supertest';

/** A real PDF with one page per entry; each page draws its lines top to bottom. */
export async function makePdf(pages: string[][]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = doc.addPage([612, 792]);
    lines.forEach((line, i) => {
      page.drawText(line, { x: 56, y: 720 - i * 18, size: 11, font });
    });
  }
  return Buffer.from(await doc.save());
}

/** One page laid out by position, like a table: every cell drawn on its own at its column's x. */
export async function makeTablePdf(rows: string[][], columnGap = 130): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  rows.forEach((cells, r) => {
    cells.forEach((cell, c) => {
      page.drawText(cell, { x: 56 + c * columnGap, y: 720 - r * 18, size: 11, font });
    });
  });
  return Buffer.from(await doc.save());
}

/** A PDF whose pages carry no text layer at all and draw nothing. */
export async function makeBlankPdf(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

/** A flat grey greyscale PNG, built by hand so tests need no image files. */
function greyPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth; colour type 0 (grey), default compression, filter, no interlace
  const raw = Buffer.alloc((width + 1) * height, 0xdd);
  for (let y = 0; y < height; y++) raw[y * (width + 1)] = 0; // filter byte per row
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A scan: every page is one full-page image; `stamp` adds a short line of real text to each. */
export async function makeScanPdf(pageCount: number, stamp?: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const image = await doc.embedPng(greyPng(600, 800));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([612, 792]);
    page.drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
    if (stamp) page.drawText(`${stamp} ${i + 1}`, { x: 56, y: 40, size: 9, font });
  }
  return Buffer.from(await doc.save());
}

/** One PDF made of the pages of several, in order. */
export async function joinPdfs(...parts: Buffer[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (const part of parts) {
    const src = await PDFDocument.load(part);
    for (const page of await doc.copyPages(src, src.getPageIndices())) doc.addPage(page);
  }
  return Buffer.from(await doc.save());
}

export const PASSWORD = 'correct horse battery';

/** Signs up a fresh user and returns an agent carrying their session cookie. */
export async function signedIn(app: Express, email: string) {
  const agent = request.agent(app);
  const res = await agent.post('/auth/signup').send({ email, password: PASSWORD });
  if (res.status !== 201)
    throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { agent, userId: res.body.id as string };
}
