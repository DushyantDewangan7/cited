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

/** A PDF whose pages carry no text layer at all, like a scan. */
export async function makeBlankPdf(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) doc.addPage([612, 792]);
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
