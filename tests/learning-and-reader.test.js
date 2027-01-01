import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveWordStatus, computeKnownComponentSet, knownPartsForWord,
  getDeckUnits, computeDeckCoverage,
  getEarlierSeriesDecks, formatEarlierLevelsLabel,
} from '../js/learning.js';
import {
  buildVocabIndex, tokenizeChineseParagraph, computeArticleCoverage,
  extractWikiTopics, countCjkChars,
} from '../js/reader.js';
import { GRADED_OFFLINE_ARTICLES } from '../js/reader-articles.js';

const SAMPLE_CHARS = {
  妈: { d: '⿰女马', t: 'p', s: '女', f: '马' },
  好: { d: '⿰女子', t: 'i', h: 'woman and child' },
  明: { d: '⿰日月', t: 'i', h: 'sun and moon' },
};
const SAMPLE_COMPS = {
  女: ['woman', 'nǚ'],
  马: ['horse', 'mǎ'],
  子: ['child', 'zǐ'],
  日: ['sun', 'rì'],
  月: ['moon', 'yuè'],
};

describe('3-state learning status, known components, and deck units', () => {
  it('derives status from explicit override first, then stats/SRS', () => {
    const wNew = { c: '好', m: 'good', correct: 0, wrong: 0, dontknow: 0, writeCorrect: 0, writeWrong: 0, srs: null };
    const wMastered = { ...wNew, correct: 1 };
    const wWrong = { ...wNew, wrong: 1 };

    assert.equal(deriveWordStatus(wNew, {}), 'new');
    assert.equal(deriveWordStatus(wMastered, {}), 'known');
    assert.equal(deriveWordStatus(wWrong, {}), 'learning');
    assert.equal(deriveWordStatus(wMastered, { '好::good': 'learning' }), 'learning');
    assert.equal(deriveWordStatus(wNew, { '好::good': 'known' }), 'known');
  });

  it('computes known components from known words and manual marks', () => {
    const pool = [
      { c: '好', m: 'good', correct: 2, wrong: 0, dontknow: 0 },
      { c: '明', m: 'bright', correct: 0, wrong: 0, dontknow: 0 },
    ];
    const known = computeKnownComponentSet(pool, {}, ['马'], SAMPLE_CHARS);
    assert.equal(known.has('女'), true);
    assert.equal(known.has('子'), true);
    assert.equal(known.has('马'), true);
    assert.equal(known.has('日'), false);

    const parts = knownPartsForWord('妈', known, SAMPLE_CHARS, SAMPLE_COMPS);
    assert.equal(parts.length, 2);
    assert.equal(parts.every((p) => p.known), true);
  });

  it('groups chapter-tagged decks by chapter and untagged decks into 25-word units', () => {
    const esPool = [
      { c: '你', m: 'you', tags: ['ES1'], chapters: { ES1: 1 } },
      { c: '好', m: 'good', tags: ['ES1'], chapters: { ES1: 1 } },
      { c: '家', m: 'home', tags: ['ES1'], chapters: { ES1: 2 } },
    ];
    const esUnits = getDeckUnits(esPool, 'ES1');
    assert.equal(esUnits.length, 2);
    assert.equal(esUnits[0].label, 'Chapter 1');
    assert.equal(esUnits[0].words.length, 2);

    const hsk2Pool = Array.from({ length: 30 }, (_, i) => ({ c: `词${i}`, m: `w${i}`, tags: ['HSK2'], chapters: {} }));
    const hsk2Units = getDeckUnits(hsk2Pool, 'HSK2', 25);
    assert.equal(hsk2Units.length, 2);
    assert.equal(hsk2Units[0].label, 'Unit 1');
    assert.equal(hsk2Units[0].words.length, 25);
    assert.equal(hsk2Units[1].words.length, 5);
  });

  it('computes deck coverage percentages accurately', () => {
    const pool = [
      { c: 'a', m: '1', correct: 1 },
      { c: 'b', m: '2', wrong: 1 },
      { c: 'c', m: '3', correct: 0 },
      { c: 'd', m: '4', correct: 0 },
    ];
    const cov = computeDeckCoverage(pool, {});
    assert.equal(cov.known, 1);
    assert.equal(cov.learning, 1);
    assert.equal(cov.fresh, 2);
    assert.equal(cov.knownPct, 25);
    assert.equal(cov.learningPct, 25);
  });

  it('resolves earlier numbered levels in the same deck series and formats labels', () => {
    const decks = ['ES1', 'ES2', 'HSK1', 'HSK2', 'HSK3', 'SC1', 'SC2', 'SC3', 'SC4'];
    assert.deepEqual(getEarlierSeriesDecks('SC1', decks), []);
    assert.deepEqual(getEarlierSeriesDecks('SC2', decks), ['SC1']);
    assert.deepEqual(getEarlierSeriesDecks('SC4', decks), ['SC1', 'SC2', 'SC3']);
    assert.deepEqual(getEarlierSeriesDecks('ES2', decks), ['ES1']);
    assert.deepEqual(getEarlierSeriesDecks('HSK3', decks), ['HSK1', 'HSK2']);
    assert.equal(formatEarlierLevelsLabel(['SC1']), 'Include SC1');
    assert.equal(formatEarlierLevelsLabel(['SC1', 'SC2', 'SC3']), 'Include SC1–SC3');
  });
});

