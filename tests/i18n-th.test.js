import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  normalizeMeaningLang,
  getThaiMeaning,
  getDisplayMeaning,
  getReaderArticleLocale,
} from '../js/i18n-th.js';
import { TH_MEANINGS } from '../js/th/index.js';
import { TH_READER_ARTICLES } from '../js/th/reader.js';
import { GRADED_OFFLINE_ARTICLES } from '../js/reader-articles.js';

const dataSrc = fs.readFileSync(new URL('../data.js', import.meta.url), 'utf8');
const { FULL_ES1, FULL_ES2, FULL_HSK1, FULL_HSK2, FULL_HSK3, FULL_HSK4, FULL_HSK5, FULL_HSK6 } = new Function(
  `${dataSrc}; return { FULL_ES1, FULL_ES2, FULL_HSK1, FULL_HSK2, FULL_HSK3, FULL_HSK4, FULL_HSK5, FULL_HSK6 };`,
)();

describe('EN / TH / TH+EN localization helpers', () => {
  it('normalizes meaning language values safely', () => {
    assert.equal(normalizeMeaningLang('en'), 'en');
    assert.equal(normalizeMeaningLang('th'), 'th');
    assert.equal(normalizeMeaningLang('both'), 'both');
    assert.equal(normalizeMeaningLang('jp'), 'en');
    assert.equal(normalizeMeaningLang(null), 'en');
  });

  it('covers 100% of all 8 decks (ES1, ES2, and HSK 1–6) with non-empty Thai strings', () => {
    const missing = [];
    for (const [label, list] of [
      ['ES1', FULL_ES1],
      ['ES2', FULL_ES2],
      ['HSK1', FULL_HSK1],
      ['HSK2', FULL_HSK2],
      ['HSK3', FULL_HSK3],
      ['HSK4', FULL_HSK4],
      ['HSK5', FULL_HSK5],
      ['HSK6', FULL_HSK6],
    ]) {
      for (const [c, , m] of list) {
        const th = getThaiMeaning(c, m);
        if (!th || !/[\u0E00-\u0E7F]/.test(th)) {
          missing.push(`${label}: ${c}::${m}`);
        }
      }
    }
    assert.deepEqual(missing, [], `Missing or non-Thai entries: ${missing.slice(0, 10).join(', ')}`);
    assert.ok(Object.keys(TH_MEANINGS).length >= 6129);
  });

  it('formats EN, TH, and TH+EN display meanings and falls back cleanly to EN when untranslated', () => {
    const [c, p, m] = FULL_ES1[0];
    const word = { c, p, m };
    const th = getThaiMeaning(word);
    assert.ok(th);
    assert.equal(getDisplayMeaning(word, 'en'), m);
    assert.equal(getDisplayMeaning(word, 'th'), th);
    assert.equal(getDisplayMeaning(word, 'both'), `${th} · ${m}`);

    const untranslated = { c: '罕见词测试', p: 'han jian', m: 'rare test word' };
    assert.equal(getDisplayMeaning(untranslated, 'en'), 'rare test word');
    assert.equal(getDisplayMeaning(untranslated, 'th'), 'rare test word');
    assert.equal(getDisplayMeaning(untranslated, 'both'), 'rare test word');
  });

  it('provides full Thai titles, intros, and paragraph translations for all 31 graded Reader articles', () => {
    assert.equal(GRADED_OFFLINE_ARTICLES.length, 31);
    for (const art of GRADED_OFFLINE_ARTICLES) {
      const thEntry = TH_READER_ARTICLES[art.id];
      assert.ok(thEntry, `Missing Thai Reader article for ${art.id}`);
      assert.ok(/[\u0E00-\u0E7F]/.test(thEntry.title), `Missing Thai title for ${art.id}`);
      assert.equal(thEntry.translations.length, art.paragraphs.length, `Paragraph count mismatch for ${art.id}`);

      const locTh = getReaderArticleLocale(art, 'th');
      assert.equal(locTh.title, thEntry.title);
      const locBoth = getReaderArticleLocale(art, 'both');
      assert.ok(locBoth.title.includes(thEntry.title) && locBoth.title.includes(art.englishTitle));
      assert.ok(locBoth.translations[0].includes('\n'));
    }
  });
});
