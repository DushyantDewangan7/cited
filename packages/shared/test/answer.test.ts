import { describe, expect, it } from 'vitest';
import {
  inlinesFromBlocks,
  inlinesFromText,
  layoutAnswer,
  locateQuote,
  splitAnswer,
  stripMarkers,
} from '../src/answer';
import { isRefusal, REFUSAL_SENTENCE } from '../src/api';

describe('splitAnswer', () => {
  it('splits sentences and moves each [n] marker onto the sentence it ends', () => {
    expect(
      splitAnswer('The flood deductible is 2,500 per claim [1]. The premium doubles in 2026.'),
    ).toEqual([
      { text: 'The flood deductible is 2,500 per claim. ', markers: [1] },
      { text: 'The premium doubles in 2026.', markers: [] },
    ]);
  });

  it('keeps markers written after the full stop with their sentence', () => {
    expect(splitAnswer('Theft is covered.[2] Fire is covered too [3].')).toEqual([
      { text: 'Theft is covered. ', markers: [2] },
      { text: 'Fire is covered too.', markers: [3] },
    ]);
  });

  it('reads several markers in either style', () => {
    expect(splitAnswer('Both apply [1][3]. So do these [2, 4].').map((s) => s.markers)).toEqual([
      [1, 3],
      [2, 4],
    ]);
  });

  it('does not break sentences at decimal points', () => {
    expect(splitAnswer('The rate is 2.5 percent [4].')).toEqual([
      { text: 'The rate is 2.5 percent.', markers: [4] },
    ]);
  });

  it('treats each list line as its own block and keeps the line breaks', () => {
    expect(splitAnswer('Covered:\n- Fire [1]\n- Theft [2]')).toEqual([
      { text: 'Covered:\n', markers: [] },
      { text: '- Fire\n', markers: [1] },
      { text: '- Theft', markers: [2] },
    ]);
  });

  it('keeps a numbered list line whole: the "1." that opens it is not a sentence', () => {
    expect(splitAnswer('To claim:\n1. Report the loss [1].\n2. Send receipts [2].')).toEqual([
      { text: 'To claim:\n', markers: [] },
      { text: '1. Report the loss.\n', markers: [1] },
      { text: '2. Send receipts.', markers: [2] },
    ]);
  });

  it('still ends a sentence at a figure inside a line', () => {
    expect(splitAnswer('Steps: 1. Report it. 2. Wait.').map((s) => s.text)).toEqual([
      'Steps: 1. ',
      'Report it. ',
      '2. ',
      'Wait.',
    ]);
  });

  it('removes markers without disturbing the rest of the text', () => {
    const text = 'Deductible 2,500 [1]. Limit 10,000 [2][3].\n- Item [4]';
    expect(
      splitAnswer(text)
        .map((s) => s.text)
        .join(''),
    ).toBe(stripMarkers(text));
    expect(stripMarkers(text)).toBe('Deductible 2,500. Limit 10,000.\n- Item');
  });
});

describe('locateQuote', () => {
  it('finds a quote whose line breaks became spaces', () => {
    const text = 'Intro.\nRevenue grew 9 percent, which now makes up\n17 percent of sales. More.';
    const at = locateQuote(text, 'Revenue grew 9 percent, which now makes up 17 percent of sales.');
    expect(at && text.slice(at.start, at.end)).toBe(
      'Revenue grew 9 percent, which now makes up\n17 percent of sales.',
    );
  });

  it('returns null when the quote is not there', () => {
    expect(locateQuote('Nothing relevant here.', 'Flood deductible 2,500')).toBeNull();
  });

  it('treats regex characters in the quote literally', () => {
    const text = 'Fees (incl. tax) are $5.00 [per item].';
    expect(locateQuote(text, 'Fees (incl. tax) are $5.00 [per item].')).toEqual({
      start: 0,
      end: text.length,
    });
  });
});

