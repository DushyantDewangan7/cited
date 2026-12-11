import { REFUSAL_SENTENCE } from '@cited/shared';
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
  it('verifies a one-sentence comparison whose clauses each cite the version they name', () => {
    const result = verifyAnswer(
      'According to the older version of the document, the flood deductible was 2,500 per claim, whereas the newer version states it is 5,000 per claim [1][2].',
      [OLDER, CURRENT],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [1, 2], flag: null });
    expect(result.citations).toEqual([
      { n: 1, passageIndex: 0, citedText: 'The flood deductible is 2,500 per claim.' },
      { n: 2, passageIndex: 1, citedText: 'The flood deductible is 5,000 per claim.' },
    ]);
  });

  it('flags a change no passage states and no version is named for: it could be reversed', () => {
    const result = verifyAnswer(
      'The flood deductible doubled from 2,500 to 5,000 per claim [1][2].',
      [OLDER, CURRENT],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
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

  it('keeps only the refusal sentence: the closest passages show what the documents hold', () => {
    const result = verifyAnswer(
      "I couldn't find this in your documents. The passages only give the flood deductible, 2,500 per claim [1].",
      [POLICY],
    );
    expect(result).toEqual({
      content: REFUSAL_SENTENCE,
      blocks: [{ text: REFUSAL_SENTENCE, citations: [], flag: null }],
      citations: [],
      refused: true,
    });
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
      'Revenue by segment (thousands)\nSegment 2025 2024 Change\nRetail stores 12,400 11,800 5%\nOnline 4,320 2,960 46%\nTotal 24,870 23,660 5%',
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

/** A current passage that describes its own history: the previous figure and the new one. */
const CHANGES = passage(
  'Summary of changes. The previous version set the flood deductible at 2,500 per claim. This version raises it to 5,000 per claim.',
  { versionNo: 2 },
);

describe('verifyAnswer: the version a sentence credits', () => {
  it.each([
    'In the old version, the flood deductible was 5,000 per claim [2].',
    'Previously, the flood deductible was 5,000 per claim [2].',
    'The flood deductible is currently 2,500 per claim [1].',
    'In the first version, the flood deductible was 5,000 per claim [2].',
    'In the most recent version, the flood deductible is 2,500 per claim [1].',
    'In version one, the flood deductible was 5,000 per claim [2].',
    'The older policy version set the flood deductible at 5,000 per claim [2].',
    'Under the updated policy, the flood deductible is 2,500 per claim [1].',
    'The flood deductible is now 2,500 per claim, as it was before [1].',
  ])('flags a figure credited to the wrong version: "%s"', (answer) => {
    const result = verifyAnswer(answer, [OLDER, CURRENT]);
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it('flags a superseded figure presented as the current one', () => {
    const result = verifyAnswer(
      'The flood deductible was 5,000 per claim [2]. It is now 2,500 per claim [1].',
      [OLDER, CURRENT],
    );
    // The first sentence is what the current passage says; only its tense hints at a history.
    expect(result.blocks[1]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it('flags a current-version claim backed only by a sentence about the previous version', () => {
    const result = verifyAnswer(
      'The current version sets the flood deductible at 2,500 per claim [1].',
      [CHANGES],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it.each([
    'Both the older version and the current version cover flood damage to the main building [1][2].',
    'Neither the older version nor the current version covers earthquake damage [1][2].',
  ])('verifies a fact both versions state, citing each: "%s"', (answer) => {
    const text = answer.includes('earthquake')
      ? 'Earthquake damage is not covered by this policy.'
      : 'Flood damage to the main building is covered. The flood deductible is 2,500 per claim.';
    const result = verifyAnswer(answer, [
      passage(text, { versionNo: 1, superseded: true }),
      passage(text.replace('2,500', '5,000'), { versionNo: 2 }),
    ]);
    expect(result.blocks[0]).toMatchObject({ citations: [1, 2], flag: null });
    expect(result.citations.map((c) => c.passageIndex)).toEqual([0, 1]);
  });

  it('flags "current version" copied from a superseded passage: it was current then', () => {
    const result = verifyAnswer('The current version was approved by the board in 2019 [1].', [
      passage('The current version was approved by the board in 2019.', { superseded: true }),
    ]);
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it('cites only the current passage for "current version", though an old one says the same', () => {
    const text = 'The current version was approved by the board in 2019.';
    const result = verifyAnswer('The current version was approved by the board in 2019 [1][2].', [
      passage(text, { superseded: true }),
      passage(text, { versionNo: 2 }),
    ]);
    expect(result.blocks[0]).toMatchObject({ citations: [1], flag: null });
    expect(result.citations.map((c) => c.passageIndex)).toEqual([1]);
  });

  it('backs "both versions" only with a passage from each', () => {
    const older = passage('Flood damage is covered.', { versionNo: 1, superseded: true });
    const current = passage('Flood damage is covered.', { versionNo: 2 });
    const both = verifyAnswer('Both versions cover flood damage [1][2].', [older, current]);
    expect(both.blocks[0]).toMatchObject({ citations: [1, 2], flag: null });
    const one = verifyAnswer('Both versions cover flood damage [2].', [older, current]);
    expect(one.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });
});

describe("verifyAnswer: version words that are the document's own", () => {
  it.each([
    {
      answer: 'Version 3 adds single sign-on for all workspaces [1].',
      text: 'Release notes. Version 3 adds single sign-on for all workspaces. Version 2 added audit logs.',
      quote: 'Version 3 adds single sign-on for all workspaces.',
    },
    { answer: 'From March, the app no longer supports the previous version of the API [1].' },
    { answer: 'The signed original version of the contract must be kept for 6 years [1].' },
    {
      answer: 'The previous version set the flood deductible at 2,500 per claim [1].',
      text: CHANGES.content,
      versionNo: 2,
      quote: 'The previous version set the flood deductible at 2,500 per claim.',
    },
    {
      answer: 'New integrations should use the v2 endpoint [1].',
      text: 'New integrations should use the v2 endpoint. The v1 endpoint is deprecated.',
      quote: 'New integrations should use the v2 endpoint.',
    },
    {
      answer: 'Under Employee Handbook v4, staff receive 25 days of annual leave [1].',
      text: 'Employee Handbook v4\nAnnual leave\nStaff receive 25 days of annual leave.',
      quote: 'Staff receive 25 days of annual leave.',
    },
    {
      answer:
        'This version of the handbook replaces the previous version dated 1 January 2023 [1].',
    },
    {
      answer: 'The original version of the lease was signed in 2019 [1].',
      text: 'The original version of the lease was signed in 2019 and amended in 2022.',
    },
    { answer: 'Earlier versions of the app are no longer supported after 30 June 2025 [1].' },
    { answer: 'Prior versions of these terms are available on request from the legal team [1].' },
    {
      answer: 'The original version of the 2024 budget forecast revenue of 1.0 million [1].',
      text: 'The original version of the 2024 budget forecast revenue of 1.0 million. The revised version, approved in June, forecasts 1.2 million.',
      quote: 'The original version of the 2024 budget forecast revenue of 1.0 million.',
    },
    { answer: 'The v2 API requires an OAuth token on every request [1].' },
    {
      answer: 'Orders are created with a POST request to /api/v2/orders [1].',
      text: 'Create an order by sending a POST request to /api/v2/orders with the order details.',
    },
    { answer: 'The app requires Android version 14 or later and at least 4 GB of RAM [1].' },
    { answer: 'The software is released under the GNU General Public License version 3 [1].' },
    {
      answer: 'Internet Protocol version 6 uses 128-bit addresses [1].',
      text: 'Internet Protocol version 4 (IPv4) uses 32-bit addresses, and Internet Protocol version 6 (IPv6) uses 128-bit addresses.',
    },
    { answer: 'Version 3 is 40 percent faster than version 2 [1].' },
    { answer: 'Support for version 1 of the API ends on 30 June 2025 [1].', versionNo: 2 },
    {
      answer: 'The Employee Handbook is version 4, approved by the board on 12 March 2024 [1].',
      text: 'Employee Handbook, version 4. Approved by the board on 12 March 2024.',
      quote: 'Approved by the board on 12 March 2024.',
    },
    { answer: 'The new version starts 40 percent faster than the previous version [1].' },
    {
      answer:
        'The revised version of the policy, issued in 2024, replaces the original version issued in 2019 [1].',
    },
  ])('verifies "$answer"', ({ answer, text, versionNo, quote }) => {
    const own = answer.replace(' [1].', '.');
    const result = verifyAnswer(answer, [passage(text ?? own, { versionNo: versionNo ?? 1 })]);
    expect(result.blocks[0]?.flag).toBeNull();
    expect(result.citations).toEqual([{ n: 1, passageIndex: 0, citedText: quote ?? text ?? own }]);
  });
});

const TABLE = passage(
  'Segment 2025 2024 Change\nRetail stores 12,400 11,800 5%\nOnline 4,320 2,960 46%\nTotal 24,870 23,660 5%',
);
const RENT = passage('Rent is due within 14 days of the invoice.', {
  documentId: 'lease',
  title: 'Lease.pdf',
});
const CLAIMS = passage(
  'Claims must be reported within 30 days. The flood deductible is 2,500 per claim.',
);

describe('verifyAnswer: one passage sentence must back the claim', () => {
  it.each([
    [
      'Flood damage is not covered [1].',
      'Flood damage is covered in full. Earthquake damage is not covered.',
    ],
    [
      'Flood damage is covered in full [1].',
      'Flood damage is not covered. Fire damage is covered in full.',
    ],
    ['The 500 deposit is refundable [1].', 'The 500 deposit is non-refundable.'],
    ['Pets are allowed in all units [1].', 'Pets are prohibited in all units.'],
    [
      'Staff with under 6 months of service are eligible for the bonus [1].',
      'Staff with under 6 months of service are ineligible for the bonus.',
    ],
    ['Online revenue was 2,960 in 2025 [1].', TABLE.content],
    ['Retail stores revenue was 4,320 in 2025 [1].', TABLE.content],
    [
      'The late payment fee is 25 [1].',
      'Fee schedule\nLate payment 50\nReturned cheque 25\nKey replacement 75',
    ],
    [
      'The flood deductible is 10,000 per claim [1].',
      'The flood deductible is 2,500 per claim. The theft limit is 10,000 per claim.',
    ],
    [
      'The flood deductible is 10,000 per claim [1].',
      'The flood deductible is 2,500 per claim. The theft deductible is 10,000 per claim.',
    ],
    [
      'Flood damage is covered in full [1].',
      'Fire damage is covered in full. Flood damage is not covered.',
    ],
    [
      'The lease starts in March 2019 [1].',
      'The lease starts on 1 May 2019. Rent is reviewed every March.',
    ],
    [
      'The flood deductible is 2,500 per claim, and the policy also covers earthquake damage [1].',
      POLICY.content,
    ],
    [
      'Claims over 10,000 are paid within 5 days [1].',
      'Claims under 10,000 are paid within 5 days.',
    ],
    [
      'Cover starts 30 days before the policy start date [1].',
      'Cover starts 30 days after the policy start date.',
    ],
    [
      'The flood deductible fell from 5,000 to 2,500 per claim [1].',
      'The flood deductible rises from 2,500 to 5,000 per claim.',
    ],
  ])('flags "%s"', (answer, text) => {
    const result = verifyAnswer(answer, [passage(text)]);
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it('flags a negation the top-matching sentence contradicts, in a named version', () => {
    const result = verifyAnswer('The current version does not cover basement flooding [1].', [
      passage('Section 4 Flood. Basement flooding is covered up to 10,000. Mould is not covered.', {
        versionNo: 2,
      }),
    ]);
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it('quotes the tied sentence that agrees, not the qualified one that disagrees', () => {
    const result = verifyAnswer('Flood damage is covered [1].', [
      passage('Flood damage is not covered if the property is vacant. Flood damage is covered.'),
    ]);
    expect(result.blocks[0]).toMatchObject({ citations: [1], flag: null });
    expect(result.citations[0]?.citedText).toBe('Flood damage is covered.');
  });

  it('flags a claim word that leads to a sentence saying the opposite', () => {
    const result = verifyAnswer('Cover applies to the main building and garage [1].', [
      passage('Cover applies to the main building. The garage is not covered.'),
    ]);
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it('keeps a negative claim whose source negates with a prefix', () => {
    const result = verifyAnswer('The deposit is not refundable [1].', [
      passage('The 500 deposit is non-refundable.'),
    ]);
    expect(result.blocks[0]).toMatchObject({ citations: [1], flag: null });
  });

  it.each([
    'Rent is due within 30 days, and the flood deductible is 2,500 per claim [1][2].',
    'Rent is due within 30 days [2].',
  ])('flags a figure from another document\'s sentence: "%s"', (answer) => {
    const result = verifyAnswer(answer, [RENT, CLAIMS]);
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });
});

describe('verifyAnswer: markers inside a sentence', () => {
  it('checks each clause against the marker that follows it', () => {
    const result = verifyAnswer(
      'The older version set the flood deductible at 2,500 per claim [1], while the current version sets it at 5,000 per claim [2].',
      [OLDER, CURRENT],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [1, 2], flag: null });
    expect(result.citations.map((c) => c.passageIndex)).toEqual([0, 1]);
  });

  it('backs clauses from two documents, each with its own marker', () => {
    const lease = passage('The lease was signed in 2019 by both parties.', {
      documentId: 'lease',
      title: 'Lease.pdf',
    });
    const result = verifyAnswer(
      'The lease was signed in 2019 [1], and the flood deductible is 2,500 per claim [2].',
      [lease, POLICY],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [1, 2], flag: null });
    expect(result.citations.map((c) => c.citedText)).toEqual([
      'The lease was signed in 2019 by both parties.',
      'The flood deductible is 2,500 per claim.',
    ]);
  });

  it('uses the markers to split a sentence that has no comma to split at', () => {
    const lease = passage('The lease was signed in 2019 by both parties.', {
      documentId: 'lease',
      title: 'Lease.pdf',
    });
    const result = verifyAnswer(
      'The lease was signed in 2019 [1] and the flood deductible is 2,500 per claim [2].',
      [lease, POLICY],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [1, 2], flag: null });
  });

  it('keeps a marker written after the full stop with its sentence', () => {
    const fire = passage('Fire damage is covered in full.');
    const theft = passage('Theft is covered up to 10,000.');
    const result = verifyAnswer('Theft is covered up to 10,000.[2] Fire damage is covered [1].', [
      fire,
      theft,
    ]);
    expect(result.blocks.map((b) => [b.citations, b.flag])).toEqual([
      [[1], null],
      [[2], null],
    ]);
    expect(result.citations.map((c) => c.passageIndex)).toEqual([1, 0]);
  });

  it('still flags a clause whose marker points at the wrong version', () => {
    const result = verifyAnswer(
      'The older version set the flood deductible at 5,000 per claim [2], while the current version sets it at 2,500 per claim [1].',
      [OLDER, CURRENT],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });
});

// Tables as the two eval documents print them: notes read from the PDF's text layer, where a year
// header sits over a unit line and a blank line, and statements transcribed into pipe tables.
const NOTES = passage(
  [
    'Note 29. Non-current liabilities - employee benefits',
    '',
    '2024 2023',
    'CU CU',
    '',
    'Employee benefits 1,115,466 1,086,109',
    '',
    'Note 31. Equity - issued capital',
    '',
    '2024 2023 2024 2023',
    'Shares Shares CU CU',
    '',
    'Ordinary shares - fully paid 14,790,386 14,679,962 18,295,416 18,267,810',
    '',
    'Movements in ordinary share capital',
    '',
    'Details Date Shares Issue price CU',
    '',
    'Balance 1 January 2024 14,679,962 18,267,810',
    'Issue of shares [date] 100,000 CU0.25 25,000',
    '',
    'Balance 31 December 2024 14,790,386 18,295,416',
  ].join('\n'),
);

const PROFIT_OR_LOSS = passage(
  [
    'Statement of profit or loss and other comprehensive income',
    'For the year ended 31 December 2024',
    '',
    '| | Note | 2024 | 2023 |',
    '| --- | --- | --- | --- |',
    '| Revenue | 3 | 46,651,046 | 43,513,890 |',
    '| Other income | 4 | 1,174,710 | 1,014,436 |',
  ].join('\n'),
);

describe('verifyAnswer: a table row read with its header and title', () => {
  it('reads the year header across the unit line and the blank line before the rows', () => {
    const right = verifyAnswer('Non-current employee benefits were 1,115,466 CU in 2024 [1].', [
      NOTES,
    ]);
    expect(right.blocks[0]).toMatchObject({ citations: [1], flag: null });
    expect(right.citations[0]?.citedText).toBe('Employee benefits 1,115,466 1,086,109');
    const swapped = verifyAnswer('Non-current employee benefits were 1,086,109 CU in 2024 [1].', [
      NOTES,
    ]);
    expect(swapped.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it.each([
    'The company had issued 14,790,386 ordinary shares by 31 December 2024 [1].',
    'By the end of 2024, the company had issued 14,790,386 ordinary shares [1].',
  ])('backs "%s" with a row of the share tables', (answer) => {
    expect(verifyAnswer(answer, [NOTES]).blocks[0]).toMatchObject({ citations: [1], flag: null });
  });

  it('does not carry a header past a title into the next table', () => {
    const result = verifyAnswer('The company issued 100,000 shares in 2023 [1].', [NOTES]);
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it('reads a row with the lead-in sentence that introduces its table', () => {
    const pay = passage(
      [
        '## Note 35. Key management personnel disclosures',
        '',
        '### Compensation',
        '',
        'The aggregate compensation made to directors and other members of key management personnel of the company is set out below:',
        '',
        '| | 2024<br>CU | 2023<br>CU |',
        '| --- | --- | --- |',
        '| Aggregate compensation | 1,757,032 | 1,642,995 |',
      ].join('\n'),
    );
    const claim = (figure: string) =>
      `The aggregate compensation made to directors and other members of key management personnel was ${figure} CU in 2024 [1].`;
    const right = verifyAnswer(claim('1,757,032'), [pay]);
    expect(right.blocks[0]).toMatchObject({ citations: [1], flag: null });
    expect(right.citations[0]?.citedText).toBe(
      '| Aggregate compensation | 1,757,032 | 1,642,995 |',
    );
    expect(verifyAnswer(claim('1,642,995'), [pay]).blocks[0]?.flag).toBe('unsupported');
  });

  it('reads the note title as part of its table', () => {
    const inventories = passage(
      [
        'Note 10. Current assets - inventories',
        '',
        '| | 2024<br>CU | 2023<br>CU |',
        '| --- | --- | --- |',
        '| Raw materials | 2,370,010 | 2,054,218 |',
        '| Finished goods | 1,647,208 | 1,935,371 |',
      ].join('\n'),
    );
    const result = verifyAnswer(
      'The finished goods inventory was worth 1,935,371 at the end of 2023 [1].',
      [inventories],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [1], flag: null });
  });

  it('ignores words that frame a figure, like "the company\'s total"', () => {
    const result = verifyAnswer("The company's total revenue in 2024 was 46,651,046 [1].", [
      PROFIT_OR_LOSS,
    ]);
    expect(result.blocks[0]).toMatchObject({ citations: [1], flag: null });
  });

  it.each([
    "The company's profit in 2024 was 46,651,046 [1].",
    'Other income in 2024 was 46,651,046 [1].',
  ])('flags "%s": the figure is on a row about something else', (answer) => {
    const result = verifyAnswer(answer, [PROFIT_OR_LOSS]);
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it('flags total assets read off the total current assets row', () => {
    const position = passage(
      '| | 2024 | 2023 |\n| --- | --- | --- |\n| Total current assets | 12,000 | 11,000 |',
    );
    const result = verifyAnswer('Total assets were 12,000 in 2024 [1].', [position]);
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });

  it('pairs a dividend with its column, not with the day of a date', () => {
    const dividends = passage(
      [
        'Note 34. Equity - dividends',
        '',
        'Dividends paid during the financial year were as follows:',
        '',
        '| | 2024<br>CU | 2023<br>CU |',
        '| --- | --- | --- |',
        '| Final dividend for the year ended 31 December 2023 (2023: 31 December 2022) | 2,939,012 | 1,761,678 |',
        '',
        'On [date] the directors declared a final dividend for the year ended 31 December 2024 to be paid on [date], a total estimated distribution of CU2,497,000 based on the number of ordinary shares on issue as at [date].',
      ].join('\n'),
    );
    const result = verifyAnswer(
      'The company paid 2,939,012 in dividends during the financial year ended 31 December 2024 [1].',
      [dividends],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [1], flag: null });
  });

  it('reads a one-row table as being about what its lead-in says', () => {
    const dividends = passage(
      [
        '## Note 34. Equity - dividends',
        '',
        'Dividends paid during the financial year were as follows:',
        '',
        '| | 2024<br>CU | 2023<br>CU |',
        '| --- | --- | --- |',
        '| Final dividend for the year ended 31 December 2023 (2023: 31 December 2022) | 2,939,012 | 1,761,678 |',
      ].join('\n'),
    );
    const result = verifyAnswer('The company paid 2,939,012 in dividends during 2024 [1].', [
      dividends,
    ]);
    expect(result.blocks[0]).toMatchObject({ citations: [1], flag: null });
  });

  it('flags an opening balance given as the closing one', () => {
    const cash = passage(
      [
        '| | Note | 2024 | 2023 |',
        '| --- | --- | --- | --- |',
        '| Cash and cash equivalents at the beginning of the financial year | | 503,918 | 513,260 |',
        '| Cash and cash equivalents at the end of the financial year | 8 | 2,892,679 | 503,918 |',
      ].join('\n'),
    );
    const wrong = verifyAnswer(
      'Cash and cash equivalents at the end of the financial year 2024 were 503,918 [1].',
      [cash],
    );
    expect(wrong.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
    const right = verifyAnswer(
      'Cash and cash equivalents at the end of the financial year 2024 were 2,892,679 [1].',
      [cash],
    );
    expect(right.blocks[0]).toMatchObject({ citations: [1], flag: null });
  });

  it('backs a list of figures row by row', () => {
    const cash = passage(
      [
        'Note 8. Current assets - cash and cash equivalents',
        '',
        '| | 2024<br>CU | 2023<br>CU |',
        '| --- | --- | --- |',
        '| Cash on hand | 12,643 | 10,983 |',
        '| Cash at bank | 1,689,499 | 579,671 |',
        '| Cash on deposit | 1,190,537 | 40,810 |',
      ].join('\n'),
    );
    const result = verifyAnswer(
      'This total consisted of cash on hand of 12,643, cash at bank of 1,689,499, and cash on deposit of 1,190,537 [1].',
      [cash],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [1, 2, 3], flag: null });
  });

  it('does not split a sentence at commas to back its parts from different sentences', () => {
    const result = verifyAnswer(
      'The flood deductible, for policies issued in 2024, is 5,000 per claim [1].',
      [
        passage(
          'The flood deductible is 5,000 per claim. Policies issued in 2024 carry new terms.',
        ),
      ],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [], flag: 'unsupported' });
  });
});

describe('verifyAnswer: sentences that only seem to disagree', () => {
  it('does not read a section heading as a contradiction', () => {
    const deductible = passage(
      [
        'SECTION I — PROPERTY CONDITIONS',
        '',
        '1. Deductible. In case of loss under Section I — Property Coverages of this policy, we cover only that part of the loss over the applicable deductible stated in your Policy Declarations. The deductible does not apply to Coverage D — Additional Living Expense And Loss Of Rent or Fire Department Service Charge.',
      ].join('\n'),
    );
    const result = verifyAnswer(
      'According to the Deductible condition in Section I, the deductible does not apply to Coverage D — Additional Living Expense And Loss Of Rent or Fire Department Service Charge [1].',
      [deductible],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [1], flag: null });
  });

  it('does not read a sentence about the policy in general as a contradiction', () => {
    const cancellation = passage(
      'Cancellation. You may cancel this policy at any time by returning it to us or by notifying us in writing of the date cancellation is to take effect. We may cancel this policy only for the reasons stated below by notifying you in writing of the date cancellation takes effect. This cancellation notice may be delivered to you, or mailed to you at your mailing address shown in your Policy Declarations. (1) When you have not paid the premium we may cancel at any time by notifying you at least 10 days before the date cancellation takes effect. (2) When this policy has been in effect for less than 60 days and is not a renewal with us, we may cancel for any reason by notifying you at least 10 days before the date cancellation takes effect.',
    );
    const result = verifyAnswer(
      'Safeco may cancel the policy at any time for non-payment of premium by notifying you at least 10 days before the date cancellation takes effect [1].',
      [cancellation],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [1], flag: null });
  });

  const SUIT = passage(
    'Suit Against Us. No action shall be brought against us unless there has been compliance with the policy provisions and the action is started within one year after the inception of the loss or damage.',
  );

  it('reads "no action unless started within one year" as a duty to start within one year', () => {
    const result = verifyAnswer(
      'You must start the action within one year after the inception of the loss or damage [1].',
      [SUIT],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [1], flag: null });
  });

  it.each([
    'You must start the action within two years after the inception of the loss or damage [1].',
    'You must start the action within one month after the inception of the loss or damage [1].',
  ])('flags a period the passage does not give: "%s"', (answer) => {
    expect(verifyAnswer(answer, [SUIT]).blocks[0]).toMatchObject({
      citations: [],
      flag: 'unsupported',
    });
  });

  it('reads a period written in words like the same period in figures', () => {
    const vacancy = passage(
      'Vandalism and malicious mischief are not covered if the dwelling has been vacant for more than 60 consecutive days immediately before the loss.',
    );
    const result = verifyAnswer(
      'Vandalism and malicious mischief are not covered if the dwelling has been vacant for more than sixty consecutive days immediately before the loss [1].',
      [vacancy],
    );
    expect(result.blocks[0]).toMatchObject({ citations: [1], flag: null });
  });
});
