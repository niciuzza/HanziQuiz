import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { calcStrokeCharSize, quizWriterOptions, IS_HANZI } from '../js/writing.js';
import { normalizePalette, normalizeHanziFont, normalizeDailyGoal, normalizeThemeMode } from '../js/prefs.js';

describe('writing & preference helpers', () => {
  it('computes stroke box sizes for compact and large modes across 1..4 characters', () => {
    assert.equal(calcStrokeCharSize(1, 500, false), 90);
    assert.equal(calcStrokeCharSize(1, 500, true), 300);
    assert.equal(calcStrokeCharSize(1, 260, true), 252);
    assert.equal(calcStrokeCharSize(1, 180, true), 220);

    const twoCharWide = calcStrokeCharSize(2, 500, true);
    assert.ok(twoCharWide >= 128 && twoCharWide <= 220, `2-char size=${twoCharWide}`);

    const fourCharNarrow = calcStrokeCharSize(4, 340, true);
    assert.ok(fourCharNarrow >= 128 && fourCharNarrow <= 220, `4-char size=${fourCharNarrow}`);
  });

  it('builds recall-only HanziWriter quiz options and detects CJK characters', () => {
    const opts = quizWriterOptions(270);
    assert.equal(opts.width, 270);
    assert.equal(opts.showCharacter, false);
    assert.equal(opts.showOutline, false);
    assert.equal(opts.padding, 15);

    assert.equal(IS_HANZI.test('颜'), true);
    assert.equal(IS_HANZI.test('T'), false);
    assert.equal(IS_HANZI.test('〇'), false);
  });

  it('normalizes legacy and unknown palette / font preference values safely', () => {
    assert.equal(normalizePalette('pastel'), 'pastel');
    assert.equal(normalizePalette('paper'), 'pastel');
    assert.equal(normalizePalette('indigo'), 'indigo');
    assert.equal(normalizePalette('sage'), 'sage');
    assert.equal(normalizePalette('unknown'), 'pastel');

    assert.equal(normalizeHanziFont('serif'), 'serif');
    assert.equal(normalizeHanziFont('sans'), 'sans');
    assert.equal(normalizeHanziFont('hand'), 'hand');
    assert.equal(normalizeHanziFont('comic'), 'serif');

    assert.equal(normalizeDailyGoal(10), 10);
    assert.equal(normalizeDailyGoal('30'), 30);
    assert.equal(normalizeDailyGoal(15), 15);
    assert.equal(normalizeDailyGoal(999), 500);
    assert.equal(normalizeDailyGoal(0), 20);
    assert.equal(normalizeDailyGoal(null), 20);
    assert.equal(normalizeDailyGoal(''), 20);

    assert.equal(normalizeThemeMode('system'), 'system');
    assert.equal(normalizeThemeMode('light'), 'light');
    assert.equal(normalizeThemeMode('dark'), 'dark');
    assert.equal(normalizeThemeMode(null), 'system');
    assert.equal(normalizeThemeMode('auto'), 'system');
  });
});
