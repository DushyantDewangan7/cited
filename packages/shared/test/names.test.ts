import { describe, expect, it } from 'vitest';
import { nameKey, sameDocumentName } from '../src/names';

describe('nameKey', () => {
  it('ignores case, punctuation and the extension', () => {
    expect(nameKey('Home_Policy-2026.PDF')).toBe('home policy 2026');
  });

  it('keeps edition marks, because the API stores this key', () => {
    expect(nameKey('Policy_v3_final (2).pdf')).toBe('policy v3 final 2');
    expect(nameKey('Minutes 15.01.2026.docx')).toBe('minutes 15 01 2026');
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

  it('reads a bare trailing number as part of the name, not as an edition', () => {
    expect(sameDocumentName('Chapter 1.pdf', 'Chapter 2.pdf')).toBe(false);
    expect(sameDocumentName('Invoice 104.pdf', 'Invoice 105.pdf')).toBe(false);
    expect(sameDocumentName('Unit 3.docx', 'Unit 4.docx')).toBe(false);
    expect(sameDocumentName('Model 2100.pdf', 'Model 2200.pdf')).toBe(false);
  });

  it('strips the copy counters that browsers, Windows and macOS add', () => {
    expect(sameDocumentName('Report (1).pdf', 'Report.pdf')).toBe(true);
    expect(sameDocumentName('Report(2).pdf', 'Report.pdf')).toBe(true);
    expect(sameDocumentName('Policy - Copy.pdf', 'Policy.pdf')).toBe(true);
    expect(sameDocumentName('Policy - Copy (2).pdf', 'Policy.pdf')).toBe(true);
    expect(sameDocumentName('Policy copy 2.pdf', 'Policy.pdf')).toBe(true);
  });

  it('tells a copy counter from a number that is part of the name', () => {
    expect(sameDocumentName('Chapter 1 (1).pdf', 'Chapter 2.pdf')).toBe(false);
    expect(sameDocumentName('Chapter 1 (1).pdf', 'Chapter 1.pdf')).toBe(true);
  });

  it('strips numbered edition marks with their number', () => {
    expect(sameDocumentName('Policy v10.pdf', 'Policy v2.1.pdf')).toBe(true);
    expect(sameDocumentName('Policy version 3.pdf', 'Policy.pdf')).toBe(true);
    expect(sameDocumentName('Policy rev2.pdf', 'Policy Rev. 3.pdf')).toBe(true);
    expect(sameDocumentName('Thesis draft 2.docx', 'Thesis.docx')).toBe(true);
  });

  it('strips several marks in a row', () => {
    expect(sameDocumentName('Policy_v3_final (2).pdf', 'Policy.pdf')).toBe(true);
  });

  it('strips years and dates written with dashes, underscores or dots', () => {
    expect(sameDocumentName('Statement 2025-03.pdf', 'Statement 2025-04.pdf')).toBe(true);
    expect(sameDocumentName('Minutes 15.01.2026.docx', 'Minutes 12.02.2026.docx')).toBe(true);
    expect(sameDocumentName('Minutes 15-01-2026.docx', 'Minutes 2026_02_12.docx')).toBe(true);
    expect(sameDocumentName('Minutes 2026.02.12.docx', 'Minutes 1999.docx')).toBe(true);
  });

  it('keeps a number that sits next to a year but is not part of a date', () => {
    expect(sameDocumentName('Chapter 1 2025.pdf', 'Chapter 2 2025.pdf')).toBe(false);
    expect(sameDocumentName('Notice 2024-15.pdf', 'Notice 2024-16.pdf')).toBe(false);
  });
});
