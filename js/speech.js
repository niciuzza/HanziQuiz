// Reliable Mandarin Web Speech API wrapper:
// - Avoids macOS novelty voices (Eddy/Flo/Grandma/etc.) in favor of natural Mandarin voices
// - Splits long passages (e.g., Reader articles) into short sentence chunks with exact offsets
// - Supports live character/word progress callbacks via utterance.onboundary with smooth rate-based
//   timing fallback so reading indicators work cleanly across macOS, iOS, Android, and Chromium
// - Detects dropped u.onend events on macOS Chromium so UI buttons never get stuck on Stop
// - Retries automatically with fallback voice or OS default zh-CN on error or silent swallow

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

// Splits text into individual sentences (preserving exact [start, end) indices in raw text).
// Each sentence is kept separate so sentence-level reading highlight syncs 100% accurately.
export function splitSpeechSentences(text, maxLen = 60){
  const raw = String(text || '');
  if (!raw.trim()) return [];

  const spans = [];
  const sentenceRe = /[^。！？!?；;\n]+[。！？!?；;\n]*/g;
  let m;
  while ((m = sentenceRe.exec(raw)) !== null) {
    const segStart = m.index;
    const segText = m[0];
    if (!segText.trim()) continue;
    if (segText.length <= maxLen) {
      spans.push({ text: segText, start: segStart, end: segStart + segText.length });
    } else {
      const clauseRe = /[^，,、：:]+[，,、：:]*/g;
      let cm;
      let bufStart = null;
      let bufEnd = null;
      while ((cm = clauseRe.exec(segText)) !== null) {
        const cStart = segStart + cm.index;
        const cEnd = cStart + cm[0].length;
        if (bufStart !== null && (cEnd - bufStart) > maxLen) {
          spans.push({ text: raw.slice(bufStart, bufEnd), start: bufStart, end: bufEnd });
          bufStart = cStart;
          bufEnd = cEnd;
        } else {
          if (bufStart === null) bufStart = cStart;
          bufEnd = cEnd;
        }
        while (bufStart !== null && (bufEnd - bufStart) > maxLen) {
          spans.push({ text: raw.slice(bufStart, bufStart + maxLen), start: bufStart, end: bufStart + maxLen });
          bufStart += maxLen;
        }
      }
      if (bufStart !== null && bufEnd > bufStart) {
        spans.push({ text: raw.slice(bufStart, bufEnd), start: bufStart, end: bufEnd });
      }
    }
  }
  return spans;
}

// Splits text into sentence/clause segments <= maxLen, merging short adjacent sentences for
// smooth continuous narration when sentence-by-sentence callbacks aren't needed.
export function splitSpeechSegments(text, maxLen = 60){
  const raw = String(text || '');
  const spans = splitSpeechSentences(raw, maxLen);
  const merged = [];
  for (const s of spans) {
    const prev = merged[merged.length - 1];
    if (prev && prev.end === s.start && (s.end - prev.start) <= maxLen) {
      prev.end = s.end;
      prev.text = raw.slice(prev.start, prev.end);
    } else {
      merged.push({ ...s });
    }
  }
  return merged;
}

// Convenience wrapper returning plain text chunks <= maxLen.
export function splitSpeechChunks(text, maxLen = 60){
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  return splitSpeechSegments(clean, maxLen).map((s) => s.text.trim()).filter(Boolean);
}

// Estimates per-character cumulative timing offsets (ms) for fallback karaoke progress
// when a browser/voice does not fire utterance.onboundary for Chinese speech.
export function buildCharTimings(text, rate = 0.85){
  const safeRate = Math.max(0.4, Math.min(2.0, Number(rate) || 0.85));
  const chars = Array.from(String(text || ''));
  const starts = [];
  let t = 0;
  for (const ch of chars) {
    starts.push(t);
    if (/[。！？!?；;\n]/.test(ch)) t += 260 / safeRate;
    else if (/[，,、：:]/.test(ch)) t += 170 / safeRate;
    else if (/[“”"‘’'（）()《》〈〉\s]/.test(ch)) t += 35 / safeRate;
    else if (/[\u3400-\u9FFF]/.test(ch)) t += 250 / safeRate;
    else t += 110 / safeRate;
  }
  return { starts, totalMs: Math.max(120, t) };
}

let voicesBound = false;
let activeUtterance = null;
let pendingSpeakTimer = null;
let endPollTimer = null;
let progressTimer = null;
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
  const picked = pickMandarinVoice(voices);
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
        notifyVoicesUpdated();
      });
    }
  } catch (e) {}
}

