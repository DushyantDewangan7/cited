import { describe, expect, it } from 'vitest';
import type { Passage } from '../src/chat/retrieve';
import { verifyAnswer } from '../src/chat/verify';

// Cases an adversarial review found against the real eval documents (a model set of IFRS
// financial statements and a homeowners policy), cut down to the lines that matter.

let id = 0;
function passage(content: string, extra: Partial<Passage> = {}): Passage {
  id++;
  return {
    chunkId: `00000000-0000-4000-9000-${String(id).padStart(12, '0')}`,
    documentId: 'd',
    versionId: 'v',
    versionNo: 1,
    title: 'Report.pdf',
    pageStart: 6,
    pageEnd: 6,
    headingPath: null,
    kind: 'text',
    content,
    similarity: 0.8,
    rrf: 0.03,
    superseded: false,
    ...extra,
  };
}

const backed = (answer: string, passages: Passage[]) =>
  expect(verifyAnswer(answer, passages).blocks.every((b) => b.flag === null)).toBe(true);
const flagged = (answer: string, passages: Passage[]) =>
  expect(verifyAnswer(answer, passages).blocks.some((b) => b.flag === 'unsupported')).toBe(true);

const EQUITY = passage(
  [
    'Statement of changes in equity',
    'For the year ended 31 December 2024',
    '',
    '| | Issued <br> capital <br> CU | Reserves <br> CU | Retained <br> profits <br> CU | Total equity <br> CU |',
    '| --- | --- | --- | --- | --- |',
    '| Balance at 1 January 2023 | 10,492,176 | 268,146 | 2,235,182 | 12,995,504 |',
    '| Profit after income tax expense for the year | - | - | 2,184,623 | 2,184,623 |',
    '| Dividends paid (note 34) | - | - | (1,761,678) | (1,761,678) |',
    '| Balance at 31 December 2023 | 18,267,810 | 380,832 | 2,658,127 | 21,306,769 |',
    '',
    '| | Issued <br> capital <br> CU | Reserves <br> CU | Retained <br> profits <br> CU | Total equity <br> CU |',
    '| --- | --- | --- | --- | --- |',
    '| Balance at 1 January 2024 | 18,267,810 | 380,832 | 2,658,127 | 21,306,769 |',
    '| Profit after income tax expense for the year | - | - | 3,331,769 | 3,331,769 |',
    '| Dividends paid (note 34) | - | - | (2,939,012) | (2,939,012) |',
    '| Balance at 31 December 2024 | 18,295,416 | 369,930 | 3,050,884 | 21,716,230 |',
  ].join('\n'),
);

const PROFIT = passage(
  [
    'Statement of profit or loss and other comprehensive income',
    'For the year ended 31 December 2024',
    '',
    '| | Note | 2024 | 2023 |',
    '| --- | --- | --- | --- |',
    '| Revenue | 3 | 46,651,046 | 43,513,890 |',
    '| Other income | 5 | 1,174,710 | 1,014,436 |',
    '| Finance costs | 6 | (1,950) | (2,020) |',
    '| Profit after income tax expense for the year attributable to the owners of RSM IFRS for SME Limited | 33 | 3,331,769 | 2,184,623 |',
  ].join('\n'),
);

const POSITION = passage(
  [
    'Statement of financial position',
    'As at 31 December 2024',
    '',
    '| | Note | 2024<br>CU | 2023<br>CU |',
    '| --- | --- | --- | --- |',
    '| **Total assets** | | **30,734,160** | **29,006,299** |',
    '| **Current liabilities** | | | |',
    '| Borrowings | 20 | 612,278 | 594,174 |',
    '| **Non-current liabilities** | | | |',
    '| Borrowings | 26 | 2,482,414 | 2,961,644 |',
  ].join('\n'),
);

