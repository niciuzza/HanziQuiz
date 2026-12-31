import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeStatsMaps,
  mergeNumericMaxMaps,
  mergeSrsMaps,
  mergeCustomWords,
  mergeSyncPayloads,
  stripUndefined,
} from '../js/sync-merge.js';

describe('Cloud Sync Smart Merge helpers', () => {
  it('merges statsMap and activityMap monotonically using Math.max', () => {
    const stats = mergeStatsMaps(
      { '你好::hello': { correct: 3, wrong: 1, dontknow: 0, writeCorrect: 2, writeWrong: 0 } },
      {
        '你好::hello': { correct: 2, wrong: 2, dontknow: 1, writeCorrect: 1, writeWrong: 1 },
        '谢谢::thanks': { correct: 5, wrong: 0, dontknow: 0, writeCorrect: 0, writeWrong: 0 },
      },
    );
    assert.deepEqual(stats['你好::hello'], { correct: 3, wrong: 2, dontknow: 1, writeCorrect: 2, writeWrong: 1 });
    assert.equal(stats['谢谢::thanks'].correct, 5);

    const act = mergeNumericMaxMaps({ '2026-12-30': 12, '2026-12-31': 5 }, { '2026-12-30': 8, '2026-12-31': 19 });
    assert.deepEqual(act, { '2026-12-30': 12, '2026-12-31': 19 });
  });

  it('picks the most recently reviewed SRS record per word', () => {
    const srs = mergeSrsMaps(
      { '爱::love': { intervalIndex: 1, lastReviewedAt: 1000, nextReviewAt: 2000 } },
      { '爱::love': { intervalIndex: 3, lastReviewedAt: 5000, nextReviewAt: 9000 } },
    );
    assert.equal(srs['爱::love'].intervalIndex, 3);
    assert.equal(srs['爱::love'].lastReviewedAt, 5000);
  });

  it('deduplicates custom words and unions tags cleanly', () => {
    const words = mergeCustomWords(
      [{ c: '奶茶', p: 'nǎi chá', m: 'milk tea', tags: ['food'] }],
      [
        { c: '奶茶', p: 'nǎi chá', m: 'milk tea', tags: ['untagged'], topic: 'Food' },
        { c: '咖啡', p: 'kā fēi', m: 'coffee', tags: ['drink'] },
      ],
    );
    assert.equal(words.length, 2);
    const tea = words.find((w) => w.c === '奶茶');
    assert.deepEqual(tea.tags, ['food']);
    assert.equal(tea.topic, 'Food');
  });

  it('merges full local and remote sync payloads while stripping undefined values for Firestore', () => {
    const local = {
      updatedAt: 2000,
      build: '172',
      words: [{ c: '奶茶', p: 'nǎi chá', m: 'milk tea', tags: ['custom'], topic: undefined }],
      statsMap: { '一::one': { correct: 4, wrong: 0, dontknow: 0, writeCorrect: 0, writeWrong: 0 } },
      srsMap: {},
      chapterProgress: { ES1: 5 },
      activityMap: { '2026-12-31': 10 },
      statusMap: { '一::one': 'known' },
      notesMap: { '一::one': 'ขีดเดียว' },
      knownComponents: ['口'],
      savedArticles: [{ id: 'a1', chineseTitle: '测试', savedAt: 100 }],
      settings: { meaningLang: 'th', dailyGoal: 20 },
    };
    const remote = {
      updatedAt: 1000,
      build: '171',
      words: [],
      statsMap: { '二::two': { correct: 2, wrong: 1, dontknow: 0, writeCorrect: 0, writeWrong: 0 } },
      srsMap: { '二::two': { intervalIndex: 1, lastReviewedAt: 900, nextReviewAt: 1900 } },
      chapterProgress: { ES1: 3, ES2: 2 },
      activityMap: { '2026-12-30': 15 },
      statusMap: { '二::two': 'learning', '一::one': 'learning' },
      notesMap: { '二::two': 'สองขีด' },
      knownComponents: ['女'],
      savedArticles: [{ id: 'a2', chineseTitle: '文章', savedAt: 200 }],
      settings: { meaningLang: 'en', dailyGoal: 30 },
    };

    const merged = mergeSyncPayloads(local, remote, 3000);
    assert.equal(merged.updatedAt, 3000);
    assert.equal(merged.statsMap['一::one'].correct, 4);
    assert.equal(merged.statsMap['二::two'].correct, 2);
    assert.deepEqual(merged.chapterProgress, { ES1: 5, ES2: 2 });
    assert.equal(merged.statusMap['一::one'], 'known'); // local was newer
    assert.equal(merged.statusMap['二::two'], 'learning');
    assert.equal(merged.notesMap['一::one'], 'ขีดเดียว');
    assert.equal(merged.notesMap['二::two'], 'สองขีด');
    assert.deepEqual(merged.knownComponents.sort(), ['口', '女'].sort());
    assert.equal(merged.savedArticles.length, 2);
    assert.equal(merged.settings.meaningLang, 'th');
    assert.equal('topic' in merged.words[0], false);
    assert.deepEqual(stripUndefined({ a: 1, b: undefined }), { a: 1 });
  });
});
