import type { ParsedDoc } from '../types';

export function parseText(buf: Buffer, _kind: 'text' | 'markdown'): ParsedDoc {
  let text = buf.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text = text.replace(/\r\n?/g, '\n').trim();
  return {
    pageCount: null,
    pages: [{ pageNo: null, markdown: text, method: text ? 'text' : 'empty' }],
  };
}
