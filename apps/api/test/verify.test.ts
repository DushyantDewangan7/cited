import { describe, expect, it } from 'vitest';
import type { Passage } from '../src/chat/retrieve';
import { verifyAnswer } from '../src/chat/verify';

let id = 0;
function passage(content: string, extra: Partial<Passage> = {}): Passage {
  id++;
  return {
    chunkId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    documentId: 'd',
    versionId: 'v',
    versionNo: 1,
    title: 'Policy.pdf',
    pageStart: 12,
    pageEnd: 12,
    headingPath: null,
    kind: 'text',
    content,
    similarity: 0.8,
    rrf: 0.03,
    superseded: false,
    ...extra,
  };
}

const POLICY = passage(
  'Section 4. Flood cover applies to the main building. The flood deductible is 2,500 per claim.',
);

/** Two versions of one policy: the second upload doubled the flood deductible. */
const OLDER = passage('Section 4 Flood. The flood deductible is 2,500 per claim.', {
  versionNo: 1,
  superseded: true,
});
const CURRENT = passage('Section 4 Flood. The flood deductible is 5,000 per claim.', {
  versionNo: 2,
});

describe('verifyAnswer', () => {
  it('flags a one-sentence comparison of two versions: neither passage backs it alone', () => {
    const result = verifyAnswer(
      'According to the older version of the document, the flood deductible was 2,500 per claim, whereas the newer version states it is 5,000 per claim [1][2].',
      [OLDER, CURRENT],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
    expect(result.citations).toEqual([]);
  });

  it('still flags a comparison with a figure none of its passages contain', () => {
    const older = passage('The flood deductible is 2,500 per claim.');
    const newer = passage('The flood deductible is 5,000 per claim.');
    const result = verifyAnswer('The flood deductible went from 2,500 to 7,000 per claim [1][2].', [
      older,
      newer,
    ]);
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it("flags a comparison that swaps the two versions' figures", () => {
    const result = verifyAnswer(
      'In the older version the flood deductible was 5,000 per claim, whereas the newer version sets it at 2,500 [1][2].',
      [OLDER, CURRENT],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
    expect(result.citations).toEqual([]);
  });

  it('flags a sentence that joins figures from two different documents', () => {
    const lease = passage('The lease was signed in 2019 by both parties.', {
      documentId: 'lease',
      title: 'Lease.pdf',
    });
    const result = verifyAnswer('In 2019 the flood deductible was 2,500 per claim [1][2].', [
      lease,
      POLICY,
    ]);
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
    expect(result.citations).toEqual([]);
  });

  it('verifies one sentence per version, each citing its own passage', () => {
    const result = verifyAnswer(
      'In the older version, the flood deductible was 2,500 per claim [1]. In the current version, it is 5,000 per claim [2].',
      [OLDER, CURRENT],
    );
    expect(result.blocks.map((b) => [b.citations, b.flag])).toEqual([
      [[1], null],
      [[2], null],
    ]);
    expect(result.citations).toEqual([
      { n: 1, passageIndex: 0, citedText: 'The flood deductible is 2,500 per claim.' },
      { n: 2, passageIndex: 1, citedText: 'The flood deductible is 5,000 per claim.' },
    ]);
  });

  it('flags a fact credited to the older version that the current version holds', () => {
    const result = verifyAnswer(
      'In the older version, the flood deductible was 5,000 per claim [2].',
      [OLDER, CURRENT],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
    expect(result.citations).toEqual([]);
  });

  it('flags a fact credited to the current version that only a superseded one holds', () => {
    const result = verifyAnswer(
      'The current version sets the flood deductible at 2,500 per claim [1].',
      [OLDER, CURRENT],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it('flags a sentence that names both versions: one passage cannot back both', () => {
    const result = verifyAnswer(
      'Unlike the current version, the older version sets the flood deductible at 2,500 per claim [1].',
      [OLDER, CURRENT],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it('checks "version 2" against the version the cited passage comes from', () => {
    const result = verifyAnswer('In version 2 the flood deductible is 5,000 per claim [2].', [
      OLDER,
      CURRENT,
    ]);
    expect(result.blocks[0]).toMatchObject({ citations: [1], flag: null });
    expect(result.citations).toEqual([
      { n: 1, passageIndex: 1, citedText: 'The flood deductible is 5,000 per claim.' },
    ]);
  });

  it('flags "version 2" citing a passage from version 1, even if its text has a 2', () => {
    const firstVersion = passage('Section 2 Flood. The flood deductible is 5,000 per claim.', {
      versionNo: 1,
    });
    const result = verifyAnswer('In version 2 the flood deductible is 5,000 per claim [2].', [
      OLDER,
      firstVersion,
    ]);
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it('does not read "prior year" or "current year" as a version', () => {
    const current = passage('Revenue in the prior year was 41,870 thousand.');
    const superseded = passage('Revenue in the current year was 44,120 thousand.', {
      superseded: true,
    });
    const result = verifyAnswer(
      'Revenue in the prior year was 41,870 [1]. Revenue in the current year was 44,120 [2].',
      [current, superseded],
    );
    expect(result.blocks.map((b) => b.flag)).toEqual([null, null]);
    expect(result.citations.map((c) => c.passageIndex)).toEqual([0, 1]);
  });

  it('does not read a software version like "version 2.1" or "v2.0" as a document version', () => {
    const manual = passage(
      'The app requires version 2.1 of the driver. Install it with the v2.0 installer.',
    );
    const result = verifyAnswer(
      'The app requires version 2.1 of the driver [1]. Install it with the v2.0 installer [1].',
      [manual],
    );
    expect(result.blocks.map((b) => b.flag)).toEqual([null, null]);
    expect(result.citations.map((c) => c.citedText)).toEqual([
      'The app requires version 2.1 of the driver.',
      'Install it with the v2.0 installer.',
    ]);
  });

  it('keeps a citation the passage supports and quotes the supporting sentence verbatim', () => {
    const result = verifyAnswer('The flood deductible is 2,500 per claim [1].', [POLICY]);
    expect(result.citations).toEqual([
      { n: 1, passageIndex: 0, citedText: 'The flood deductible is 2,500 per claim.' },
    ]);
    expect(result.blocks).toEqual([
      { text: 'The flood deductible is 2,500 per claim.', citations: [1], flag: null },
    ]);
    expect(result.content).toBe('The flood deductible is 2,500 per claim.');
    expect(result.refused).toBe(false);
  });

  it('rejects a citation whose number is not in the passage', () => {
    const result = verifyAnswer('The flood deductible is 5,000 per claim [1].', [POLICY]);
    expect(result.citations).toEqual([]);
    expect(result.blocks[0]?.flag).toBe('unsupported');
  });

  it('accepts a number written without its thousands separator or with a currency sign', () => {
    const result = verifyAnswer('Flood claims carry a $2500 deductible [1].', [POLICY]);
    expect(result.blocks[0]?.flag).toBeNull();
    expect(result.citations).toHaveLength(1);
  });

  it('drops a marker that points at no passage', () => {
    const result = verifyAnswer('Theft is covered up to 10,000 [7].', [POLICY]);
    expect(result.citations).toEqual([]);
    expect(result.blocks[0]?.flag).toBe('unsupported');
  });

  it('flags a factual sentence that cites nothing', () => {
    const result = verifyAnswer('The premium doubles every year after a claim.', [POLICY]);
    expect(result.blocks[0]?.flag).toBe('uncited');
  });

  it('does not flag short connectors or list introductions', () => {
    const result = verifyAnswer('In short:\n- The flood deductible is 2,500 [1]', [POLICY]);
    expect(result.blocks.map((b) => b.flag)).toEqual([null, null]);
  });

  it('recognises a refusal and still verifies what follows it', () => {
    const result = verifyAnswer(
      "I couldn't find this in your documents. Flood cover applies to the main building [1].",
      [POLICY],
    );
    expect(result.refused).toBe(true);
    expect(result.blocks.map((b) => b.flag)).toEqual([null, null]);
    expect(result.citations).toHaveLength(1);
  });

  it('numbers a repeated quote once', () => {
    const result = verifyAnswer(
      'The flood deductible is 2,500 per claim [1]. Each claim carries the 2,500 flood deductible [1].',
      [POLICY],
    );
    expect(result.citations).toHaveLength(1);
    expect(result.blocks.map((b) => b.citations)).toEqual([[1], [1]]);
  });

  it('quotes the whole sentence when the PDF wrapped it across lines', () => {
    const report = passage(
      'Revenue grew 9 percent to 24.9 million, driven by the online channel, which now makes up\n17 percent of sales. Operating margin improved to 11.2 percent.',
    );
    const result = verifyAnswer(
      'Growth was driven by the online channel, which makes up 17 percent of sales [1].',
      [report],
    );
    expect(result.citations[0]?.citedText).toBe(
      'Revenue grew 9 percent to 24.9 million, driven by the online channel, which now makes up 17 percent of sales.',
    );
  });

  it('quotes the table row holding the figures, not the header with the years', () => {
    const table = passage(
      'Segment 2025 2024 Change\nRetail stores 12,400 11,800 5%\nOnline 4,320 2,960 46%\nTotal 24,870 23,660 5%',
    );
    const result = verifyAnswer(
      'In thousands, Online segment revenue was 4,320 in 2025 and 2,960 in 2024 [1].',
      [table],
    );
    expect(result.citations[0]?.citedText).toBe('Online 4,320 2,960 46%');
  });

  it('rejects a claim that negates what the passage says', () => {
    const covered = passage('Flood damage to the basement is covered in full.');
    const result = verifyAnswer('Flood damage to the basement is not covered [1].', [covered]);
    expect(result.citations).toEqual([]);
    expect(result.blocks[0]?.flag).toBe('unsupported');
  });

  it('rejects a claim the passage excludes', () => {
    const exclusion = passage(
      'Clause 7.2: asbestos removal is excluded from cover under the home policy.',
    );
    const result = verifyAnswer(
      'Asbestos removal is fully covered by the home policy for all renovation works [1].',
      [exclusion],
    );
    expect(result.citations).toEqual([]);
    expect(result.blocks[0]?.flag).toBe('unsupported');
  });

  it('keeps a negative claim that matches a negative passage', () => {
    const exclusion = passage('Clause 7.2: asbestos removal is excluded from cover.');
    const result = verifyAnswer('The policy does not cover asbestos removal [1].', [exclusion]);
    expect(result.citations).toHaveLength(1);
    expect(result.blocks[0]?.flag).toBeNull();
  });

  it('needs most of the claim to be in the passage, not any three words', () => {
    const p = passage('The flood deductible is 2,500 per claim for the main building.');
    const result = verifyAnswer(
      'Flood claims for the main building need photos, invoices and a signed affidavit within thirty days [1].',
      [p],
    );
    expect(result.blocks[0]?.flag).toBe('unsupported');
  });

  it('numbers citations in order of first use across passages', () => {
    const theft = passage('Theft of belongings is covered up to 10,000.');
    const result = verifyAnswer(
      'Theft is covered up to 10,000 [2]. Floods carry a 2,500 deductible [1].',
      [POLICY, theft],
    );
    expect(result.citations.map((c) => [c.n, c.passageIndex])).toEqual([
      [1, 1],
      [2, 0],
    ]);
  });
});
