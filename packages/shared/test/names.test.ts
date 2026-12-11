import { describe, expect, it } from 'vitest';
import { exactNameMatch, nameKey, sameDocumentName, sameFileName } from '../src/names';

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

  it('reads a number after # or No. as a number, never as a year', () => {
    expect(sameDocumentName('Invoice #2001.pdf', 'Invoice #2002.pdf')).toBe(false);
    expect(sameDocumentName('Invoice No. 2001.pdf', 'Invoice No. 2002.pdf')).toBe(false);
    expect(sameDocumentName('Order_No_2025.pdf', 'Order_No_2026.pdf')).toBe(false);
  });

  it('reads any other number from 1900 to 2099 as a year', () => {
    expect(sameDocumentName('Policy 2025.pdf', 'Policy 2026.pdf')).toBe(true);
    // A known cost: the name alone can't tell these from yearly editions, so the upload dialog
    // offers them as versions and the user picks "Keep both".
    expect(sameDocumentName('Invoice 2001.pdf', 'Invoice 2002.pdf')).toBe(true);
  });

  it('strips the copy counters that browsers, Windows and macOS add', () => {
    expect(sameDocumentName('Report (1).pdf', 'Report.pdf')).toBe(true);
    expect(sameDocumentName('Report(2).pdf', 'Report.pdf')).toBe(true);
    expect(sameDocumentName('Policy - Copy.pdf', 'Policy.pdf')).toBe(true);
    expect(sameDocumentName('Policy - Copy (2).pdf', 'Policy.pdf')).toBe(true);
    expect(sameDocumentName('Policy copy 2.pdf', 'Policy.pdf')).toBe(true);
  });

  it('strips the "Copy of" that Google Drive and older Windows put first', () => {
    expect(sameDocumentName('Copy of Employee Handbook.docx', 'Employee Handbook.docx')).toBe(true);
    expect(sameDocumentName('Copy (2) of Employee Handbook.docx', 'Employee Handbook.docx')).toBe(
      true,
    );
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

  it('strips edition marks written with a separator, a letter or an ordinal', () => {
    expect(sameDocumentName('Policy v.2.pdf', 'Policy.pdf')).toBe(true);
    expect(sameDocumentName('Policy V 2.pdf', 'Policy.pdf')).toBe(true);
    expect(sameDocumentName('Manual Ver.2.pdf', 'Manual.pdf')).toBe(true);
    expect(sameDocumentName('Policy Revision 2.pdf', 'Policy.pdf')).toBe(true);
    expect(sameDocumentName('Pump Spec Rev A.pdf', 'Pump Spec Rev B.pdf')).toBe(true);
    expect(
      sameDocumentName('Campbell Biology 11th Edition.pdf', 'Campbell Biology 12th Edition.pdf'),
    ).toBe(true);
    expect(sameDocumentName('Style Guide Second Edition.pdf', 'Style Guide.pdf')).toBe(true);
  });

  it('keeps words that only start like an edition mark, and editions without a number', () => {
    expect(sameDocumentName('Policy Review.pdf', 'Policy.pdf')).toBe(false);
    expect(sameDocumentName('Policy Revisions.pdf', 'Policy.pdf')).toBe(false);
    expect(sameDocumentName('Biology Student Edition.pdf', 'Biology Teacher Edition.pdf')).toBe(
      false,
    );
  });

  it('strips several marks in a row', () => {
    expect(sameDocumentName('Policy_v3_final (2).pdf', 'Policy.pdf')).toBe(true);
  });

  it('strips years and dates written with dashes, underscores or dots', () => {
    expect(sameDocumentName('Minutes 15.01.2026.docx', 'Minutes 12.02.2026.docx')).toBe(true);
    expect(sameDocumentName('Minutes 15-01-2026.docx', 'Minutes 2026_02_12.docx')).toBe(true);
    expect(sameDocumentName('Minutes 2026.02.12.docx', 'Minutes 1999.docx')).toBe(true);
  });

  it('strips dates with a two-digit year, or with no separators', () => {
    expect(sameDocumentName('Price List 15.01.26.pdf', 'Price List 01.03.26.pdf')).toBe(true);
    expect(sameDocumentName('Minutes 01-15-26.docx', 'Minutes 02-12-26.docx')).toBe(true);
    expect(sameDocumentName('Statement_20250301.pdf', 'Statement_20250401.pdf')).toBe(true);
    expect(sameDocumentName('Terms_20260115.pdf', 'Terms.pdf')).toBe(true);
    // A two-digit year needs a two-digit day and month, so section numbers stay.
    expect(sameDocumentName('Section 3.1.12.pdf', 'Section 3.1.13.pdf')).toBe(false);
  });

  it('strips a school or fiscal year written as a range', () => {
    expect(sameDocumentName('Student Handbook 2024-25.pdf', 'Student Handbook 2025-26.pdf')).toBe(
      true,
    );
    expect(sameDocumentName('Annual Report 2024-25.pdf', 'Annual Report 2025-26.pdf')).toBe(true);
    expect(sameDocumentName('Student Handbook 2024_25.pdf', 'Student Handbook 2025_26.pdf')).toBe(
      true,
    );
    expect(sameDocumentName('Student Handbook 2010-11.pdf', 'Student Handbook 2012-13.pdf')).toBe(
      true,
    );
    // An en dash, as in a title saved from Word.
    expect(sameDocumentName('Handbook 2024–25.pdf', 'Handbook 2025–26.pdf')).toBe(true);
    expect(sameDocumentName('Lease 2025-2026.pdf', 'Lease 2026-2027.pdf')).toBe(true);
  });

  it('strips a year or date at the start of the name', () => {
    expect(sameDocumentName('2025 Benefits Guide.pdf', '2026 Benefits Guide.pdf')).toBe(true);
    expect(sameDocumentName('2026-01-15 Board Minutes.docx', '2026-02-12 Board Minutes.docx')).toBe(
      true,
    );
    expect(sameDocumentName('2024-25 Handbook.pdf', 'Handbook.pdf')).toBe(true);
    expect(sameDocumentName('2024–25 Handbook.pdf', 'Handbook.pdf')).toBe(true);
    // Notice 5 of 2024 and notice 5 of 2025.
    expect(sameDocumentName('2024-05 Notice.pdf', '2025-05 Notice.pdf')).toBe(false);
  });

  it('keeps a number that sits next to a year but is not part of a date', () => {
    expect(sameDocumentName('Chapter 1 2025.pdf', 'Chapter 2 2025.pdf')).toBe(false);
    expect(sameDocumentName('Notice 2024-15.pdf', 'Notice 2024-16.pdf')).toBe(false);
  });

  it('keeps a year and month without a day, because it may number a document', () => {
    expect(sameDocumentName('Notice 2024-05.pdf', 'Notice 2024-06.pdf')).toBe(false);
    expect(sameDocumentName('Resolution 2025-03.pdf', 'Resolution 2025-04.pdf')).toBe(false);
    expect(sameDocumentName('Rev Proc 2024-01.pdf', 'Rev Proc 2024-02.pdf')).toBe(false);
    expect(sameDocumentName('Executive Order 2025-01.pdf', 'Executive Order 2025-02.pdf')).toBe(
      false,
    );
    expect(sameDocumentName('Invoice 2025-01.pdf', 'Invoice 2025-02.pdf')).toBe(false);
    // The same shape as a month: the name alone can't tell March 2025 from notice 3 of 2025.
    expect(sameDocumentName('Statement 2025-03.pdf', 'Statement 2025-04.pdf')).toBe(false);
    expect(sameDocumentName('Statement 202503.pdf', 'Statement 202504.pdf')).toBe(false);
  });
});

