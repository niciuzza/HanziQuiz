// Reliable Mandarin Web Speech API wrapper:
// - Avoids macOS novelty voices (Eddy/Flo/Grandma/etc.) in favor of natural Mandarin voices
// - Splits long passages (e.g., Reader articles) into short sentence chunks to avoid Chromium's
//   15-second silent-drop / stuck-engine bug
// - Retries automatically with fallback voice or OS default zh-CN on error or silent swallow
// - Exports stopSpeech() and diagnostic helpers so UI never gets stuck or fails silently

const NOVELTY_VOICES = new Set([
  'albert', 'bad news', 'bahh', 'bells', 'boing', 'bubbles', 'cellos',
  'eddy', 'flo', 'good news', 'grandma', 'grandpa', 'jester', 'organ',
  'reed', 'rocko', 'sandy', 'shelley', 'superstar', 'trinoids',
  'whisper', 'wobble', 'zarvox',
]);

function normLang(lang){
  return String(lang || '').toLowerCase().replace(/_/g, '-');
}

function isNoveltyVoice(voice){
  const name = String((voice && voice.name) || '').toLowerCase().trim();
  if (!name) return false;
  const base = name.split('(')[0].trim();
  return NOVELTY_VOICES.has(base);
}

// Picks the best available Mandarin voice, optionally excluding previously failed voice names:
// 1. Natural local zh-CN / zh-hans voice (e.g. macOS/iOS Tingting — offline, zero latency)
// 2. Natural remote zh-CN / zh-hans voice (e.g. Google 普通话, Microsoft Xiaoxiao)
// 3. Natural local zh-TW / zh-hant voice (e.g. Meijia)
// 4. Natural remote zh-TW / zh-hant voice
// 5. Any remaining natural zh* voice
// 6. Fallback to novelty zh* voice only if no natural voice exists
export function pickMandarinVoice(voices, excludeNames = null){
  if (!Array.isArray(voices) || voices.length === 0) return null;
  const excluded = excludeNames instanceof Set ? excludeNames : new Set(excludeNames || []);
  const zh = voices.filter((v) => v && normLang(v.lang).startsWith('zh') && !excluded.has(v.name));
  if (zh.length === 0) return null;

  const natural = zh.filter((v) => !isNoveltyVoice(v));
  const pool = natural.length > 0 ? natural : zh;

  const isMainland = (v) => {
    const l = normLang(v.lang);
    return l === 'zh-cn' || l.startsWith('zh-hans');
  };
  const isTaiwan = (v) => {
    const l = normLang(v.lang);
    return l === 'zh-tw' || l.startsWith('zh-hant');
  };

  return pool.find((v) => isMainland(v) && v.localService)
    || pool.find(isMainland)
    || pool.find((v) => isTaiwan(v) && v.localService)
    || pool.find(isTaiwan)
    || pool[0];
}

// Splits long text into <= maxLen sentence chunks so Chromium/macOS never hits the
// ~15-second utterance drop bug during full-article Reader playback.
export function splitSpeechChunks(text, maxLen = 60){
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const rawSentences = (clean.match(/[^。！？!?；;\n]+[。！？!?；;\n]*/g) || [clean])
    .map((s) => s.trim())
    .filter(Boolean);

  const pieces = [];
  for (const s of rawSentences) {
    if (s.length <= maxLen) {
      pieces.push(s);
    } else {
      const clauses = (s.match(/[^，,、：:]+[，,、：:]*/g) || [s]).map((c) => c.trim()).filter(Boolean);
      let buf = '';
      for (const c of clauses) {
        if (buf && (buf.length + c.length) > maxLen) {
          pieces.push(buf);
          buf = c;
        } else {
          buf += c;
        }
        while (buf.length > maxLen) {
          pieces.push(buf.slice(0, maxLen));
          buf = buf.slice(maxLen);
        }
      }
      if (buf) pieces.push(buf);
    }
  }

  // Merge adjacent very short fragments back up to maxLen for smooth prosody
  const merged = [];
  for (const p of pieces) {
    if (merged.length && (merged[merged.length - 1].length + p.length) <= maxLen) {
      merged[merged.length - 1] += p;
    } else {
      merged.push(p);
    }
  }
  return merged;
}

