// Pure quiz, sense-clustering, distractor selection, HTML escaping, and key migration logic.
// No DOM or localStorage access — shared by script.js and unit tests.

import { syllableCount } from './pinyin.js';

const ESC_HTML_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHTML(str){
  return String(str == null ? '' : str).replace(/[&<>"']/g, ch => ESC_HTML_MAP[ch]);
}

export function statKey(c, m){
  return c + '::' + m;
}

export const UNSEEN_BONUS = 8;
export const DISTINCTIVE_COMPONENT_MAX = 15;

export function pickRandom(arr, n, exclude, rand = Math.random){
  const pool = arr.filter(x => x !== exclude);
  const res = [];
  while (res.length < n && pool.length) {
    const i = Math.floor(rand() * pool.length);
    res.push(pool.splice(i, 1)[0]);
  }
  return res;
}

// Prioritizes words not yet mastered in lifetime stats (correct === 0), then tops up randomly
// from mastered words if fewer than `n` unmastered words remain.
export function rollRoundKeys(pool, roundSize, rand = Math.random){
  const n = roundSize === 'all' ? pool.length : Math.min(roundSize, pool.length);
  const unmastered = pool.filter(w => w.correct === 0);
  const mastered = pool.filter(w => w.correct > 0);
  const picked = pickRandom(unmastered, n, null, rand);
  if (picked.length < n) picked.push(...pickRandom(mastered, n - picked.length, null, rand));
  return picked.map(w => statKey(w.c, w.m));
}

// Hard mode: fold entries into the same sense unless BOTH normalized pinyin and meaning differ.
export function normPinyinForSense(p){
  return p.replace(/[()'\s]/g, '').toLowerCase();
}

export function normMeaningForSense(m){
  return m.trim().toLowerCase();
}

export function clusterSenses(entries){
  const clusters = [];
  entries.forEach(e => {
    const match = clusters.find(cl =>
      normPinyinForSense(cl[0].p) === normPinyinForSense(e.p)
      || normMeaningForSense(cl[0].m) === normMeaningForSense(e.m)
    );
    if (match) match.push(e); else clusters.push([e]);
  });
  return clusters;
}

export function sharedComponentsFrom(mine, other, getWordComponents){
  const theirs = getWordComponents(other);
  const sizes = [];
  mine.forEach((size, p) => { if (theirs.has(p)) sizes.push(size); });
  return sizes;
}

// Picks distractors by similarity tiers, tightest first:
// distinctive shared component > any shared component (both opt-in via lookAlikeChoices)
// > same topic + syllable count > same syllable count > same topic + pos > same topic or pos > any.
export function pickDistractors(pool, word, n, options = {}){
  const { lookAlikeChoices = false, getWordComponents = null, rand = Math.random } = options;
  const others = pool.filter(w => w !== word);
  const wordSyllables = word.p ? syllableCount(word.p) : null;
  const sameSyllables = w => wordSyllables !== null && w.p && syllableCount(w.p) === wordSyllables;
  const distinctiveLookAlikes = [];
  const anyLookAlikes = [];
  if (lookAlikeChoices && getWordComponents) {
    const mine = getWordComponents(word);
    others.forEach(w => {
      const sizes = sharedComponentsFrom(mine, w, getWordComponents);
      if (sizes.length === 0) return;
      if (sizes.some(size => size <= DISTINCTIVE_COMPONENT_MAX)) distinctiveLookAlikes.push(w);
      else anyLookAlikes.push(w);
    });
  }
  const tiers = [
    distinctiveLookAlikes,
    anyLookAlikes,
    others.filter(w => word.topic && w.topic === word.topic && sameSyllables(w)),
    others.filter(sameSyllables),
    others.filter(w => word.topic && word.pos && w.topic === word.topic && w.pos === word.pos),
    others.filter(w => (word.topic && w.topic === word.topic) || (word.pos && w.pos === word.pos)),
    others,
  ];
  const picked = [];
  const usedKeys = new Set();
  for (const tier of tiers) {
    if (picked.length >= n) break;
    const candidates = tier.filter(w => !usedKeys.has(statKey(w.c, w.m)));
    const chosen = pickRandom(candidates, n - picked.length, null, rand);
    chosen.forEach(w => usedKeys.add(statKey(w.c, w.m)));
    picked.push(...chosen);
  }
  return picked;
}

export function weightedPick(pool, excludeKey, rand = Math.random){
  const weights = pool.map(w => {
    const base = 1 + (w.wrong + w.dontknow) * 2.5 - w.correct * 0.4;
    const clamped = Math.max(0.3, base);
    const unseenBonus = (w.correct + w.wrong + w.dontknow === 0) ? UNSEEN_BONUS : 1;
    const jitter = 0.6 + rand() * 0.8;
    let val = clamped * unseenBonus * jitter;
    if (excludeKey && statKey(w.c, w.m) === excludeKey) val *= 0.15;
    return val;
  });
  const totalW = weights.reduce((a, b) => a + b, 0);
  let r = rand() * totalW;
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];
    if (r <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}

// One-time key migration table for cleaned data.js entries (decoded HTML entities + stripped
// HSK5/6 homograph numbering suffixes).
export const RENAMED_STAT_KEYS = {
  '不光::not only; not only&#8230; (but also)': '不光::not only; not only… (but also)',
  '既::already, since; both &#8230; and &#8230;, as well as (used in the pattern 既&#8230;又/也&#8230;)': '既::already, since; both … and …, as well as (used in the pattern 既…又/也…)',
  '就是::precisely, exactly (used for emphasis); only, merely, simply; even if, even (as in 就是&#8230;也&#8230;)': '就是::precisely, exactly (used for emphasis); only, merely, simply; even if, even (as in 就是…也…)',
  '难道::could it be that&#8230;?': '难道::could it be that…?',
  '称1::to call, to address': '称::to call, to address',
  '称2::to weigh': '称::to weigh',
  '面2::side, aspect, surface': '面::side, aspect, surface',
  '批1::measure word for batches': '批::measure word for batches',
  '批2::to criticize, to approve': '批::to criticize, to approve',
  '副2::deputy, vice-': '副::deputy, vice-',
  '局1::measure word for games, sets': '局::measure word for games, sets',
  '局2::bureau, office, situation': '局::bureau, office, situation',
  '料1::material': '料::material',
  '料2::to guess, to anticipate': '料::to guess, to anticipate',
  '露1::to expose, to reveal': '露::to expose, to reveal (literary)',
  '则1::then, or; (auxiliary particle)': '则::then, or; (auxiliary particle)',
  '支2::to support': '支::to support',
};

export function migrateStatsAndSrs(statsMap, srsMap, keyMap = RENAMED_STAT_KEYS){
  let statsChanged = false;
  let srsChanged = false;
  Object.entries(keyMap).forEach(([oldKey, newKey]) => {
    if (statsMap[oldKey]) {
      const oldS = statsMap[oldKey];
      const cur = statsMap[newKey] || { correct: 0, wrong: 0, dontknow: 0, writeCorrect: 0, writeWrong: 0 };
      statsMap[newKey] = {
        correct: (cur.correct || 0) + (oldS.correct || 0),
        wrong: (cur.wrong || 0) + (oldS.wrong || 0),
        dontknow: (cur.dontknow || 0) + (oldS.dontknow || 0),
        writeCorrect: (cur.writeCorrect || 0) + (oldS.writeCorrect || 0),
        writeWrong: (cur.writeWrong || 0) + (oldS.writeWrong || 0),
      };
      delete statsMap[oldKey];
      statsChanged = true;
    }
    if (srsMap[oldKey]) {
      if (!srsMap[newKey] || (srsMap[oldKey].lastRatedAt || 0) > (srsMap[newKey].lastRatedAt || 0)) {
        srsMap[newKey] = srsMap[oldKey];
      }
      delete srsMap[oldKey];
      srsChanged = true;
    }
  });
  return { statsChanged, srsChanged };
}
