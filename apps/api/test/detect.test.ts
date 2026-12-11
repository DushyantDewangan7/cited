import { describe, expect, it } from 'vitest';
import { detectFileType } from '../src/documents/detect';

const pdf = Buffer.from('%PDF-1.7\n%âãÏÓ\n1 0 obj\n');
const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);

describe('detectFileType', () => {
  it('trusts the bytes over the name for PDFs', () => {
    expect(detectFileType(pdf, 'report.txt')).toBe('pdf');
    expect(detectFileType(pdf, 'report.PDF')).toBe('pdf');
  });

  it('accepts a zip container only when it is named .docx', () => {
    expect(detectFileType(zip, 'contract.docx')).toBe('docx');
    expect(detectFileType(zip, 'archive.zip')).toBeNull();
  });

  it('accepts UTF-8 text as markdown or plain text by extension', () => {
    const text = Buffer.from('# Leave policy\n\nStaff get 24 days of leave.\n', 'utf8');
    expect(detectFileType(text, 'policy.md')).toBe('markdown');
    expect(detectFileType(text, 'policy.markdown')).toBe('markdown');
    expect(detectFileType(text, 'notes.TXT')).toBe('text');
    expect(detectFileType(Buffer.from('Política de privacidad', 'utf8'), 'p.txt')).toBe('text');
  });

  it('rejects binary content dressed up as text', () => {
    expect(detectFileType(Buffer.from([0x68, 0x00, 0x69]), 'notes.txt')).toBeNull();
    expect(detectFileType(Buffer.from([0xff, 0xfe, 0xfd, 0x41]), 'notes.txt')).toBeNull();
  });

  it('rejects anything else', () => {
    expect(detectFileType(Buffer.from('MZ\x90\x00'), 'setup.exe')).toBeNull();
    expect(detectFileType(Buffer.from('plain words'), 'image.png')).toBeNull();
  });
});
