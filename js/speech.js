// Reliable Mandarin Web Speech API wrapper (handles macOS Chrome/Safari cancel-drop,
// async getVoices loading, explicit zh-CN voice selection, and Chrome utterance GC bugs).

function normLang(lang){
  return String(lang || '').toLowerCase().replace(/_/g, '-');
}

// Picks the best available Mandarin voice:
// 1. Local zh-CN / zh-hans voice (e.g. macOS/iOS Tingting — works offline with zero latency)
// 2. Any zh-CN / zh-hans voice (e.g. Google 普通话)
// 3. zh-TW / zh-hant Mandarin voice (e.g. Meijia)
// 4. Any remaining zh* voice
export function pickMandarinVoice(voices){
  if (!Array.isArray(voices) || voices.length === 0) return null;
  const zh = voices.filter((v) => v && normLang(v.lang).startsWith('zh'));
  if (zh.length === 0) return null;
  const isMainland = (v) => {
    const l = normLang(v.lang);
    return l === 'zh-cn' || l.startsWith('zh-hans');
  };
  const isTaiwan = (v) => {
    const l = normLang(v.lang);
    return l === 'zh-tw' || l.startsWith('zh-hant');
  };
  return zh.find((v) => isMainland(v) && v.localService)
    || zh.find(isMainland)
    || zh.find((v) => isTaiwan(v) && v.localService)
    || zh.find(isTaiwan)
    || zh[0];
}

let cachedVoice = null;
let voicesBound = false;
let activeUtterance = null;
let pendingSpeakTimer = null;

function refreshVoice(){
  try {
    if (typeof speechSynthesis === 'undefined' || !speechSynthesis.getVoices) return null;
    const found = pickMandarinVoice(speechSynthesis.getVoices());
    if (found) cachedVoice = found;
    return cachedVoice;
  } catch (e) {
    return null;
  }
}

export function initSpeech(){
  refreshVoice();
  try {
    if (!voicesBound && typeof speechSynthesis !== 'undefined' && speechSynthesis.addEventListener) {
      voicesBound = true;
      speechSynthesis.addEventListener('voiceschanged', refreshVoice);
    }
  } catch (e) {}
}

export function speak(text, options = {}){
  const clean = String(text || '').trim();
  if (!clean) return;
  try {
    if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') return;
    clearTimeout(pendingSpeakTimer);
    pendingSpeakTimer = null;

    const voice = cachedVoice || refreshVoice();
    const u = new SpeechSynthesisUtterance(clean);
    u.lang = (voice && voice.lang) || 'zh-CN';
    if (voice) u.voice = voice;
    u.rate = typeof options.rate === 'number' ? options.rate : 0.85;
    // Keep a module-level reference so Chromium doesn't GC the utterance mid-playback
    activeUtterance = u;
    u.onend = () => {
      if (activeUtterance === u) activeUtterance = null;
      if (typeof options.onEnd === 'function') options.onEnd();
    };
    u.onerror = () => {
      if (activeUtterance === u) activeUtterance = null;
      if (typeof options.onEnd === 'function') options.onEnd();
    };

    const playNow = () => {
      try {
        if (speechSynthesis.paused) speechSynthesis.resume();
        speechSynthesis.speak(u);
      } catch (e) {}
    };

    // On macOS Chrome, calling cancel() and speak() in the same tick often swallows the new
    // utterance. Only cancel when something is actually active/queued, and wait one brief
    // beat before queuing the new utterance; otherwise speak synchronously to preserve Safari
    // user-gesture activation.
    if (speechSynthesis.speaking || speechSynthesis.pending) {
      speechSynthesis.cancel();
      pendingSpeakTimer = setTimeout(playNow, 60);
    } else {
      playNow();
    }
  } catch (e) {}
}
