import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  pickMandarinVoice, splitSpeechChunks, splitSpeechSegments, splitSpeechSentences,
  buildCharTimings, speak, speakSegments, stopSpeech,
} from '../js/speech.js';

const origSynth = globalThis.speechSynthesis;
const origUtter = globalThis.SpeechSynthesisUtterance;

afterEach(() => {
  stopSpeech();
  globalThis.speechSynthesis = origSynth;
  globalThis.SpeechSynthesisUtterance = origUtter;
});

describe('Mandarin speech voice selection', () => {
  it('prefers natural local zh-CN voice (Tingting) over novelty, remote, and zh-TW/zh-HK voices', () => {
    const voices = [
      { name: 'Samantha', lang: 'en-US', localService: true },
      { name: 'Eddy (Chinese (China mainland))', lang: 'zh-CN', localService: true },
      { name: 'Flo (Chinese (China mainland))', lang: 'zh-CN', localService: true },
      { name: 'Sinji', lang: 'zh_HK', localService: true },
      { name: 'Meijia', lang: 'zh_TW', localService: true },
      { name: 'Google 普通话', lang: 'zh-CN', localService: false },
      { name: 'Tingting', lang: 'zh_CN', localService: true },
    ];
    assert.equal(pickMandarinVoice(voices).name, 'Tingting');
  });

  it('respects excludeNames to fall back when a preferred voice fails', () => {
    const voices = [
      { name: 'Tingting', lang: 'zh_CN', localService: true },
      { name: 'Google 普通话', lang: 'zh-CN', localService: false },
      { name: 'Meijia', lang: 'zh_TW', localService: true },
    ];
    assert.equal(pickMandarinVoice(voices, new Set(['Tingting'])).name, 'Google 普通话');
    assert.equal(pickMandarinVoice(voices, new Set(['Tingting', 'Google 普通话'])).name, 'Meijia');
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

describe('splitSpeechChunks', () => {
  it('keeps short phrases as a single chunk', () => {
    assert.deepEqual(splitSpeechChunks('你好，很高兴认识你。', 60), ['你好，很高兴认识你。']);
  });

  it('splits long multi-sentence articles into chunks <= maxLen without losing text', () => {
    const article = '今天是我的生日，我和好朋友一起去公园玩。我们中午在公园旁边的小饭馆吃了饺子和面条，非常好吃。下午我们去书店买了一本中文书，还喝了奶茶。晚上回家的时候，妈妈给我做了一个大蛋糕，我非常开心！';
    const chunks = splitSpeechChunks(article, 40);
    assert.ok(chunks.length >= 3, `expected >= 3 chunks, got ${chunks.length}`);
    for (const c of chunks) {
      assert.ok(c.length <= 40, `chunk exceeded 40 chars: ${c.length}`);
    }
    assert.equal(chunks.join(''), article);
  });
});

describe('speak() chunking, retry fallback, and stopSpeech()', () => {
  it('plays multi-chunk text sequentially and invokes onEnd once at completion', () => {
    const spoken = [];
    class FakeUtterance {
      constructor(text){ this.text = text; }
    }
    globalThis.SpeechSynthesisUtterance = FakeUtterance;
    globalThis.speechSynthesis = {
      speaking: false,
      pending: false,
      paused: false,
      getVoices: () => [{ name: 'Tingting', lang: 'zh-CN', localService: true }],
      cancel: () => {},
      resume: () => {},
      speak: (u) => {
        spoken.push(u.text);
        if (u.onstart) u.onstart();
        if (u.onend) u.onend();
      },
    };

    let ended = 0;
    speak('第一句话很长很长。第二句话也很长很长。第三句话结束啦。', {
      maxChunkLen: 15,
      watchdogMs: 0,
      pollMs: 0,
      chunkGapMs: 0,
      onEnd: () => { ended++; },
    });
    assert.ok(spoken.length >= 2);
    assert.equal(ended, 1);
  });

  it('retries with fallback / OS default voice when the primary voice emits synthesis-failed', async () => {
    const attempts = [];
    class FakeUtterance {
      constructor(text){ this.text = text; }
    }
    globalThis.SpeechSynthesisUtterance = FakeUtterance;
    globalThis.speechSynthesis = {
      speaking: false,
      pending: false,
      paused: false,
      getVoices: () => [
        { name: 'BrokenVoice', lang: 'zh-CN', localService: true },
      ],
      cancel: () => {},
      resume: () => {},
      speak: (u) => {
        attempts.push(u.voice ? u.voice.name : null);
        if (u.voice && u.voice.name === 'BrokenVoice') {
          if (u.onerror) u.onerror({ error: 'synthesis-failed' });
        } else {
          if (u.onstart) u.onstart();
          if (u.onend) u.onend();
        }
      },
    };

    let ended = 0;
    let err = null;
    await new Promise((resolve) => {
      speak('你好', {
        watchdogMs: 0,
        pollMs: 0,
        onError: (r) => { err = r; },
        onEnd: () => { ended++; resolve(); },
      });
    });
    assert.deepEqual(attempts, ['BrokenVoice', null]);
    assert.equal(err, null);
    assert.equal(ended, 1);
  });

  it('detects completion and fires onEnd even when the browser drops u.onend after speaking', async () => {
    class FakeUtterance {
      constructor(text){ this.text = text; }
    }
    globalThis.SpeechSynthesisUtterance = FakeUtterance;
    const synth = {
      speaking: false,
      pending: false,
      paused: false,
      getVoices: () => [{ name: 'Tingting', lang: 'zh-CN', localService: true }],
      cancel: () => { synth.speaking = false; },
      resume: () => {},
      speak: (u) => {
        synth.speaking = true;
        if (u.onstart) u.onstart();
        // Browser stops speaking after 25ms but drops u.onend!
        setTimeout(() => { synth.speaking = false; }, 25);
      },
    };
    globalThis.speechSynthesis = synth;

    let ended = 0;
    await new Promise((resolve) => {
      speak('你好世界', {
        pollMs: 20,
        watchdogMs: 200,
        onEnd: () => { ended++; resolve(); },
      });
    });
    assert.equal(ended, 1);
  });

  it('splitSpeechSentences keeps individual sentences separate with exact start/end offsets', () => {
    const raw = '你好！今天是十月八号，是我的生日。明天是星期六。';
    const sents = splitSpeechSentences(raw, 60);
    assert.deepEqual(sents.map((s) => s.text), ['你好！', '今天是十月八号，是我的生日。', '明天是星期六。']);
    for (const s of sents) {
      assert.equal(raw.slice(s.start, s.end), s.text);
    }
    const merged = splitSpeechSegments(raw, 20);
    assert.equal(merged.map((s) => s.text).join(''), raw);
  });

  it('speakSegments emits onSegmentStart and onCharProgress via native onboundary', () => {
    class FakeUtterance {
      constructor(text){ this.text = text; }
    }
    globalThis.SpeechSynthesisUtterance = FakeUtterance;
    globalThis.speechSynthesis = {
      speaking: false,
      pending: false,
      paused: false,
      getVoices: () => [{ name: 'Tingting', lang: 'zh-CN', localService: true }],
      cancel: () => {},
      resume: () => {},
      speak: (u) => {
        if (u.onstart) u.onstart();
        if (u.onboundary) {
          u.onboundary({ charIndex: 0, charLength: 2 });
          u.onboundary({ charIndex: 2, charLength: 2 });
        }
        if (u.onend) u.onend();
      },
    };

    const hits = [];
    let ended = 0;
    speakSegments([{ text: '你好朋友', meta: { blockId: 'p-0', start: 0, end: 4 } }], {
      pollMs: 0,
      watchdogMs: 0,
      progressTickMs: 0,
      onCharProgress: (_i, offset, len, seg) => hits.push({ block: seg.meta.blockId, offset, len }),
      onEnd: () => { ended++; },
    });
    assert.deepEqual(hits, [
      { block: 'p-0', offset: 0, len: 2 },
      { block: 'p-0', offset: 2, len: 2 },
    ]);
    assert.equal(ended, 1);
    assert.equal(buildCharTimings('你好，世界。', 1).starts.length, 6);
  });
});