const failedVoiceNames = new Set();
let voicesBound = false;
let activeUtterance = null;
let pendingSpeakTimer = null;
let watchdogTimer = null;
let speakSeq = 0;
let lastSpeechError = null;
let speechIssueListener = null;
let voicesChangedListeners = [];

function getSynth(){
  if (typeof globalThis === 'undefined') return null;
  return globalThis.speechSynthesis || null;
}

function getUtteranceCtor(){
  if (typeof globalThis === 'undefined') return null;
  return globalThis.SpeechSynthesisUtterance || null;
}

function getVoicesSafe(){
  const synth = getSynth();
  if (!synth || typeof synth.getVoices !== 'function') return [];
  try {
    return synth.getVoices() || [];
  } catch (e) {
    return [];
  }
}

export function getSpeechStatus(){
  const synth = getSynth();
  const Utterance = getUtteranceCtor();
  const supported = Boolean(synth && Utterance);
  const voices = supported ? getVoicesSafe() : [];
  const zhVoices = voices.filter((v) => v && normLang(v.lang).startsWith('zh'));
  const picked = pickMandarinVoice(voices, failedVoiceNames);
  return {
    supported,
    totalVoiceCount: voices.length,
    zhVoiceCount: zhVoices.length,
    voiceName: picked ? picked.name : null,
    voiceLang: picked ? picked.lang : null,
    lastError: lastSpeechError,
  };
}

export function onSpeechIssue(listener){
  speechIssueListener = typeof listener === 'function' ? listener : null;
}

export function onVoicesUpdated(listener){
  if (typeof listener === 'function') voicesChangedListeners.push(listener);
}

function notifyVoicesUpdated(){
  voicesChangedListeners.forEach((fn) => {
    try { fn(getSpeechStatus()); } catch (e) {}
  });
}

function notifySpeechIssue(reason){
  lastSpeechError = reason;
  if (typeof speechIssueListener === 'function') {
    try { speechIssueListener(reason, getSpeechStatus()); } catch (e) {}
  }
}

export function initSpeech(){
  const synth = getSynth();
  if (!synth) return;
  getVoicesSafe();
  try {
    if (!voicesBound && typeof synth.addEventListener === 'function') {
      voicesBound = true;
      synth.addEventListener('voiceschanged', () => {
        failedVoiceNames.clear();
        notifyVoicesUpdated();
      });
    }
  } catch (e) {}
}

export function stopSpeech(){
  speakSeq++;
  clearTimeout(pendingSpeakTimer);
  pendingSpeakTimer = null;
  clearTimeout(watchdogTimer);
  watchdogTimer = null;
  activeUtterance = null;
  const synth = getSynth();
  if (!synth) return;
  try {
    synth.cancel();
  } catch (e) {}
}

