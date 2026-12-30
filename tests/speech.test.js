import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pickMandarinVoice } from '../js/speech.js';

describe('Mandarin speech voice selection', () => {
  it('prefers local zh-CN voice (e.g. Tingting) over remote and zh-TW/zh-HK voices', () => {
    const voices = [
      { name: 'Samantha', lang: 'en-US', localService: true },
      { name: 'Sinji', lang: 'zh_HK', localService: true },
      { name: 'Meijia', lang: 'zh_TW', localService: true },
      { name: 'Google 普通话', lang: 'zh-CN', localService: false },
      { name: 'Tingting', lang: 'zh_CN', localService: true },
    ];
    assert.equal(pickMandarinVoice(voices).name, 'Tingting');
  });

  it('falls back gracefully to remote zh-CN, then zh-TW, then any zh voice', () => {
    assert.equal(
      pickMandarinVoice([
        { name: 'Meijia', lang: 'zh-TW', localService: true },
        { name: 'Google 普通话', lang: 'zh-CN', localService: false },
      ]).name,
      'Google 普通话',
    );
    assert.equal(
      pickMandarinVoice([
        { name: 'Sinji', lang: 'zh-HK', localService: true },
        { name: 'Meijia', lang: 'zh-TW', localService: true },
      ]).name,
      'Meijia',
    );
    assert.equal(pickMandarinVoice([{ name: 'Samantha', lang: 'en-US', localService: true }]), null);
  });
});