describe('verifyAnswer: years a row takes from its table', () => {
  it("doesn't credit a row in the earlier year's block with the statement's year", () => {
    flagged('The company paid dividends of 1,761,678 in 2024 [1].', [EQUITY]);
    flagged('Profit after income tax expense for 2024 was 2,184,623 [1].', [EQUITY]);
    backed('The company paid dividends of 2,939,012 in 2024 [1].', [EQUITY]);
  });

  it('reads the year of a stated date at the top of the page with the header', () => {
    const pay = passage(
      [
        'Notes to the financial statements',
        '31 December 2024',
        '',
        '## Note 35. Key management personnel disclosures',
        '',
        'The aggregate compensation made to directors and other members of key management personnel of the company is set out below:',
        '',
        '| | 2024<br>CU | 2023<br>CU |',
        '| --- | --- | --- |',
        '| Aggregate compensation | 1,757,032 | 1,642,995 |',
      ].join('\n'),
    );
    backed(
      'The aggregate compensation of directors and other key management personnel for the year ended 31 December 2024 was 1,757,032 [1].',
      [pay],
    );
  });

  it('carries a year given once in a sentence to each of its parts', () => {
    flagged(
      'In 2024, revenue was 46,651,046, and profit after income tax expense was 2,184,623 [1].',
      [PROFIT],
    );
    backed(
      'In 2024, revenue was 46,651,046, and profit after income tax expense was 3,331,769 [1].',
      [PROFIT],
    );
  });

  it('carries the year of a lead-in line to the list under it', () => {
    flagged('For 2024:\n- Revenue was 43,513,890 [1].\n- Other income was 1,174,710 [1].', [
      PROFIT,
    ]);
    backed('For 2024:\n- Revenue was 46,651,046 [1].\n- Other income was 1,174,710 [1].', [PROFIT]);
  });

  it('carries the year of the sentence before, unless the sentence names another year', () => {
    flagged('Revenue in 2024 was 46,651,046 [1]. Other income was 1,014,436 [1].', [PROFIT]);
    backed('Revenue in 2024 was 46,651,046 [1]. Other income was 1,174,710 [1].', [PROFIT]);
  });

  it('reads a sentence that says "this" or "it" with the sentence it follows', () => {
    backed('Revenue in 2024 was 46,651,046 [1]. This was up from 43,513,890 in 2023 [1].', [
      PROFIT,
    ]);
  });

  it('treats an amount in the range of years as an amount', () => {
    flagged('Finance costs were 2,020 in 2024 [1].', [PROFIT]);
    backed('Finance costs were 1,950 in 2024 [1].', [PROFIT]);
  });
});

describe('verifyAnswer: which column a figure is in', () => {
  it('checks a column named in the claim when the columns are not years', () => {
    flagged('Retained profits at 31 December 2023 were 380,832 [1].', [EQUITY]);
    flagged('Total equity at 31 December 2023 was 2,658,127 [1].', [EQUITY]);
    backed('Retained profits at 31 December 2023 were 2,658,127 [1].', [EQUITY]);
  });

  it('counts only the figures of a plain-text row, not "$" or footnote marks', () => {
    const table = passage('Revenue by year\n2024 2023 2022\nRevenue $ 46,651 $ 43,513 $ 40,002');
    flagged('Revenue was 43,513 in 2024 [1].', [table]);
    backed('Revenue was 46,651 in 2024 [1].', [table]);
  });

  it('reads a header of dates as a header of years', () => {
    const table = passage(
      'Summary\n31 December 2024 31 December 2023\nTotal assets 30,734,160 29,006,299',
    );
    flagged('Total assets were 30,734,160 at 31 December 2023 [1].', [table]);
    backed('Total assets were 29,006,299 at 31 December 2023 [1].', [table]);
  });

  it('tells two groups of years apart by their units', () => {
    const table = passage(
      'Note 31. Equity - issued capital\n\n2024 2023 2024 2023\nShares Shares CU CU\n\nOrdinary shares - fully paid 14,790,386 14,679,962 18,295,416 18,267,810',
    );
    flagged('Fully paid ordinary share capital was 14,790,386 CU in 2024 [1].', [table]);
    backed('Fully paid ordinary share capital was 18,295,416 CU in 2024 [1].', [table]);
    backed('The company had 14,790,386 fully paid ordinary shares in 2024 [1].', [table]);
  });

  it('compares two years, each with the figure written before it', () => {
    backed(
      'Total assets were 29,006,299 as at 31 December 2023 and 30,734,160 as at 31 December 2024 [1].',
      [POSITION],
    );
  });
});

