import { describe, expect, it } from 'vitest';
import { type DocumentVersionDto, overviewComing } from '../src/api';

const NOW = Date.parse('2026-12-12T10:00:00.000Z');

function version(over: Partial<DocumentVersionDto>): DocumentVersionDto {
  return {
    id: 'v1',
    versionNo: 1,
    filename: 'Policy.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 1000,
    sha256: 'abc',
    status: 'ready',
    progress: null,
    error: null,
    pageCount: 3,
    parseReport: null,
    overview: null,
    overviewPending: false,
    createdAt: '2026-12-12T09:50:00.000Z',
    readyAt: '2026-12-12T09:58:00.000Z',
    ...over,
  };
}

const OVERVIEW = { summary: 'A policy.', topics: ['Cover'], questions: ['What is covered?'] };

describe('overviewComing', () => {
  it('waits while the API says the overview is being written', () => {
    expect(overviewComing(version({ overviewPending: true }), NOW)).toBe(true);
  });

  it('stops waiting five minutes after the version is ready, even if the API still says so', () => {
    // A job a killed worker left "running" never finishes on its own.
    const pending = (readyAt: string) => version({ overviewPending: true, readyAt });
    expect(overviewComing(pending('2026-12-12T09:55:30.000Z'), NOW)).toBe(true);
    expect(overviewComing(pending('2026-12-12T09:54:30.000Z'), NOW)).toBe(false);
  });

  it('stops waiting once the overview is written, or given up', () => {
    expect(overviewComing(version({ overview: OVERVIEW, overviewPending: false }), NOW)).toBe(
      false,
    );
    expect(
      overviewComing(version({ overviewPending: false, readyAt: '2026-12-12T09:59:50.000Z' }), NOW),
    ).toBe(false);
  });

  it('waits a minute after the version is ready when the API does not say', () => {
    const older = (readyAt: string | null) => version({ overviewPending: undefined, readyAt });
    expect(overviewComing(older('2026-12-12T09:59:30.000Z'), NOW)).toBe(true);
    expect(overviewComing(older('2026-12-12T09:58:30.000Z'), NOW)).toBe(false);
    expect(overviewComing(older(null), NOW)).toBe(false);
  });
});