export function speak(text, options = {}){
  const chunks = splitSpeechChunks(text, typeof options.maxChunkLen === 'number' ? options.maxChunkLen : 60);
  if (chunks.length === 0) {
    if (typeof options.onEnd === 'function') options.onEnd();
    return;
  }

  const synth = getSynth();
  const Utterance = getUtteranceCtor();
  if (!synth || !Utterance) {
    notifySpeechIssue('unsupported');
    if (typeof options.onError === 'function') options.onError('unsupported');
    if (typeof options.onEnd === 'function') options.onEnd();
    return;
  }

  const seq = ++speakSeq;
  clearTimeout(pendingSpeakTimer);
  pendingSpeakTimer = null;
  clearTimeout(watchdogTimer);
  watchdogTimer = null;
  activeUtterance = null;

  const rate = typeof options.rate === 'number' ? options.rate : 0.85;
  let chunkIndex = 0;

  const finishAll = (errReason = null) => {
    if (seq !== speakSeq) return;
    clearTimeout(watchdogTimer);
    watchdogTimer = null;
    activeUtterance = null;
    if (errReason) {
      notifySpeechIssue(errReason);
      if (typeof options.onError === 'function') options.onError(errReason);
    } else {
      lastSpeechError = null;
    }
    if (typeof options.onEnd === 'function') options.onEnd();
  };

  const speakChunk = (attempt = 0) => {
    if (seq !== speakSeq) return;
    if (chunkIndex >= chunks.length) {
      finishAll(null);
      return;
    }

    const chunkText = chunks[chunkIndex];
    const voices = getVoicesSafe();
    // Attempt 0: best available Mandarin voice
    // Attempt 1: next Mandarin voice (after excluding failed voice) or OS default (voice = null)
    // Attempt 2: force OS default zh-CN (voice = null)
    const voice = attempt < 2 ? pickMandarinVoice(voices, failedVoiceNames) : null;

    const u = new Utterance(chunkText);
    u.lang = (voice && voice.lang) || 'zh-CN';
    if (voice) u.voice = voice;
    u.rate = rate;
    u.pitch = 1;
    u.volume = 1;

    let started = false;
    let settled = false;
    activeUtterance = u;

    const retryOrFail = (reason) => {
      if (settled || seq !== speakSeq) return;
      settled = true;
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
      if (voice && voice.name) failedVoiceNames.add(voice.name);

      // Retry with fallback voice / OS default zh-CN before giving up
      if (attempt < 2) {
        try { synth.cancel(); } catch (e) {}
        pendingSpeakTimer = setTimeout(() => speakChunk(attempt + 1), 100);
        return;
      }
      finishAll(reason || 'synthesis-failed');
    };

    u.onstart = () => {
      if (seq !== speakSeq) return;
      started = true;
      lastSpeechError = null;
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
      if (chunkIndex === 0 && typeof options.onStart === 'function') {
        options.onStart();
      }
    };

    u.onend = () => {
      if (settled || seq !== speakSeq) return;
      settled = true;
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
      if (activeUtterance === u) activeUtterance = null;
      chunkIndex++;
      if (chunkIndex < chunks.length) {
        speakChunk(0);
      } else {
        finishAll(null);
      }
    };

    u.onerror = (ev) => {
      if (settled || seq !== speakSeq) return;
      const errCode = (ev && ev.error) || 'synthesis-failed';
      // Normal cancellation caused by starting a new utterance or pressing Stop
      if (errCode === 'canceled' || errCode === 'interrupted') {
        settled = true;
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
        return;
      }
      retryOrFail(errCode);
    };

    const launch = () => {
      if (seq !== speakSeq) return;
      try {
        if (synth.paused) synth.resume();
        synth.speak(u);
        // Silent-swallow watchdog (catches macOS Chrome bug where speak() drops silently
        // without emitting onstart or onerror)
        const timeoutMs = typeof options.watchdogMs === 'number' ? options.watchdogMs : 1200;
        if (timeoutMs > 0) {
          clearTimeout(watchdogTimer);
          watchdogTimer = setTimeout(() => {
            if (seq !== speakSeq || started || settled) return;
            if (!synth.speaking && !synth.pending) {
              retryOrFail('silent-drop');
            }
          }, timeoutMs);
        }
      } catch (e) {
        retryOrFail('exception');
      }
    };

    // On macOS Chrome, cancel() + speak() in the same tick can swallow the new utterance.
    // Only cancel when speech is active/queued; when idle, call launch() synchronously to
    // keep Safari/iOS user-gesture activation intact.
    if (chunkIndex === 0 && attempt === 0 && (synth.speaking || synth.pending)) {
      try { synth.cancel(); } catch (e) {}
      pendingSpeakTimer = setTimeout(launch, 100);
    } else {
      launch();
    }
  };

  speakChunk(0);
}
