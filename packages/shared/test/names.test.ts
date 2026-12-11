import { describe, expect, it } from 'vitest';
import { nameKey, sameDocumentName } from '../src/names';

describe('nameKey', () => {
  it('ignores case, punctuation and the extension', () => {
    expect(nameKey('Home_Policy-2026.PDF')).toBe('home policy 2026');
  });
});

describe('sameDocumentName', () => {
  it('matches names that differ only by a version mark, a date or a copy number', () => {
    expect(sameDocumentName('Policy.pdf', 'policy.PDF')).toBe(true);
    expect(sameDocumentName('Home_Policy.pdf', 'home policy (2).pdf')).toBe(true);
    expect(sameDocumentName('Policy.pdf', 'Policy v2.pdf')).toBe(true);
    expect(sameDocumentName('Policy 2025.pdf', 'Policy-2026-01-15.pdf')).toBe(true);
    expect(sameDocumentName('Handbook.docx', 'Handbook final.docx')).toBe(true);
  });

  it('keeps different documents apart', () => {
    expect(sameDocumentName('Policy.pdf', 'Claims form.pdf')).toBe(false);
    expect(sameDocumentName('2025.pdf', '2026.pdf')).toBe(false);
  });
});
