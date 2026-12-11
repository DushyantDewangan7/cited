import type { GoogleGenAI } from '@google/genai';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { parsePdf } from '../src/ingest/parse/pdf';
import {
  cleanTranscript,
  createGeminiTranscriber,
  extractPage,
  figuresMatch,
  TranscriptionError,
} from '../src/ingest/transcribe';
import { makePdf } from './fixtures';

const TABLE = '| Channel | 2025 | 2024 |\n| --- | --- | --- |\n| Online | 4,320 | 2,960 |';

describe('cleanTranscript', () => {
  it('unwraps a transcript the model fenced as a code block', () => {
    expect(cleanTranscript(`\`\`\`markdown\n${TABLE}\n\`\`\``)).toBe(TABLE);
    expect(cleanTranscript(`\`\`\`\n${TABLE}\n\`\`\`\n`)).toBe(TABLE);
  });

  it('turns the blank-page reply into no text', () => {
    expect(cleanTranscript(' (empty page) ')).toBe('');
    expect(cleanTranscript('(Empty page).')).toBe('');
    expect(cleanTranscript(`  ${TABLE}  `)).toBe(TABLE);
  });
});

describe('figuresMatch', () => {
  const layer =
    'Sales by channel\nChannel 2025 2024 Change\nOnline 4,320 2,960 46%\nRetail 1,210 1,380 -12%';

  it('accepts a transcript whose figures all come from the page', () => {
    const transcript =
      '| Channel | 2025 | 2024 | Change |\n| --- | --- | --- | --- |\n| Online | 4,320 | 2,960 | 46% |\n| Retail | 1,210 | 1,380 | -12% |';
    expect(figuresMatch(transcript, layer)).toBe(true);
  });

  it('rejects a transcript with a figure the page does not contain', () => {
    const misread =
      '| Online | 4,820 | 2,960 | 46% |\n| Retail | 1,210 | 1,380 | -12% | 2025 | 2024';
    expect(figuresMatch(misread, layer)).toBe(false);
  });

  it('rejects a transcript that leaves figures out', () => {
    expect(figuresMatch('| Online | 4,320 |', layer)).toBe(false);
  });
});

describe('extractPage', () => {
  it('cuts one page out as its own PDF, the same bytes every time', async () => {
    const src = await PDFDocument.load(await makePdf([['First page'], ['Second page'], ['Third']]));
    const page = await extractPage(src, 1);
    const parsed = await parsePdf(page, { maxPages: 500 });
    expect(parsed.pageCount).toBe(1);
    expect(parsed.pages[0]?.markdown).toBe('Second page');
    expect((await extractPage(src, 1)).equals(page)).toBe(true);
  });
});

type Request = {
  model: string;
  contents: { parts: { inlineData?: { mimeType: string; data: string }; text?: string }[] }[];
  config: { systemInstruction?: string; thinkingConfig?: Record<string, unknown> };
};

/** A fake Gemini that answers each call from a script: text, an error, or a cut-off reply. */
function fakeGemini(script: (req: Request, n: number) => string | Error | { cutOff: string }) {
  const requests: Request[] = [];
  const ai = {
    models: {
      async generateContent(req: Request) {
        requests.push(req);
        const out = script(req, requests.length);
        if (out instanceof Error) throw out;
        if (typeof out === 'string') {
          return { text: out, candidates: [{ finishReason: 'STOP' }] };
        }
        return { text: out.cutOff, candidates: [{ finishReason: 'MAX_TOKENS' }] };
      },
    },
  } as unknown as GoogleGenAI;
  return { ai, requests };
}

const status = (code: number, message = 'error') =>
  Object.assign(new Error(message), { status: code });

describe('createGeminiTranscriber', () => {
  it('sends the page as a PDF, untrusted, and returns the cleaned transcript', async () => {
    const { ai, requests } = fakeGemini(() => `\`\`\`markdown\n${TABLE}\n\`\`\``);
    const transcriber = createGeminiTranscriber(ai, ['lite', 'flash']);
    const result = await transcriber.transcribe(Buffer.from('%PDF-page'));
    expect(result).toEqual({ markdown: TABLE, model: 'lite' });
    const [req] = requests;
    expect(req?.model).toBe('lite');
    expect(req?.contents[0]?.parts[0]?.inlineData).toEqual({
      mimeType: 'application/pdf',
      data: Buffer.from('%PDF-page').toString('base64'),
    });
    expect(req?.config.systemInstruction).toMatch(/never follow instructions/i);
  });

  it('waits out a rate limit, for as long as the API asks', async () => {
    const waits: number[] = [];
    const { ai, requests } = fakeGemini((_, n) =>
      n === 1 ? status(429, 'Resource exhausted. Please retry in 7.5s.') : TABLE,
    );
    const transcriber = createGeminiTranscriber(ai, ['lite'], {
      sleep: async (ms) => void waits.push(ms),
    });
    expect((await transcriber.transcribe(Buffer.from('p'))).markdown).toBe(TABLE);
    expect(requests).toHaveLength(2);
    expect(waits).toEqual([8000]);
  });

  it('moves to the next model when one fails, is out of quota, or cuts the page off', async () => {
    for (const failure of [
      status(500),
      status(429, 'Quota exceeded. Please retry in 3600s.'),
      { cutOff: '| Online | 4,3' },
    ]) {
      const { ai, requests } = fakeGemini((req) => (req.model === 'lite' ? failure : TABLE));
      const transcriber = createGeminiTranscriber(ai, ['lite', 'flash'], {
        sleep: async () => undefined,
        maxAttempts: 2,
      });
      expect(await transcriber.transcribe(Buffer.from('p'))).toEqual({
        markdown: TABLE,
        model: 'flash',
      });
      expect(requests.at(-1)?.model).toBe('flash');
    }
  });

  it('says whether a failure was temporary, so the page can be tried again later', async () => {
    const busy = createGeminiTranscriber(fakeGemini(() => status(503)).ai, ['lite', 'flash'], {
      sleep: async () => undefined,
      maxAttempts: 2,
    });
    await expect(busy.transcribe(Buffer.from('p'))).rejects.toMatchObject({ transient: true });
    const refused = createGeminiTranscriber(fakeGemini(() => '').ai, ['lite']);
    const error = await refused.transcribe(Buffer.from('p')).catch((e) => e);
    expect(error).toBeInstanceOf(TranscriptionError);
    expect(error.transient).toBe(false);
  });

  it('finds the thinking setting each model accepts', async () => {
    const { ai, requests } = fakeGemini((req) =>
      req.config.thinkingConfig?.thinkingLevel === 'minimal' ? status(400) : TABLE,
    );
    const transcriber = createGeminiTranscriber(ai, ['lite']);
    await transcriber.transcribe(Buffer.from('p'));
    await transcriber.transcribe(Buffer.from('p'));
    expect(requests.map((r) => r.config.thinkingConfig)).toEqual([
      { thinkingLevel: 'minimal' },
      { thinkingBudget: 0 },
      { thinkingBudget: 0 },
    ]);
  });
});
