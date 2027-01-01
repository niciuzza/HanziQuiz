// Hybrid Example Sentences engine:
// 1. Checks curated per-deck examples (js/examples/index.js) first.
// 2. Falls back / supplements automatically from all 34 offline Reader articles
//    (with EN + TH translations) plus any user-saved Reader passages.
// 3. Renders compact or full example cards with highlighted target word,
//    auto-generated pinyin, EN/TH/TH+EN translation, and tap-to-speak audio.

import { escapeHTML, statKey } from './quiz-logic.js';
import { STARTER_OFFLINE_ARTICLES, buildVocabIndex, tokenizeChineseParagraph } from './reader.js';
import { GRADED_OFFLINE_ARTICLES } from './reader-articles.js';
import { TH_READER_ARTICLES } from './th/reader.js';
import { CURATED_EXAMPLES } from './examples/index.js';

const BUILTIN_ARTICLES = [...STARTER_OFFLINE_ARTICLES, ...GRADED_OFFLINE_ARTICLES];

// Splits a Chinese paragraph into individual sentences and pairs each with its
// matching EN/TH sentence when counts align (otherwise falls back to paragraph translation).
export function splitParagraphSentences(zhParagraph, enParagraph = '', thParagraph = ''){
  const rawZh = String(zhParagraph || '').trim();
  if (!rawZh) return [];
  const zhSents = rawZh
    .split(/(?<=[。！？!?])/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (zhSents.length === 0) return [];

  const enSents = String(enParagraph || '')
    .trim()
    .split(/(?<=[.!?]["”']?)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const thRaw = String(thParagraph || '').trim();
  const useEnPerSent = enSents.length === zhSents.length;
  // Thai prose rarely uses periods; split by spaces only if count matches zhSents
  // (otherwise show the full concise paragraph translation when zhSents.length <= 2, or omit ambiguity).
  return zhSents.map((zh, idx) => ({
    zh,
    en: useEnPerSent ? enSents[idx] : (zhSents.length === 1 ? String(enParagraph || '').trim() : (enSents[idx] || String(enParagraph || '').trim())),
    th: zhSents.length === 1 ? thRaw : thRaw,
  }));
}

export function buildSentencePinyin(zh, vocabIndex){
  if (!zh || !vocabIndex) return '';
  const tokens = tokenizeChineseParagraph(zh, vocabIndex, null, null, 'ex');
  const parts = [];
  for (const tok of tokens) {
    if (tok.type === 'word') {
      parts.push(tok.pinyin || tok.text);
    } else {
      const t = String(tok.text || '').trim();
      if (!t) continue;
      if (/^[，。！？、；：,.!?;:）”’》」』]$/.test(t) && parts.length > 0) {
        parts[parts.length - 1] += t;
      } else {
        parts.push(t);
      }
    }
  }
  return parts.join(' ').replace(/\s+([，。！？、；：,.!?;:])/g, '$1').trim();
}

export function highlightWordInSentence(zh, targetWord){
  const raw = String(zh || '');
  const target = String(targetWord || '').trim();
  if (!target || !raw.includes(target)) return escapeHTML(raw);
  return raw
    .split(target)
    .map((part) => escapeHTML(part))
    .join(`<mark class="example-hl">${escapeHTML(target)}</mark>`);
}

export function formatExampleTranslation(ex, meaningLang = 'en'){
  if (!ex) return '';
  const en = String(ex.en || '').trim();
  const th = String(ex.th || '').trim();
  if (meaningLang === 'th') return th || en;
  if (meaningLang === 'both') {
    if (th && en && th !== en) return `${th} (${en})`;
    return th || en;
  }
  return en || th;
}

export function createExampleFinder(deps){
  let vocabIndex = null;
  let builtinMap = null; // Map<wordChar, Example[]>
  let cachedSavedSig = '';
  let savedMap = new Map();

  function ensureVocabIndex(){
    if (!vocabIndex) {
      vocabIndex = buildVocabIndex(deps.getCombinedPool());
    }
    return vocabIndex;
  }

  function indexArticles(articles, targetMap, sourceTag){
    const vIndex = ensureVocabIndex();
    for (const art of articles) {
      const thData = TH_READER_ARTICLES[art.id] || null;
      const paras = Array.isArray(art.paragraphs) ? art.paragraphs : [];
      const enTrans = Array.isArray(art.translations) ? art.translations : [];
      const thTrans = (thData && Array.isArray(thData.translations)) ? thData.translations : [];

      paras.forEach((p, pIdx) => {
        const zhPara = typeof p === 'string' ? p : (p && p.zh) || '';
        const enPara = enTrans[pIdx] || '';
        const thPara = thTrans[pIdx] || '';
        const sentences = splitParagraphSentences(zhPara, enPara, thPara);

        sentences.forEach((sent) => {
          if (sent.zh.length < 3 || sent.zh.length > 60) return;
          const tokens = tokenizeChineseParagraph(sent.zh, vIndex, null, null, 'ex');
          const seenInSent = new Set();
          let pyCache = null;

          for (const tok of tokens) {
            if (tok.type !== 'word' || !tok.vocabWord) continue;
            const wChar = tok.text;
            if (seenInSent.has(wChar)) continue;
            seenInSent.add(wChar);
            if (!targetMap.has(wChar)) targetMap.set(wChar, []);
            const bucket = targetMap.get(wChar);
            if (bucket.some((x) => x.zh === sent.zh)) continue;
            if (pyCache === null) pyCache = buildSentencePinyin(sent.zh, vIndex);
            bucket.push({
              zh: sent.zh,
              py: pyCache,
              en: sent.en,
              th: sent.th,
              source: sourceTag || art.titleEn || art.title || 'Reader',
            });
          }
        });
      });
    }
  }

  function ensureBuiltinIndex(){
    if (builtinMap) return builtinMap;
    builtinMap = new Map();
    indexArticles(BUILTIN_ARTICLES, builtinMap, null);
    // Prefer crisp, readable 6–24 char sentences first
    builtinMap.forEach((arr) => {
      arr.sort((a, b) => Math.abs(a.zh.length - 14) - Math.abs(b.zh.length - 14));
    });
    return builtinMap;
  }

  function ensureSavedIndex(){
    const saved = typeof deps.getSavedArticles === 'function' ? (deps.getSavedArticles() || []) : [];
    const sig = saved.map((a) => `${a.id}:${(a.paragraphs || []).length}`).join('|');
    if (sig === cachedSavedSig) return savedMap;
    cachedSavedSig = sig;
    savedMap = new Map();
    if (saved.length > 0) {
      indexArticles(saved, savedMap, 'Saved Reader');
    }
    return savedMap;
  }

  function getExamplesForWord(word, { limit = 2 } = {}){
    if (!word || !word.c) return [];
    const out = [];
    const seenZh = new Set();
    const pushList = (list) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!item || !item.zh || seenZh.has(item.zh)) continue;
        seenZh.add(item.zh);
        out.push(item);
        if (out.length >= limit) return;
      }
    };

    // 1. Curated exact statKey match, then plain char match
    const fullKey = word.m ? statKey(word.c, word.m) : '';
    if (fullKey && CURATED_EXAMPLES[fullKey]) pushList(CURATED_EXAMPLES[fullKey]);
    if (out.length < limit && CURATED_EXAMPLES[word.c]) pushList(CURATED_EXAMPLES[word.c]);

    // 2. Built-in offline Reader articles
    if (out.length < limit) {
      const bMap = ensureBuiltinIndex();
      pushList(bMap.get(word.c));
    }

    // 3. User's saved/pasted Reader articles
    if (out.length < limit) {
      const sMap = ensureSavedIndex();
      pushList(sMap.get(word.c));
    }

    return out.slice(0, limit);
  }

  return { getExamplesForWord };
}

export function renderExampleCards(container, examples, { wordChar = '', meaningLang = 'en', compact = false, onSpeak = null } = {}){
  if (!container) return false;
  container.innerHTML = '';
  if (!Array.isArray(examples) || examples.length === 0) {
    container.classList.add('hidden');
    return false;
  }
  const frag = document.createDocumentFragment();
  examples.forEach((ex) => {
    const card = document.createElement('div');
    card.className = compact ? 'example-card is-compact' : 'example-card';
    const tr = formatExampleTranslation(ex, meaningLang);
    card.innerHTML = `
      <div class="example-card-body">
        <div class="example-zh">${highlightWordInSentence(ex.zh, wordChar)}</div>
        ${ex.py ? `<div class="example-py">${escapeHTML(ex.py)}</div>` : ''}
        ${tr ? `<div class="example-tr">${escapeHTML(tr)}</div>` : ''}
      </div>
      <button type="button" class="example-speak-btn" aria-label="Play example sentence">🔊</button>
    `;
    const speakBtn = card.querySelector('.example-speak-btn');
    speakBtn.onclick = (e) => {
      e.stopPropagation();
      if (typeof onSpeak === 'function') onSpeak(ex.zh);
    };
    card.onclick = (e) => e.stopPropagation();
    frag.appendChild(card);
  });
  container.appendChild(frag);
  container.classList.remove('hidden');
  return true;
}