export function stopSpeech(){
  speakSeq++;
  clearTimeout(pendingSpeakTimer);
  pendingSpeakTimer = null;
  clearInterval(endPollTimer);
  endPollTimer = null;
  clearInterval(progressTimer);
  progressTimer = null;
  activeUtterance = null;
  const synth = getSynth();
  if (!synth) return;
  try {
    synth.cancel();
  } catch (e) {}
}

// Speaks an ordered array of { text, meta } segments sequentially with live char progress.
export function speakSegments(segments, options = {}){
  const list = (Array.isArray(segments) ? segments : [])
    .filter((s) => s && String(s.text || '').trim().length > 0);
  if (list.length === 0) {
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
  const clearTimers = () => {
    clearTimeout(pendingSpeakTimer);
    pendingSpeakTimer = null;
    clearInterval(endPollTimer);
    endPollTimer = null;
    clearInterval(progressTimer);
    progressTimer = null;
  };
  clearTimers();
  activeUtterance = null;

  const rate = typeof options.rate === 'number' ? options.rate : 0.85;
  const pollMs = typeof options.pollMs === 'number' ? options.pollMs : 250;
  const chunkGapMs = typeof options.chunkGapMs === 'number' ? options.chunkGapMs : 40;
  const hasProgressCb = typeof options.onCharProgress === 'function';
  // Exclude a failing voice only within this playback attempt — never permanently blacklist
  // Tingting across the whole session due to a transient cold-start or rapid tap.
  const attemptFailedVoices = new Set();
  let segIndex = 0;

  const finishAll = (errReason = null) => {
    if (seq !== speakSeq) return;
    clearTimers();
    activeUtterance = null;
    if (errReason) {
      notifySpeechIssue(errReason);
      if (typeof options.onError === 'function') options.onError(errReason);
    } else {
      lastSpeechError = null;
    }
    if (typeof options.onEnd === 'function') options.onEnd();
  };

  const speakSegment = (attempt = 0) => {
    if (seq !== speakSeq) return;
    if (segIndex >= list.length) {
      finishAll(null);
      return;
    }

    const seg = list[segIndex];
    const chunkText = String(seg.text || '');
    const voices = getVoicesSafe();
    const voice = attempt < 2 ? pickMandarinVoice(voices, attemptFailedVoices) : null;

    const u = new Utterance(chunkText);
    u.lang = (voice && voice.lang) || 'zh-CN';
    if (voice) u.voice = voice;
    u.rate = rate;
    u.pitch = 1;
    u.volume = 1;

    let started = false;
    let sawActive = false;
    let settled = false;
    let segmentNotified = false;
    let boundarySeen = false;
    let startedAt = 0;
    let lastFallbackIdx = -1;
    activeUtterance = u;

    const stopProgressTimer = () => {
      clearInterval(progressTimer);
      progressTimer = null;
    };

    const startFallbackProgress = () => {
      if (!hasProgressCb || settled || seq !== speakSeq) return;
      stopProgressTimer();
      const timings = buildCharTimings(chunkText, rate);
      startedAt = Date.now();
      lastFallbackIdx = -1;
      const tickMs = typeof options.progressTickMs === 'number' ? options.progressTickMs : 75;
      if (tickMs <= 0) return;

      const emitEstimated = () => {
        if (seq !== speakSeq || settled || boundarySeen) {
          stopProgressTimer();
          return;
        }
        const elapsed = Date.now() - startedAt;
        // Wait 220ms before advancing past char 0 so native onboundary gets first chance
        if (elapsed < 220 && lastFallbackIdx === 0) return;
        let idx = 0;
        for (let i = timings.starts.length - 1; i >= 0; i--) {
          if (elapsed >= timings.starts[i]) { idx = i; break; }
        }
        if (idx !== lastFallbackIdx) {
          lastFallbackIdx = idx;
          options.onCharProgress(segIndex, idx, 1, seg);
        }
      };

      // Highlight the start of the segment immediately
      lastFallbackIdx = 0;
      options.onCharProgress(segIndex, 0, 1, seg);
      progressTimer = setInterval(emitEstimated, tickMs);
    };

    const advanceOrFinish = () => {
      if (settled || seq !== speakSeq) return;
      settled = true;
      clearInterval(endPollTimer);
      endPollTimer = null;
      stopProgressTimer();
      if (activeUtterance === u) activeUtterance = null;
      segIndex++;
      if (segIndex < list.length) {
        if (chunkGapMs > 0) {
          pendingSpeakTimer = setTimeout(() => speakSegment(0), chunkGapMs);
        } else {
          speakSegment(0);
        }
      } else {
        finishAll(null);
      }
    };

    const retryOrFail = (reason) => {
      if (settled || seq !== speakSeq) return;
      settled = true;
      clearInterval(endPollTimer);
      endPollTimer = null;
      stopProgressTimer();
      if (voice && voice.name) attemptFailedVoices.add(voice.name);

      if (attempt < 2) {
        try { synth.cancel(); } catch (e) {}
        pendingSpeakTimer = setTimeout(() => speakSegment(attempt + 1), 100);
        return;
      }
      finishAll(reason || 'synthesis-failed');
    };

    u.onstart = () => {
      if (seq !== speakSeq) return;
      started = true;
      sawActive = true;
      lastSpeechError = null;
      if (segIndex === 0 && typeof options.onStart === 'function') {
        options.onStart();
      }
      if (!segmentNotified && typeof options.onSegmentStart === 'function') {
        segmentNotified = true;
        options.onSegmentStart(segIndex, seg);
      }
      startFallbackProgress();
    };

    u.onboundary = (ev) => {
      if (seq !== speakSeq || settled || !hasProgressCb) return;
      if (ev && typeof ev.charIndex === 'number' && ev.charIndex >= 0) {
        boundarySeen = true;
        stopProgressTimer();
        const len = (typeof ev.charLength === 'number' && ev.charLength > 0) ? ev.charLength : 1;
        options.onCharProgress(segIndex, ev.charIndex, len, seg);
      }
    };

    u.onend = () => {
      advanceOrFinish();
    };

    u.onerror = (ev) => {
      if (settled || seq !== speakSeq) return;
      const errCode = (ev && ev.error) || 'synthesis-failed';
      if (errCode === 'canceled' || errCode === 'interrupted') {
        settled = true;
        clearInterval(endPollTimer);
        endPollTimer = null;
        stopProgressTimer();
        if (seq === speakSeq) finishAll(null);
        return;
      }
      retryOrFail(errCode);
    };

    const launch = () => {
      if (seq !== speakSeq) return;
      try {
        if (synth.paused) synth.resume();
        if (!segmentNotified && attempt === 0 && typeof options.onSegmentStart === 'function') {
          segmentNotified = true;
          options.onSegmentStart(segIndex, seg);
        }
        synth.speak(u);
        if (synth.speaking || synth.pending) sawActive = true;

        const timeoutMs = typeof options.watchdogMs === 'number' ? options.watchdogMs : 2200;
        if (pollMs > 0 && !settled) {
          let idleAfterActiveTicks = 0;
          let silentTicks = 0;
          const maxSilentTicks = timeoutMs > 0 ? Math.max(2, Math.ceil(timeoutMs / pollMs)) : 0;
          clearInterval(endPollTimer);
          endPollTimer = setInterval(() => {
            if (seq !== speakSeq || settled) {
              clearInterval(endPollTimer);
              endPollTimer = null;
              return;
            }
            if (synth.speaking || synth.pending) {
              sawActive = true;
              idleAfterActiveTicks = 0;
              return;
            }
            if (started || sawActive) {
              idleAfterActiveTicks++;
              if (idleAfterActiveTicks >= 2) {
                advanceOrFinish();
              }
            } else if (maxSilentTicks > 0) {
              silentTicks++;
              if (silentTicks >= maxSilentTicks) {
                retryOrFail('silent-drop');
              }
            }
          }, pollMs);
        }
      } catch (e) {
        retryOrFail('exception');
      }
    };

    if (segIndex === 0 && attempt === 0 && (synth.speaking || synth.pending)) {
      try { synth.cancel(); } catch (e) {}
      pendingSpeakTimer = setTimeout(launch, 100);
    } else {
      launch();
    }
  };

  speakSegment(0);
}

export function speak(text, options = {}){
  const maxLen = typeof options.maxChunkLen === 'number' ? options.maxChunkLen : 60;
  const chunks = splitSpeechChunks(text, maxLen);
  speakSegments(chunks.map((t) => ({ text: t })), options);
}
