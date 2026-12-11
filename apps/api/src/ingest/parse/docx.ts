import mammoth from 'mammoth';
import TurndownService from 'turndown';
import { IngestError, type ParsedDoc } from '../types';

/** The slice of the DOM turndown hands us that table conversion needs. */
type DomNode = {
  querySelectorAll(selector: string): ArrayLike<DomNode>;
  textContent: string | null;
};

function cell(text: string): string {
  return text.replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|');
}

/** Every table becomes a pipe table, first row as header, whether or not Word marked one. */
function tableMarkdown(node: DomNode): string {
  const rows = Array.from(node.querySelectorAll('tr')).map((tr) =>
    Array.from(tr.querySelectorAll('th,td')).map((c) => cell(c.textContent ?? '')),
  );
  const width = Math.max(0, ...rows.map((r) => r.length));
  if (width === 0) return '';
  const line = (r: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
  const [header = [], ...body] = rows;
  return [line(header), `| ${Array(width).fill('---').join(' | ')} |`, ...body.map(line)].join(
    '\n',
  );
}

export async function parseDocx(buf: Buffer): Promise<ParsedDoc> {
  let html: string;
  try {
    const result = await mammoth.convertToHtml(
      { buffer: buf },
      // Images carry no searchable text; skip their base64 payloads entirely.
      { convertImage: mammoth.images.imgElement(async () => ({ src: '' })) },
    );
    html = result.value;
  } catch (err) {
    throw new IngestError('unreadable_file', false, err);
  }
  const turndown = new TurndownService({
    headingStyle: 'atx',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
  });
  turndown.remove(['img', 'script', 'style']);
  turndown.addRule('table', {
    filter: 'table',
    replacement: (_content, node) => `\n\n${tableMarkdown(node as unknown as DomNode)}\n\n`,
  });
  const markdown = turndown.turndown(html).trim();
  return {
    pageCount: null,
    pages: [{ pageNo: null, markdown, method: markdown ? 'text' : 'empty' }],
  };
}