describe('sameFileName', () => {
  it('matches the same file name, whatever its case or surrounding spaces', () => {
    expect(sameFileName('Brightwater leave policy.md', 'Brightwater leave policy.md')).toBe(true);
    expect(sameFileName('home policy.PDF', ' Home policy.pdf ')).toBe(true);
  });

  it('tells apart names that are only alike', () => {
    expect(sameFileName('Home policy 2026.pdf', 'Home policy.pdf')).toBe(false);
    expect(sameFileName('Home-policy.pdf', 'Home policy.pdf')).toBe(false);
    expect(sameFileName('Home policy.docx', 'Home policy.pdf')).toBe(false);
  });
});

describe('exactNameMatch', () => {
  const doc = (title: string, filename: string) => ({ title, latestVersion: { filename } });

  it("says which of a document's names an upload has exactly", () => {
    expect(exactNameMatch('Policy.pdf', doc('Policy.pdf', 'Policy.pdf'))).toBe('title');
    expect(exactNameMatch('policy.PDF', doc('Policy.pdf', 'Policy v2.pdf'))).toBe('title');
    expect(
      exactNameMatch(
        'Employee Handbook 2026.pdf',
        doc('Handbook.pdf', 'Employee Handbook 2026.pdf'),
      ),
    ).toBe('version');
  });

  it('finds no exact match for a name that is only alike', () => {
    expect(
      exactNameMatch('Home policy 2026.pdf', doc('Home policy.pdf', 'Home policy.pdf')),
    ).toBeNull();
  });
});
