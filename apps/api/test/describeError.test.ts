import { describe, expect, it } from 'vitest';
import { describeError } from '../src/lib/describeError';

describe('describeError', () => {
  it("never repeats a failed query's parameters, which can hold document text", () => {
    const pgError = Object.assign(new Error('column "embedding_model" does not exist'), {
      code: '42703',
    });
    const wrapped = Object.assign(
      new Error(
        'Failed query: insert into "chunks" ("content") values ($1)\nparams: CONFIDENTIAL clause 7.2',
      ),
      { name: 'DrizzleQueryError', cause: pgError },
    );
    const described = describeError(wrapped);
    expect(JSON.stringify(described)).not.toContain('CONFIDENTIAL');
    expect(described).toEqual({
      error: 'Error',
      code: '42703',
      message: 'column "embedding_model" does not exist',
    });
  });

  it('keeps the name and a short message for ordinary errors', () => {
    expect(describeError(new TypeError('x is not a function'))).toEqual({
      error: 'TypeError',
      code: null,
      message: 'x is not a function',
    });
  });

  it('drops the message of a wrapped query error that has no driver cause', () => {
    const wrapped = Object.assign(new Error('Failed query: select $1\nparams: secret'), {
      name: 'DrizzleQueryError',
    });
    expect(describeError(wrapped)).toEqual({
      error: 'DrizzleQueryError',
      code: null,
      message: null,
    });
  });
});