describe('Interactive Reader tokenizer & coverage helpers', () => {
  const miniPool = [
    { c: '你好', p: 'nǐhǎo', m: 'hello', tags: ['ES1'], pos: 'Noun', topic: 'Greetings' },
    { c: '北京', p: 'Běijīng', m: 'Beijing', tags: ['ES1'], pos: 'Noun', topic: 'Places' },
    { c: '我', p: 'wǒ', m: 'I / me', tags: ['ES1'], pos: 'Pronoun', topic: 'Other' },
    { c: '去', p: 'qù', m: 'to go', tags: ['ES1'], pos: 'Verb', topic: 'Travel' },
  ];

  it('tokenizes Chinese paragraphs with Forward Maximum Matching and punctuation separation', () => {
    const idx = buildVocabIndex(miniPool);
    const tokens = tokenizeChineseParagraph(
      '你好！我去北京。',
      idx,
      new Set(['北京']),
      (w) => (w.c === '你好' ? 'known' : 'new'),
      't0',
      SAMPLE_CHARS,
      SAMPLE_COMPS,
    );
    const words = tokens.filter((t) => t.type === 'word');
    assert.deepEqual(words.map((w) => w.text), ['你好', '我', '去', '北京']);
    assert.equal(words[0].status, 'known');
    assert.equal(words[3].isChapterWord, true);
    assert.equal(countCjkChars('你好！我去北京。'), 6);
  });

  it('computes article coverage and extracts concrete wiki topic chips', () => {
    const idx = buildVocabIndex(miniPool);
    const cov = computeArticleCoverage(
      ['你好！我去北京。'],
      idx,
      new Set(['北京']),
      (w) => (w.c === '你好' ? 'known' : w.c === '北京' ? 'learning' : 'new'),
    );
    assert.equal(cov.totalWords, 4);
    assert.equal(cov.knownWords, 1);
    assert.equal(cov.learningWords, 1);
    assert.equal(cov.knownPct, 25);
    assert.equal(cov.chapterMatches.length, 1);

    const topics = extractWikiTopics(miniPool);
    assert.ok(topics.includes('北京'));
  });

  it('provides valid bilingual offline graded articles across ES1, ES2, and HSK 1–4', () => {
    assert.ok(GRADED_OFFLINE_ARTICLES.length >= 30, `expected >=30 articles, got ${GRADED_OFFLINE_ARTICLES.length}`);
    const ids = new Set();
    const groups = new Set();
    for (const a of GRADED_OFFLINE_ARTICLES) {
      assert.equal(ids.has(a.id), false, `duplicate article id ${a.id}`);
      ids.add(a.id);
      groups.add(a.deckGroup);
      assert.ok(a.chineseTitle && a.englishTitle, `${a.id} missing titles`);
      assert.equal(a.paragraphs.length, a.translations.length, `${a.id} paragraph/translation mismatch`);
      assert.ok(a.charCount >= 40, `${a.id} charCount too small: ${a.charCount}`);
    }
    ['ES1', 'ES2', 'HSK1', 'HSK2', 'HSK3'].forEach((g) => {
      assert.ok(groups.has(g), `missing deckGroup ${g}`);
    });
  });
});
