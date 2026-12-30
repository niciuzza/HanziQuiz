import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildBackupPayload, validateBackupPayload, normalizeImportedWords } from '../js/backup.js';

describe('JSON backup helpers', () => {
  it('builds a versioned payload that passes validation', () => {
    const payload = buildBackupPayload({
      build: '140',
      words: [{ c: '测试', p: 'cèshì', m: 'test', tags: ['Custom'] }],
      statsMap: { '你好::hello': { correct: 2, wrong: 0, dontknow: 0 } },
      srsMap: { '你好::hello': { intervalIndex: 1, nextReviewAt: 123456, lastRatedAt: 100000 } },
      chapterProgress: { ES1: 4 },
      activityMap: { '2026-12-30': 14 },
      settings: { theme: 'dark', palette: 'pastel' },
    }, new Date('2026-12-30T12:00:00.000Z'));

    assert.equal(payload.app, 'HanZi Quiz');
    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.exportedAt, '2026-12-30T12:00:00.000Z');
    assert.deepEqual(payload.activityMap, { '2026-12-30': 14 });
    assert.deepEqual(validateBackupPayload(payload), { ok: true });
  });

  it('rejects non-objects, unrelated JSON, and malformed fields', () => {
    assert.equal(validateBackupPayload(null).ok, false);
    assert.equal(validateBackupPayload([]).ok, false);
    assert.equal(validateBackupPayload({ hello: 'world' }).ok, false);
    assert.equal(validateBackupPayload({ words: 'bad' }).ok, false);
    assert.equal(validateBackupPayload({ words: [{ c: '好' }] }).ok, false);
    assert.equal(validateBackupPayload({ statsMap: [] }).ok, false);
    assert.equal(validateBackupPayload({ srsMap: 'bad' }).ok, false);
    assert.equal(validateBackupPayload({ chapterProgress: null }).ok, false);
    assert.equal(validateBackupPayload({ activityMap: [] }).ok, false);
  });

  it('normalizes imported custom words and defaults empty tags to untagged', () => {
    const normalized = normalizeImportedWords([
      { c: '谢谢', p: 'xièxie', m: 'thanks', tags: [] },
      { c: '再见', p: 'zàijiàn', m: 'bye', tags: ['MyList'], topic: 'Greetings & Phrases', pos: 'Verb' },
    ]);
    assert.deepEqual(normalized[0].tags, ['untagged']);
    assert.equal(normalized[0].topic, undefined);
    assert.deepEqual(normalized[1].tags, ['MyList']);
    assert.equal(normalized[1].topic, 'Greetings & Phrases');
  });
});
