// 3-state learning status (New -> Learning -> Known), Known Component Light-Up,
// Reading Coverage calculations, and chapter/unit grouping helpers.
// Pure helpers (no DOM/localStorage) so they can be unit-tested cleanly.

import { statKey } from './quiz-logic.js';
import { charPieces, componentGloss, componentPinyin } from './composition.js';

export const LEARNING_STATUSES = ['new', 'learning', 'known'];

export const NEXT_LEARNING_STATUS = {
  new: 'learning',
  learning: 'known',
  known: 'new',
};

export function normalizeLearningStatus(v){
  return LEARNING_STATUSES.includes(v) ? v : null;
}

// Derives a word's 3-state status: explicit override first, then backward-compatible
// inference from existing statsMap / srsMap fields so prior progress maps seamlessly.
export function deriveWordStatus(w, statusMap = {}){
  const k = statKey(w.c, w.m);
  const explicit = statusMap && normalizeLearningStatus(statusMap[k]);
  if (explicit) return explicit;
  if ((w.correct || 0) > 0 || (w.srs && w.srs.intervalIndex >= 2)) return 'known';
  if (
    (w.wrong || 0) > 0
    || (w.dontknow || 0) > 0
    || (w.writeCorrect || 0) > 0
    || (w.writeWrong || 0) > 0
    || !!w.srs
  ) {
    return 'learning';
  }
  return 'new';
}

export function computeKnownComponentSet(pool, statusMap = {}, manualKnown = [], charsMap){
  const known = new Set(Array.isArray(manualKnown) ? manualKnown : []);
  for (const w of pool) {
    if (deriveWordStatus(w, statusMap) !== 'known') continue;
    for (const ch of Array.from(w.c)) {
      known.add(ch);
      for (const piece of charPieces(ch, charsMap)) {
        known.add(piece);
      }
    }
  }
  return known;
}

export function knownPartsForWord(wordChar, knownSet, charsMap, compMap){
  const seen = new Set();
  const out = [];
  for (const ch of Array.from(wordChar || '')) {
    for (const symbol of charPieces(ch, charsMap)) {
      if (seen.has(symbol)) continue;
      seen.add(symbol);
      out.push({
        symbol,
        gloss: componentGloss(symbol, compMap),
        pinyin: componentPinyin(symbol, compMap),
        known: !!(knownSet && knownSet.has(symbol)),
      });
    }
  }
  return out;
}

// Groups a deck into textbook chapters when tagged (ES1, ES2, HSK1), or tidy 25-word
// study units for decks without textbook chapters (HSK2–HSK6, custom lists).
export function getDeckUnits(pool, deckTag, unitSize = 25){
  const deckWords = pool.filter((w) => w.tags && w.tags.includes(deckTag));
  const withChapter = deckWords.filter((w) => w.chapters && w.chapters[deckTag]);
  if (withChapter.length > 0) {
    const byChap = new Map();
    for (const w of withChapter) {
      const ch = w.chapters[deckTag];
      if (!byChap.has(ch)) byChap.set(ch, []);
      byChap.get(ch).push(w);
    }
    return [...byChap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([chapter, words]) => ({
        chapter,
        hasTextbookChapters: true,
        label: `Chapter ${chapter}`,
        shortLabel: `Ch ${chapter}`,
        words,
      }));
  }

  const units = [];
  for (let i = 0; i < deckWords.length; i += unitSize) {
    const num = Math.floor(i / unitSize) + 1;
    units.push({
      chapter: num,
      hasTextbookChapters: false,
      label: `Unit ${num}`,
      shortLabel: `Unit ${num}`,
      words: deckWords.slice(i, i + unitSize),
    });
  }
  return units;
}

export function computeDeckCoverage(words, statusMap = {}){
  let known = 0;
  let learning = 0;
  let fresh = 0;
  const learningWords = [];
  const newWords = [];

  for (const w of words) {
    const st = deriveWordStatus(w, statusMap);
    if (st === 'known') {
      known += 1;
    } else if (st === 'learning') {
      learning += 1;
      learningWords.push(w);
    } else {
      fresh += 1;
      newWords.push(w);
    }
  }
  const total = words.length;
  const knownPct = total > 0 ? Math.round((known / total) * 100) : 0;
  const learningPct = total > 0 ? Math.round((learning / total) * 100) : 0;
  return { total, known, learning, fresh, knownPct, learningPct, learningWords, newWords };
}

// Finds earlier numbered levels in the same deck series (e.g. SC2 -> ['SC1'], SC4 -> ['SC1','SC2','SC3'],
// ES2 -> ['ES1'], HSK3 -> ['HSK1','HSK2']). Returns [] for level 1 or unnumbered decks.
export function getEarlierSeriesDecks(deckTag, availableDecks = []){
  const m = String(deckTag || '').match(/^([A-Za-z_-]+?)(\d+)$/);
  if (!m) return [];
  const prefix = m[1].toUpperCase();
  const level = Number(m[2]);
  if (!Number.isFinite(level) || level <= 1) return [];
  return (Array.isArray(availableDecks) ? availableDecks : [])
    .map((tag) => {
      const tm = String(tag || '').match(/^([A-Za-z_-]+?)(\d+)$/);
      if (!tm || tm[1].toUpperCase() !== prefix) return null;
      const lv = Number(tm[2]);
      return Number.isFinite(lv) && lv > 0 && lv < level ? { tag, lv } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.lv - b.lv)
    .map((x) => x.tag);
}

export function formatEarlierLevelsLabel(earlierDecks = []){
  if (!Array.isArray(earlierDecks) || earlierDecks.length === 0) return '';
  if (earlierDecks.length === 1) return `Include ${earlierDecks[0]}`;
  return `Include ${earlierDecks[0]}–${earlierDecks[earlierDecks.length - 1]}`;
}