describe('isRefusal', () => {
  it('recognises the refusal sentence, curly apostrophes included', () => {
    expect(isRefusal(`${REFUSAL_SENTENCE} The policy covers fire [1].`)).toBe(true);
    expect(isRefusal('I couldn’t find this in your documents')).toBe(true);
    expect(isRefusal('The deductible is 2,500 [1].')).toBe(false);
  });

  it('recognises a refusal wrapped in quotes or bold, as models often write it', () => {
    expect(isRefusal(`"${REFUSAL_SENTENCE}" The passages cover flood claims [1].`)).toBe(true);
    expect(isRefusal(`**${REFUSAL_SENTENCE}**`)).toBe(true);
    expect(isRefusal(`“${REFUSAL_SENTENCE}”`)).toBe(true);
  });
});

describe('layoutAnswer', () => {
  it('draws dash lines as a list, each item keeping its citations', () => {
    expect(
      layoutAnswer([
        { text: '- The older version set it at 20 days.' },
        { chip: 1 },
        { text: '\n' },
        { text: '- The current version sets it at 25 days.' },
        { chip: 2 },
      ]),
    ).toEqual([
      {
        kind: 'bullets',
        items: [
          [{ text: 'The older version set it at 20 days.' }, { chip: 1 }],
          [{ text: 'The current version sets it at 25 days.' }, { chip: 2 }],
        ],
      },
    ]);
  });

  it('keeps the line that introduces a list as a paragraph above it', () => {
    expect(
      layoutAnswer([
        { text: 'The policy covers:\n' },
        { text: '* fire' },
        { chip: 1 },
        { text: '\n' },
        { text: '• theft' },
        { chip: 2 },
      ]),
    ).toEqual([
      { kind: 'paragraph', lines: [[{ text: 'The policy covers:' }]] },
      {
        kind: 'bullets',
        items: [
          [{ text: 'fire' }, { chip: 1 }],
          [{ text: 'theft' }, { chip: 2 }],
        ],
      },
    ]);
  });

  it('keeps a lone list item as a list of one, as it streamed', () => {
    expect(
      layoutAnswer([
        { text: '- Safeco may cancel by notifying you at least 10 days before.' },
        { chip: 1 },
      ]),
    ).toEqual([
      {
        kind: 'bullets',
        items: [
          [{ text: 'Safeco may cancel by notifying you at least 10 days before.' }, { chip: 1 }],
        ],
      },
    ]);
  });

  it('reads a numbered marker the checker split off from its sentence, dropping its flag', () => {
    expect(
      layoutAnswer([
        { text: '1.', flag: 'uncited' },
        { text: ' ', flag: null },
        { text: 'Report the loss.', flag: null },
        { chip: 1 },
        { text: '\n', flag: null },
        { text: '2.', flag: 'uncited' },
        { text: ' ', flag: null },
        { text: 'Send the receipts.', flag: null },
        { chip: 2 },
      ]),
    ).toEqual([
      {
        kind: 'numbered',
        start: 1,
        items: [
          [{ text: 'Report the loss.', flag: null }, { chip: 1 }],
          [{ text: 'Send the receipts.', flag: null }, { chip: 2 }],
        ],
      },
    ]);
  });

  it('keeps every number when other lines interrupt a numbered list', () => {
    expect(
      layoutAnswer([
        { text: '1) Report the loss.\n   You must do this first.\n2) Send the receipts.' },
      ]),
    ).toEqual([
      { kind: 'numbered', start: 1, items: [[{ text: 'Report the loss.' }]] },
      { kind: 'paragraph', lines: [[{ text: 'You must do this first.' }]] },
      { kind: 'numbered', start: 2, items: [[{ text: 'Send the receipts.' }]] },
    ]);
  });

  it('shows no stray marker while the next list item is still streaming in', () => {
    expect(layoutAnswer([{ text: 'Covered:\n- Fire' }, { chip: 1 }, { text: '\n-' }])).toEqual([
      { kind: 'paragraph', lines: [[{ text: 'Covered:' }]] },
      { kind: 'bullets', items: [[{ text: 'Fire' }, { chip: 1 }]] },
    ]);
    expect(layoutAnswer([{ text: '1. Report the loss.\n2.' }])).toEqual([
      { kind: 'numbered', start: 1, items: [[{ text: 'Report the loss.' }]] },
    ]);
  });

  it('numbers a numbered list from its first number', () => {
    expect(
      layoutAnswer([{ text: '1. Report the loss.\n' }, { text: '2. Send the receipts.' }]),
    ).toEqual([
      {
        kind: 'numbered',
        start: 1,
        items: [[{ text: 'Report the loss.' }], [{ text: 'Send the receipts.' }]],
      },
    ]);
    expect(layoutAnswer([{ text: '3) Pay the excess.\n4) Wait for the assessor.' }])).toEqual([
      {
        kind: 'numbered',
        start: 3,
        items: [[{ text: 'Pay the excess.' }], [{ text: 'Wait for the assessor.' }]],
      },
    ]);
  });

  it('keeps a list together across blank lines between its items', () => {
    expect(layoutAnswer([{ text: '- fire\n\n- theft' }])).toEqual([
      { kind: 'bullets', items: [[{ text: 'fire' }], [{ text: 'theft' }]] },
    ]);
  });

  it('starts a new paragraph after a blank line', () => {
    expect(layoutAnswer([{ text: 'First point.\n\nSecond point.' }])).toEqual([
      { kind: 'paragraph', lines: [[{ text: 'First point.' }]] },
      { kind: 'paragraph', lines: [[{ text: 'Second point.' }]] },
    ]);
  });

  it('leaves lines that only contain a dash or start with a figure alone', () => {
    expect(
      layoutAnswer([
        {
          text: 'Cover - as stated - applies.\n-5 degrees is the limit.\n2025. That was the year.\n100. Not a list.',
        },
      ]),
    ).toEqual([
      {
        kind: 'paragraph',
        lines: [
          [{ text: 'Cover - as stated - applies.' }],
          [{ text: '-5 degrees is the limit.' }],
          [{ text: '2025. That was the year.' }],
          [{ text: '100. Not a list.' }],
        ],
      },
    ]);
  });

  it('keeps the flag on an unverified list item', () => {
    expect(
      layoutAnswer([
        { text: '- Theft is covered.', flag: 'uncited' },
        { text: '\n', flag: null },
        { text: '- Fire is covered.', flag: null },
        { chip: 3 },
      ]),
    ).toEqual([
      {
        kind: 'bullets',
        items: [
          [{ text: 'Theft is covered.', flag: 'uncited' }],
          [{ text: 'Fire is covered.', flag: null }, { chip: 3 }],
        ],
      },
    ]);
  });

  it('trims the spaces left at either end of a line', () => {
    expect(layoutAnswer([{ text: '  One.' }, { chip: 1 }, { text: ' \n  Two.  ' }])).toEqual([
      { kind: 'paragraph', lines: [[{ text: 'One.' }, { chip: 1 }], [{ text: 'Two.' }]] },
    ]);
  });
});

describe('inlinesFromBlocks', () => {
  it('puts each sentence, then its citations, then the space after it', () => {
    expect(
      inlinesFromBlocks([
        { text: '- Theft is covered.\n', citations: [1], flag: null },
        { text: '- Fire is covered.', citations: [2, 3], flag: 'unsupported' },
      ]),
    ).toEqual([
      { text: '- Theft is covered.', flag: null },
      { chip: 1 },
      { text: '\n', flag: null },
      { text: '- Fire is covered.', flag: 'unsupported' },
      { chip: 2 },
      { chip: 3 },
    ]);
  });
});

describe('inlinesFromText', () => {
  it('turns the [n] markers of streaming text into chips', () => {
    expect(inlinesFromText('Theft is covered [1]. Fire too [2, 3].\n- And [4')).toEqual([
      { text: 'Theft is covered' },
      { chip: 1 },
      { text: '. Fire too' },
      { chip: 2 },
      { chip: 3 },
      { text: '.\n- And [4' },
    ]);
  });
});
