import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeHTML, statKey, rollRoundKeys, clusterSenses,
  pickDistractors, weightedPick, migrateStatsAndSrs,
} from '../js/quiz-logic.js';

describe('quiz logic', () => {
  it('escapes HTML special characters safely', () => {
    assert.equal(
      escapeHTML(`<img src="x" onerror='alert(1)'> & ok`),
      '&lt;img src=&quot;x&quot; onerror=&#39;alert(1)&#39;&gt; &amp; ok'
    );
    assert.equal(escapeHTML(null), '');
  });

  it('clusters same-pinyin or same-meaning entries together while separating true polyphones', () => {
    const dadi = [
      { c: '弟弟', p: 'dìdi', m: 'younger brother' },
      { c: '弟弟', p: 'dì(di)', m: 'younger brother; little brother' },
    ];
    assert.equal(clusterSenses(dadi).length, 1);

    const haiHuan = [
      { c: '还', p: 'hái', m: 'still; also' },
      { c: '还', p: 'huán', m: 'to return (something)' },
    ];
    assert.equal(clusterSenses(haiHuan).length, 2);
  });

  it('rollRoundKeys prioritizes unmastered words first and tops up from mastered words', () => {
    const pool = [
      { c: '一', m: 'one', correct: 0 },
      { c: '二', m: 'two', correct: 0 },
      { c: '三', m: 'three', correct: 2 },
      { c: '四', m: 'four', correct: 1 },
      { c: '五', m: 'five', correct: 3 },
    ];
    const keys = rollRoundKeys(pool, 4, () => 0);
    assert.equal(keys.length, 4);
    assert.ok(keys.includes(statKey('一', 'one')));
    assert.ok(keys.includes(statKey('二', 'two')));

    // When all words are already mastered, rolling a round still yields full round size
    const allMastered = pool.map(w => ({ ...w, correct: 1 }));
    assert.equal(rollRoundKeys(allMastered, 3, () => 0).length, 3);
  });

  it('pickDistractors prefers distinctive look-alikes when lookAlikeChoices is enabled', () => {
    const target = { c: '妈', p: 'mā', m: 'mom', topic: 'Family & People', pos: 'Noun' };
    const lookAlike = { c: '马', p: 'mǎ', m: 'horse', topic: 'Nature & Weather', pos: 'Noun' };
    const commonRadical = { c: '姐', p: 'jiě', m: 'older sister', topic: 'Family & People', pos: 'Noun' };
    const unrelated = { c: '大', p: 'dà', m: 'big', topic: 'Other', pos: 'Adjective' };
    const comps = new Map([
      ['妈', new Map([['女', 40], ['马', 5]])],
      ['马', new Map([['马', 5]])],
      ['姐', new Map([['女', 40], ['且', 3]])],
      ['大', new Map([['大', 20]])],
    ]);
    const picked = pickDistractors([target, lookAlike, commonRadical, unrelated], target, 1, {
      lookAlikeChoices: true,
      getWordComponents: (w) => comps.get(w.c) || new Map(),
      rand: () => 0,
    });
    assert.equal(picked.length, 1);
    assert.equal(picked[0].c, '马');
  });

  it('pickDistractors excludes exact homophones when avoidHomophones is enabled (Listening Quiz)', () => {
    const target = { c: '在', p: 'zài', m: 'at / in' };
    const homophone = { c: '再', p: 'zài', m: 'again' };
    const diffTone = { c: '仔', p: 'zǎi', m: 'young animal' };
    const other1 = { c: '来', p: 'lái', m: 'come' };
    const other2 = { c: '去', p: 'qù', m: 'go' };
    const picked = pickDistractors([target, homophone, diffTone, other1, other2], target, 3, {
      avoidHomophones: true,
      rand: () => 0,
    });
    assert.equal(picked.length, 3);
    assert.equal(picked.some((w) => w.c === '再'), false);
    assert.equal(picked.some((w) => w.c === '仔'), true);
  });

  it('weightedPick returns a valid word and handles single-element pools', () => {
    const only = { c: '好', m: 'good', correct: 0, wrong: 0, dontknow: 0 };
    assert.equal(weightedPick([only], null, () => 0.5), only);
  });

  it('migrateStatsAndSrs merges old renamed keys into new keys idempotently', () => {
    const stats = {
      '称1::to call, to address': { correct: 2, wrong: 1, dontknow: 0, writeCorrect: 1, writeWrong: 0 },
      '称::to call, to address': { correct: 1, wrong: 0, dontknow: 0, writeCorrect: 0, writeWrong: 1 },
    };
    const srs = {
      '称1::to call, to address': { intervalIndex: 3, nextReviewAt: 500, lastRatedAt: 200 },
    };
    const res1 = migrateStatsAndSrs(stats, srs);
    assert.deepEqual(res1, { statsChanged: true, srsChanged: true });
    assert.equal(stats['称1::to call, to address'], undefined);
    assert.deepEqual(stats['称::to call, to address'], { correct: 3, wrong: 1, dontknow: 0, writeCorrect: 1, writeWrong: 1 });
    assert.equal(srs['称::to call, to address'].intervalIndex, 3);

    // Second run is a no-op
    assert.deepEqual(migrateStatsAndSrs(stats, srs), { statsChanged: false, srsChanged: false });
  });
});
