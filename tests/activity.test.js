import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDateKey, activityLevel, computeCheckinStats, buildHeatmapWeeks,
} from '../js/activity.js';

describe('daily check-in heatmap & streak helpers', () => {
  it('maps review counts to 5 intensity levels (0..4)', () => {
    assert.equal(activityLevel(0), 0);
    assert.equal(activityLevel(-3), 0);
    assert.equal(activityLevel(1), 1);
    assert.equal(activityLevel(4), 1);
    assert.equal(activityLevel(5), 2);
    assert.equal(activityLevel(14), 2);
    assert.equal(activityLevel(15), 3);
    assert.equal(activityLevel(29), 3);
    assert.equal(activityLevel(30), 4);
    assert.equal(activityLevel(120), 4);
  });

  it('computes currentStreak, bestStreak, and totalDays accurately', () => {
    const now = new Date(2026, 11, 30); // 2026-12-30
    const map = {
      '2026-12-10': 5,
      '2026-12-11': 8,
      '2026-12-12': 12,
      '2026-12-13': 3,
      '2026-12-28': 2,
      '2026-12-29': 10,
      '2026-12-30': 6,
      '2026-12-20': 0, // zero should not count as a check-in day
    };
    const stats = computeCheckinStats(map, now);
    assert.equal(stats.currentStreak, 3);
    assert.equal(stats.bestStreak, 4);
    assert.equal(stats.totalDays, 7);
    assert.equal(stats.todayCount, 6);
    assert.equal(stats.checkedInToday, true);
  });

  it('keeps an active streak alive before today is studied if yesterday was active', () => {
    const now = new Date(2026, 11, 30);
    const map = { '2026-12-28': 4, '2026-12-29': 7 };
    const stats = computeCheckinStats(map, now);
    assert.equal(stats.currentStreak, 2);
    assert.equal(stats.checkedInToday, false);

    // If neither today nor yesterday has activity, currentStreak resets to 0
    const stale = computeCheckinStats({ '2026-12-27': 4, '2026-12-28': 7 }, now);
    assert.equal(stale.currentStreak, 0);
    assert.equal(stale.bestStreak, 2);
  });

  it('builds a 52-week Sun-Sat grid ending on the current week with future days marked', () => {
    const now = new Date(2026, 11, 30); // Wednesday Dec 30, 2026
    const weeks = buildHeatmapWeeks({ '2026-12-30': 16 }, 52, now);
    assert.equal(weeks.length, 52);
    assert.equal(weeks[0].days.length, 7);
    const lastWeek = weeks[51].days;
    assert.equal(lastWeek[3].key, formatDateKey(now));
    assert.equal(lastWeek[3].isToday, true);
    assert.equal(lastWeek[3].level, 3);
    assert.equal(lastWeek[4].isFuture, true); // Thu Dec 31
    assert.equal(lastWeek[4].level, -1);
  });
});
