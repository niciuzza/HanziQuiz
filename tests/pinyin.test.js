import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fixToneCase, detone, isValidSyllable, greedySyllables, spacedPinyin, syllableCount } from '../js/pinyin.js';

describe('pinyin helpers', () => {
  it('lowercases stray uppercase tone letters after the first character', () => {
    assert.equal(fixToneCase('Ān'), 'Ān');
    assert.equal(fixToneCase('nǐHǍO'), 'nǐHǎO');
  });

  it('strips tone marks and maps ü to v', () => {
    assert.equal(detone('diànhuà'), 'dianhua');
    assert.equal(detone('nǚ\'ér'), "nv'er");
    assert.equal(detone('Lǜ'), 'lv');
  });

  it('recognizes valid pinyin syllables including specials', () => {
    assert.equal(isValidSyllable('zhōng'), true);
    assert.equal(isValidSyllable('yuán'), true);
    assert.equal(isValidSyllable('ér'), true);
    assert.equal(isValidSyllable('xyz'), false);
  });

  it('splits merged pinyin into one syllable per character and respects apostrophes', () => {
    assert.equal(spacedPinyin('diànhuà'), 'diàn huà');
    assert.equal(spacedPinyin('xīngqītiān'), 'xīng qī tiān');
    assert.equal(spacedPinyin("nǚ'ér"), 'nǚ ér');
    assert.deepEqual(greedySyllables('péngyou'), ['péng', 'you']);
  });

  it('counts syllables across space-separated tokens', () => {
    assert.equal(syllableCount('diànhuà'), 2);
    assert.equal(syllableCount('bù hǎo yìsi'), 4);
  });
});
