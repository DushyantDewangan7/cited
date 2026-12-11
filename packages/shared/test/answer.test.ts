import { describe, expect, it } from 'vitest';
import { locateQuote, splitAnswer, stripMarkers } from '../src/answer';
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
