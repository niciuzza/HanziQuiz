import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  charPieces, componentRoleIn, componentRoleMap,
  hasComponentFamily, wordsWithComponent,
} from '../js/composition.js';

const SAMPLE_CHARS = {
  妈: { d: '⿰女马', t: 'p', s: '女', f: '马' },
  好: { d: '⿰女子', t: 'i', h: 'woman and child' },
  怕: { d: '⿰忄白', t: 'p', s: '忄', f: '白' },
  拍: { d: '⿰扌白', t: 'p', s: '扌', f: '白' },
  百: { d: '⿱一白', t: 'p', s: '一', f: '白' },
  白: { d: '白', t: 'g', h: 'white' },
  马: { d: '？一', t: 'g', h: 'horse' },
};

describe('character composition helpers', () => {
  it('extracts component pieces while stripping IDS operators, ？, and self-references', () => {
    assert.deepEqual(charPieces('妈', SAMPLE_CHARS), ['女', '马']);
    assert.deepEqual(charPieces('马', SAMPLE_CHARS), ['一']);
    assert.deepEqual(charPieces('白', SAMPLE_CHARS), []);
    assert.deepEqual(charPieces('未知', SAMPLE_CHARS), []);
  });

  it('classifies component roles into meaning, sound, and contains', () => {
    assert.equal(componentRoleIn('女', '妈', SAMPLE_CHARS), 'meaning');
    assert.equal(componentRoleIn('马', '妈', SAMPLE_CHARS), 'sound');
    assert.equal(componentRoleIn('女', '好', SAMPLE_CHARS), 'contains');

    const whiteRoles = componentRoleMap('白', SAMPLE_CHARS);
    assert.deepEqual(whiteRoles.sound.sort(), ['怕', '拍', '百'].sort());
    assert.deepEqual(whiteRoles.meaning, []);
    assert.deepEqual(whiteRoles.contains, []);
  });

  it('detects component families (min 2 chars) and filters matching words', () => {
    assert.equal(hasComponentFamily('女', SAMPLE_CHARS), true);
    assert.equal(hasComponentFamily('白', SAMPLE_CHARS), true);
    assert.equal(hasComponentFamily('子', SAMPLE_CHARS), false);

    const pool = [
      { c: '妈妈', p: 'māma', m: 'mom' },
      { c: '你好', p: 'nǐhǎo', m: 'hello' },
      { c: '白色', p: 'báisè', m: 'white' },
      { c: '害怕', p: 'hàipà', m: 'afraid' },
    ];
    assert.deepEqual(
      wordsWithComponent('白', pool, SAMPLE_CHARS).map((w) => w.c),
      ['白色', '害怕'],
    );
  });
});