describe('verifyAnswer: what a row is about', () => {
  it('tells current from non-current by the section a row sits in', () => {
    flagged('Current borrowings were 2,482,414 in 2024 [1].', [POSITION]);
    backed('Non-current borrowings were 2,482,414 in 2024 [1].', [POSITION]);
    backed('Current borrowings were 612,278 in 2024 [1].', [POSITION]);
  });

  it('reads an unlabelled subtotal as the total of the section above it', () => {
    const revenue = passage(
      [
        '## Note 3. Revenue',
        '',
        '| | 2024 | 2023 |',
        '| --- | --- | --- |',
        '| **Sales revenue** | | |',
        '| Sale of goods | 45,000,000 | 42,000,000 |',
        '| Rendering of services | 1,280,013 | 1,177,091 |',
        '| | 46,280,013 | 43,177,091 |',
        '| **Other revenue** | | |',
        '| Interest | 371,033 | 336,799 |',
        '| Revenue | 46,651,046 | 43,513,890 |',
      ].join('\n'),
    );
    flagged("The company's total revenue in 2024 was 46,280,013 [1].", [revenue]);
    backed('Sales revenue in 2024 was 46,280,013 [1].', [revenue]);
  });

  it('needs the line item a claim names: an investment is not a share of profits', () => {
    const note = passage(
      'Note 14. Non-current assets - investments accounted for using the equity method\n\n| | 2024 | 2023 |\n| --- | --- | --- |\n| Investment in associate | 3,420,157 | 3,098,161 |',
    );
    flagged(
      'The share of profits of associates accounted for using the equity method was 3,420,157 CU in 2024 [1].',
      [note],
    );
    backed('The investment in the associate was 3,420,157 in 2024 [1].', [note]);
  });
});

describe('verifyAnswer: a table that names no line item', () => {
  it('takes the line item from the passage around it', () => {
    const report = passage(
      [
        'Northwind Traders annual report 2025',
        '',
        'Revenue grew in every channel except retail. Online sales drove most of the growth.',
        '',
        'Segment results (in thousands)',
        '',
        '| Channel | 2025 | 2024 | Change |',
        '| --- | --- | --- | --- |',
        '| Online | 4,320 | 2,960 | 46% |',
        '| Retail | 1,210 | 1,380 | -12% |',
      ].join('\n'),
    );
    backed('Online revenue in 2025 was 4,320 [1].', [report]);
    flagged('Online profit in 2025 was 4,320 [1].', [report]);
  });
});

