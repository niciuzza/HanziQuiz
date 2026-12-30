import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DAY_MS, SRS_INTERVALS_DAYS, SRS_LEVELS, srsLevel, computeNextSrs, isSrsDue, formatSrsDue } from '../js/srs.js';

describe('spaced repetition schedule', () => {
  const NOW = 1_700_000_000_000;

  it('advances on instant and caps at the longest interval', () => {
    let cur = null;
    for (let i = 0; i < SRS_INTERVALS_DAYS.length; i++) {
      cur = computeNextSrs(cur, 'instant', NOW);
      assert.equal(cur.intervalIndex, i);
      assert.equal(cur.nextReviewAt, NOW + SRS_INTERVALS_DAYS[i] * DAY_MS);
    }
    const capped = computeNextSrs(cur, 'instant', NOW);
    assert.equal(capped.intervalIndex, SRS_INTERVALS_DAYS.length - 1);
  });

  it('holds the current interval on hesitant and starts at 0 for new cards', () => {
    assert.equal(computeNextSrs(null, 'hesitant', NOW).intervalIndex, 0);
    assert.equal(computeNextSrs({ intervalIndex: 3 }, 'hesitant', NOW).intervalIndex, 3);
  });

  it('resets to interval 0 (1 day) on unknown regardless of prior progress', () => {
    const next = computeNextSrs({ intervalIndex: 5 }, 'unknown', NOW);
    assert.equal(next.intervalIndex, 0);
    assert.equal(next.nextReviewAt, NOW + DAY_MS);
  });

  it('only marks previously rated cards at or past nextReviewAt as due', () => {
    assert.equal(isSrsDue(null, NOW), false);
    assert.equal(isSrsDue({ nextReviewAt: NOW + 1000 }, NOW), false);
    assert.equal(isSrsDue({ nextReviewAt: NOW }, NOW), true);
    assert.equal(isSrsDue({ nextReviewAt: NOW - 1000 }, NOW), true);
  });

  it('maps interval indices to growth levels and formats due labels', () => {
    assert.equal(srsLevel(0).label, 'New');
    assert.equal(srsLevel(SRS_LEVELS.length - 1).label, 'Expert');
    assert.equal(srsLevel(99).label, 'New');
    assert.equal(formatSrsDue(NOW - 10, NOW), 'Due now');
    assert.match(formatSrsDue(NOW + 2 * DAY_MS, NOW), /^In 2 days \(/);
  });
});
