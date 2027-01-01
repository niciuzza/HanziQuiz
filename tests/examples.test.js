import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  splitParagraphSentences,
  highlightWordInSentence,
  formatExampleTranslation,
  createExampleFinder,
} from '../js/examples.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadSamplePool(){
  const src = fs.readFileSync(path.join(REPO, 'data.js'), 'utf8').replace(/const /g, 'var ');
  const { FULL_HSK1, FULL_ES1 } = new Function(`${src}; return { FULL_HSK1, FULL_ES1 };`)();
  const seen = new Set();
  const out = [];
  for (const [c, p, m] of [...FULL_HSK1, ...FULL_ES1]) {
    if (!seen.has(c)) { seen.add(c); out.push({ c, p, m, tags: ['HSK1'] }); }
  }
  return out;
}

describe('Hybrid example sentences engine', () => {
  it('splits Chinese paragraphs into individual sentences paired with translations', () => {
    const res = splitParagraphSentences(
      '你好！今天是我的生日。',
      'Hello! Today is my birthday.',
      'สวัสดี! วันนี้เป็นวันเกิดของฉัน'
    );
    assert.equal(res.length, 2);
    assert.equal(res[0].zh, '你好！');
    assert.equal(res[0].en, 'Hello!');
    assert.equal(res[1].zh, '今天是我的生日。');
    assert.equal(res[1].en, 'Today is my birthday.');
  });

  it('escapes HTML safely and wraps target words in highlight marks', () => {
    const html = highlightWordInSentence('我喜欢<朋友>和朋友。', '朋友');
    assert.equal(html.includes('&lt;<mark class="example-hl">朋友</mark>&gt;'), true);
    assert.equal((html.match(/class="example-hl"/g) || []).length, 2);
  });

  it('formats EN, TH, and TH+EN example translations cleanly', () => {
    const ex = { zh: '你好！', en: 'Hello!', th: 'สวัสดี!' };
    assert.equal(formatExampleTranslation(ex, 'en'), 'Hello!');
    assert.equal(formatExampleTranslation(ex, 'th'), 'สวัสดี!');
    assert.equal(formatExampleTranslation(ex, 'both'), 'สวัสดี! (Hello!)');
  });

  it('finds real bilingual sentences with pinyin from built-in Reader articles and saved passages', () => {
    const pool = loadSamplePool();
    const saved = [{
      id: 'custom-1',
      title: 'Custom',
      paragraphs: ['这只熊猫非常可爱！'],
      translations: ['This panda is very cute!'],
    }];
    const finder = createExampleFinder({
      getCombinedPool: () => pool,
      getSavedArticles: () => saved,
    });

    const birthdayEx = finder.getExamplesForWord({ c: '生日', m: 'birthday' }, { limit: 2 });
    assert.ok(birthdayEx.length >= 1, 'expected at least 1 example for 生日');
    assert.ok(birthdayEx[0].zh.includes('生日'));
    assert.ok(birthdayEx[0].py.length > 0);
    assert.ok(birthdayEx[0].th.length > 0);

    const savedEx = finder.getExamplesForWord({ c: '非常', m: 'very' }, { limit: 3 });
    assert.ok(savedEx.length >= 1);
  });
});