describe('verifyAnswer: what a policy allows', () => {
  const CANCEL = passage(
    'Cancellation. We may cancel this policy only for the reasons stated below by notifying you in writing of the date cancellation takes effect. (1) When you have not paid the premium we may cancel at any time by notifying you at least 10 days before the date cancellation takes effect.',
  );
  const SUIT = passage(
    'Suit Against Us. No action shall be brought against us unless there has been compliance with the policy provisions and the action is started within one year after the inception of the loss or damage.',
  );

  it('keeps bounds the right way round: "at least" is not "no more than"', () => {
    flagged(
      'If you have not paid the premium, Safeco may cancel by notifying you no more than 10 days before the date cancellation takes effect [1].',
      [CANCEL],
    );
    flagged(
      'An action must be brought against us only after one year from the inception of the loss or damage [1].',
      [SUIT],
    );
  });

  it('reads "notice" as notifying and "payment" as paying', () => {
    backed(
      "Safeco must give you at least 10 days' notice before cancelling your policy for non-payment of premium [1].",
      [CANCEL],
    );
  });

  it('reads periods written with "a" and with compound numbers', () => {
    flagged(
      'You must start the action within a month after the inception of the loss or damage [1].',
      [SUIT],
    );
    flagged('Notice must be given within forty-five days [1].', [
      passage('Notice must be given within 5 days.'),
    ]);
  });

  it('keeps coverage letters, and reads "other than" as an exclusion', () => {
    const dwelling = passage(
      'COVERAGE A — DWELLING\nWe cover:\n1. the dwelling on the residence premises shown in your Policy Declarations used principally as a private residence, including structures attached to the dwelling other than fences, driveways or walkways;',
    );
    flagged('Coverage A covers fences, driveways and walkways [1].', [dwelling]);
    flagged(
      'Coverage B covers the dwelling on the residence premises used principally as a private residence [1].',
      [dwelling],
    );
    backed(
      'Coverage A covers the dwelling on the residence premises used principally as a private residence [1].',
      [dwelling],
    );
  });

  it("reads a list item with the lead-in that says whether it's covered", () => {
    const exclusions = passage(
      'We do not cover loss to the property described in Coverage A caused by:\n1. freezing, thawing, pressure or weight of water or ice to a swimming pool, fence or patio;\n2. vandalism and malicious mischief, including fire caused by arson, if the dwelling has been vacant for more than 60 consecutive days immediately before the loss.',
    );
    backed(
      'Vandalism and malicious mischief are not covered if the dwelling has been vacant for more than 60 consecutive days immediately before the loss [1].',
      [exclusions],
    );
    flagged(
      'Vandalism and malicious mischief remain covered even if the dwelling has been vacant for more than 60 consecutive days immediately before the loss [1].',
      [exclusions],
    );
  });

  it("backs no coverage claim on a list item whose lead-in isn't in the passage", () => {
    const items = passage(
      '3. theft in, to or from a dwelling under construction until the dwelling is occupied. This exclusion does not apply if you are occupying the dwelling as your primary residence at the time of the loss;\n4. vandalism and malicious mischief, including fire caused by arson, if the dwelling has been vacant for more than 60 consecutive days immediately before the loss.',
    );
    flagged(
      'Vandalism and malicious mischief remain covered even if the dwelling has been vacant for more than 60 consecutive days immediately before the loss [1].',
      [items],
    );
  });

  it('reads lettered items with the sentence that introduces them', () => {
    const payment = passage(
      'Loss Payment. Loss will be payable 30 days after:\na. we reach agreement with you;\nb. there is an entry of a final judgment; or\nc. there is a filing of an appraisal award with us.',
    );
    backed('Loss will be payable 30 days after we reach agreement with you [1].', [payment]);
  });

  it('reads answer bullets with the lead-in line above them', () => {
    const deductible = passage(
      '1. Deductible. In case of loss under Section I — Property Coverages of this policy, we cover only that part of the loss over the applicable deductible stated in your Policy Declarations. The deductible does not apply to Coverage D — Additional Living Expense And Loss Of Rent or Fire Department Service Charge.',
    );
    backed(
      'Under Section I, the deductible does not apply to:\n- Coverage D — Additional Living Expense And Loss Of Rent [1]\n- Fire Department Service Charge [1]',
      [deductible],
    );
  });

  it('reads a negation written with a curly apostrophe', () => {
    flagged('The company will pay relocation costs for staff who resign within 12 months [1].', [
      passage('The company won’t pay relocation costs for staff who resign within 12 months.'),
    ]);
  });

  it('flags a bare figure no passage holds', () => {
    flagged('The flood deductible:\n- 9,999,999 [1]', [
      passage('The flood deductible is 2,500 per claim.'),
    ]);
  });

  it('doesn\'t take an old version\'s rule as the current one because a clause says "had"', () => {
    const older = passage(
      'Vandalism is not covered if the dwelling has been vacant for more than 30 consecutive days.',
      { versionNo: 1, superseded: true },
    );
    const current = passage(
      'Vandalism is not covered if the dwelling has been vacant for more than 60 consecutive days.',
      { versionNo: 2 },
    );
    flagged(
      'Vandalism is not covered if the dwelling had been vacant for more than 30 consecutive days [1].',
      [older, current],
    );
  });
});
