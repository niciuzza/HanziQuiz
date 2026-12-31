import { detone, spacedPinyin } from './js/pinyin.js';
import { SRS_LEVELS, srsBadgeHTML, computeNextSrs, isSrsDue, formatSrsDue } from './js/srs.js';
import {
  escapeHTML, statKey, pickRandom, rollRoundKeys,
  RENAMED_STAT_KEYS, migrateStatsAndSrs,
} from './js/quiz-logic.js';
import {
  isPlainObject, buildBackupPayload as createBackupPayload,
  validateBackupPayload, normalizeImportedWords,
} from './js/backup.js';
import { formatDateKey, computeCheckinStats, buildHeatmapWeeks } from './js/activity.js';
import {
  renderStrokeAnimation, setStrokeAnimSpeed,
} from './js/writing.js';
import {
  componentGloss, componentPinyin,
  hasComponentFamily, wordsWithComponent,
  buildCharBreakdownElement, buildComponentUsageElement,
} from './js/composition.js';
import { createPrefsController } from './js/prefs.js';
import {
  initSpeech, speak, stopSpeech, getSpeechStatus, onSpeechIssue, onVoicesUpdated,
} from './js/speech.js';
import { setupPwaController } from './js/pwa.js';
import { playCorrectSfx } from './js/sfx.js';
import {
  deriveWordStatus, computeKnownComponentSet, knownPartsForWord,
  getDeckUnits, computeDeckCoverage,
} from './js/learning.js';
import { createCharGridController } from './js/char-grid-ui.js';
import { createReaderController } from './js/reader-ui.js';
import { createQuizController } from './js/quiz-ui.js';
import { createFlashcardsController } from './js/flashcards-ui.js';
import { getDisplayMeaning, getThaiMeaning } from './js/i18n-th.js';
import { replayAnim, bindInteractiveFoxes } from './js/motion.js';
import { createCloudSyncController } from './js/cloud-sync.js';

const STORAGE_KEY = 'hsk-vocab-words';
const STATS_KEY = 'hsk-vocab-stats';
const SESSION_KEY = 'hsk-vocab-session';
const SRS_KEY = 'hsk-vocab-srs';
const ACTIVITY_KEY = 'hsk-vocab-activity';
const STATUS_KEY = 'hsk-vocab-status';
const NOTES_KEY = 'hsk-vocab-notes';
const KNOWN_COMP_KEY = 'hsk-vocab-known-components';
const SAVED_ARTICLES_KEY = 'hsk-vocab-reader-saved';
const FLASHCARD_SESSION_KEY = 'hsk-vocab-flashcard-session';
const LAST_STUDY_MODE_KEY = 'hsk-vocab-last-study-mode'; // 'quiz' or 'flashcards' — which resumable session to prefer on load if both exist
const CHAPTER_PROGRESS_KEY = 'hsk-vocab-chapter-progress'; // { [listTag]: chapterNumber } — "studied through chapter N", set explicitly in Settings/end-of-session, never inferred from whatever's browsed in the picker
// build number = this script's own cache-busting "?v=" query param, so it's never a second
// place that needs bumping — reading it back out just reflects whatever was already bumped
const APP_BUILD = (() => {
  try {
    const src = (typeof import.meta !== 'undefined' && import.meta.url)
      || (document.currentScript && document.currentScript.src);
    const m = src && src.match(/[?&]v=(\d+)/);
    return m ? m[1] : '?';
  } catch (e) { return '?'; }
})();
const BUILTIN_LISTS = { HSK1: FULL_HSK1, HSK2: FULL_HSK2, HSK3: FULL_HSK3, HSK4: FULL_HSK4, HSK5: FULL_HSK5, HSK6: FULL_HSK6, ES1: FULL_ES1, ES2: FULL_ES2 };
const prefs = createPrefsController({ onChange: () => notifyCloudMutation() });
let pwaCtrl = null;

/* ---------- character composition screen glue (pure/DOM helpers live in js/composition.js) ---------- */
function renderCharBreakdown(section, container, word){
  container.innerHTML = '';
  const seen = new Set();
  const knownSet = getKnownComponentSet();
  Array.from(word).forEach(ch => {
    if (seen.has(ch)) return;
    seen.add(ch);
    const block = buildCharBreakdownElement(ch, pushComponentFamily, undefined, undefined, knownSet);
    if (block) container.appendChild(block);
  });
  const summaryEl = document.getElementById('detailKnownSummary');
  if (summaryEl) {
    const parts = knownPartsForWord(word, knownSet);
    const knownCount = parts.filter((p) => p.known).length;
    summaryEl.textContent = parts.length ? `${knownCount}/${parts.length} parts known` : '';
  }
  section.classList.toggle('hidden', container.children.length === 0);
}
function renderKnownPartsStrip(containerId, wordChar){
  const box = document.getElementById(containerId);
  if (!box) return;
  const parts = knownPartsForWord(wordChar, getKnownComponentSet());
  if (parts.length === 0) {
    box.innerHTML = '';
    box.classList.add('hidden');
    return;
  }
  box.innerHTML = parts.map((p) => `<span class="known-part-pill${p.known ? ' is-known' : ''}">`
    + `<span class="known-part-sym">${escapeHTML(p.symbol)}</span>`
    + (p.gloss ? `<span>${escapeHTML(p.gloss)}</span>` : '')
    + (p.known ? '<span>✓</span>' : '')
    + '</span>').join('');
  box.classList.remove('hidden');
}
function pushCurrentCharScreen(){
  if (screen === 'wordDetail') { const w = detailWord; charNavStack.push(() => { detailWord = w; showScreen('wordDetail'); }); }
  else { const p = familyComponent; charNavStack.push(() => { familyComponent = p; showScreen('componentFamily'); }); }
}
function openCharDetail(ch){
  const word = combinedPool().find(w => w.c === ch);
  pushCurrentCharScreen();
  if (word) { detailWord = word; showScreen('wordDetail'); }
  else { familyComponent = ch; showScreen('componentFamily'); }
}
function buildComponentUsage(piece, onOpen){
  return buildComponentUsageElement(piece, openCharDetail, onOpen);
}
function renderComponentUsage(section, container, word){
  container.innerHTML = '';
  const seen = new Set();
  Array.from(word).forEach(ch => {
    if (seen.has(ch) || !hasComponentFamily(ch)) return;
    seen.add(ch);
    const card = buildComponentUsage(ch, () => pushComponentFamily(ch));
    if (card) container.appendChild(card);
  });
  section.classList.toggle('hidden', container.children.length === 0);
}

let words = []; // user's own custom words: { c, p, m, tags }
let statsMap = {}; // key (c::m) -> { correct, wrong, dontknow }, covers built-in + custom words
let score = 0, total = 0;
let activeTags = new Set();
let activeTopics = new Set(); // Home's optional topic filter — union within topics, intersected with activeTags
let detailWord = null; // word shown on the Word Detail screen
let listSearch = '';
let listFilterTags = new Set();
let listFilterTopics = new Set(); // Word Decks' own topic filter — independent of Home's activeTopics
let overlapOnly = false;
let chapterTaggedOnly = false;
let notesOnly = false;
let learningOnly = false;
const WORD_LIST_PAGE_SIZE = 100;
let wordListRenderLimit = WORD_LIST_PAGE_SIZE;
let searchDebounceTimer = null;
let roundSize = 10; // 5|10|20|50|'all' — how many unique words make up the current round
let quizMode = 'reading'; // 'reading' | 'listening'
let roundKeys = null; // array of statKeys in the current round, or null if not yet rolled
let roundDoneKeys = new Set(); // statKeys answered correctly in the current round (separate from lifetime statsMap)
let roundMissedKeys = new Set(); // statKeys missed ("wrong" or "don't know") in the current round
const ROUND_SIZES = [5, 10, 20, 50];
let activeProgressView = 'grid'; // 'grid' | 'overview'
let activeProgressTab = 'learning'; // 'learning' | 'mastered' | 'flashcard' | 'writing' | 'wrong' | 'dontknow'
let progressTabRenderLimit = WORD_LIST_PAGE_SIZE;
let progressTags = new Set(); // My Progress's list filter; empty means "all lists"
let statusMap = {}; // key (c::m) -> 'new' | 'learning' | 'known'
let notesMap = {}; // key (c::m) -> personal memory note (mnemonic)
let manualKnownComponents = []; // array of component characters manually marked known
let savedArticles = []; // offline saved/pasted Reader articles
let screen = 'home'; // 'home' | 'learningHome' | 'reader' | 'wordDecks' | 'myProgress' | 'quiz' | ...
let screenBeforeSettings = 'home';
// Word Detail and Component open each other freely — a word's piece, a word from that piece's
// family, that word's piece again — so the way back is a trail, not a single slot. Each entry
// restores one earlier view; a lone "where did I come from" variable would bounce between the
// last two screens forever instead of unwinding to where the detour started.
let charNavStack = [];
let familyComponent = null; // the component whose family the Component screen is showing
let familyTags = new Set(); // that screen's own list filter; empty means every list

/* ---------- Learning Mode: chapter-by-chapter flashcard review (separate from the quiz) ---------- */
let learningList = 'ES1'; // built-in list tag currently picked (ES1 default for Chapter Roadmap)
let learningChapters = new Set([1]); // chapter/unit numbers explicitly ticked in the roadmap grid
let learningCumulative = false; // "include all chapters before this one too"
let chapterProgress = {}; // { [listTag]: chapterNumber } — see CHAPTER_PROGRESS_KEY; independent of learningChapters/learningCumulative, which are just this session's browsing selection
let srsMap = {}; // key (c::m) -> { intervalIndex, nextReviewAt, lastRatedAt }, set only by flashcard self-ratings
let activityMap = {}; // { "YYYY-MM-DD": count } — daily study actions for My Progress Weekly Activity chart

// topic/POS taxonomy for distractor grouping — kept at top level of script.js (tools/apply-topics.js reads this line)
const TOPICS = ['Greetings & Phrases', 'Family & People', 'Food & Drink', 'Colors', 'Numbers & Quantities', 'Time & Calendar', 'Travel & Transport', 'Places', 'Body & Health', 'Clothing & Appearance', 'School & Study', 'Work & Money', 'Nature & Weather', 'Household Objects', 'Emotions & Personality', 'Other'];
const POS_LIST = ['Noun', 'Verb', 'Adjective', 'Pronoun', 'Number/Measure word', 'Time word', 'Function word'];
let newWordTopic = '';
let newWordPos = '';

/* ---------- stats (per-word progress, keyed by character+meaning) ---------- */
function getStats(c, m){
  const s = statsMap[statKey(c, m)];
  if (!s) return { correct: 0, wrong: 0, dontknow: 0, writeCorrect: 0, writeWrong: 0 };
  return {
    correct: s.correct || 0, wrong: s.wrong || 0, dontknow: s.dontknow || 0,
    // writing-practice (Learning Mode's Write flashcard mode) is tracked separately from
    // quiz/recognition correct+wrong — see project memory: conflating them would make a word
    // look "Mastered" from quiz answers alone even if it can't actually be written
    writeCorrect: s.writeCorrect || 0, writeWrong: s.writeWrong || 0,
  };
}
function bumpStat(c, m, field){
  const k = statKey(c, m);
  if (!statsMap[k]) statsMap[k] = { correct: 0, wrong: 0, dontknow: 0 };
  if (statsMap[k][field] === undefined) statsMap[k][field] = 0;
  statsMap[k][field]++;
  saveStats();
}
function clearWordStat(c, m, field){
  const k = statKey(c, m);
  if (!statsMap[k]) return;
  statsMap[k][field] = 0;
  saveStats();
}
// resets both writing-practice fields at once, like clearWordSrs resets a whole SRS record —
// the writing-practice list's clear button removes a word from that list entirely, not just
// one of its two counters
function clearWordWriting(c, m){
  const k = statKey(c, m);
  if (!statsMap[k]) return;
  statsMap[k].writeCorrect = 0;
  statsMap[k].writeWrong = 0;
  saveStats();
}
function loadStats(){
  try {
    const raw = localStorage.getItem(STATS_KEY);
    statsMap = raw ? JSON.parse(raw) : {};
  } catch (e) {
    statsMap = {};
  }
}
let suppressCloudSync = false;
let cloudSync = null;
function notifyCloudMutation(){
  if (!suppressCloudSync && cloudSync) cloudSync.scheduleSync();
}
function saveStats(){
  try { localStorage.setItem(STATS_KEY, JSON.stringify(statsMap)); } catch (e) {}
  notifyCloudMutation();
}

/* ---------- spaced repetition (flashcard self-ratings only — quiz answers never touch this) ---------- */
function loadSrs(){
  try {
    const raw = localStorage.getItem(SRS_KEY);
    srsMap = raw ? JSON.parse(raw) : {};
  } catch (e) {
    srsMap = {};
  }
}
function saveSrs(){
  try { localStorage.setItem(SRS_KEY, JSON.stringify(srsMap)); } catch (e) {}
  notifyCloudMutation();
}
function getSrs(c, m){ return srsMap[statKey(c, m)] || null; }
function clearWordSrs(c, m){
  const k = statKey(c, m);
  if (!srsMap[k]) return;
  delete srsMap[k];
  saveSrs();
}
// only words that have actually been rated at least once and have fallen past their scheduled
// review time count as "due" — a never-studied word isn't due for review, it's due to be
// learned for the first time (that's what plain "Start flashcards" is for). Without this,
// "Review due words" would flood a session with brand-new, never-seen words from chapters the
// learner hasn't gotten to yet, which is discouraging rather than a helpful review queue.
function isDue(w){
  return isSrsDue(getSrs(w.c, w.m));
}
function rateFlashcard(w, rating){
  const k = statKey(w.c, w.m);
  srsMap[k] = computeNextSrs(srsMap[k], rating);
  saveSrs();
  recordActivity();
}

/* ---------- daily activity (local YYYY-MM-DD counts for Check-in Heatmap & Weekly Activity) ---------- */
function todayDateKey(d = new Date()){
  return formatDateKey(d);
}
function loadActivity(){
  try {
    const raw = localStorage.getItem(ACTIVITY_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    activityMap = isPlainObject(parsed) ? parsed : {};
  } catch (e) {
    activityMap = {};
  }
}
function saveActivity(){
  try { localStorage.setItem(ACTIVITY_KEY, JSON.stringify(activityMap)); } catch (e) {}
  notifyCloudMutation();
}
function recordActivity(){
  const key = todayDateKey();
  activityMap[key] = (Number(activityMap[key]) || 0) + 1;
  const keys = Object.keys(activityMap);
  if (keys.length > 400) {
    keys.sort().slice(0, keys.length - 400).forEach((oldKey) => { delete activityMap[oldKey]; });
  }
  saveActivity();
}

/* ---------- 3-state status, personal memory notes, known components, saved Reader articles ---------- */
function loadExtraLearningData(){
  try {
    const s = JSON.parse(localStorage.getItem(STATUS_KEY) || '{}');
    statusMap = isPlainObject(s) ? s : {};
  } catch (e) { statusMap = {}; }
  try {
    const n = JSON.parse(localStorage.getItem(NOTES_KEY) || '{}');
    notesMap = isPlainObject(n) ? n : {};
  } catch (e) { notesMap = {}; }
  try {
    const k = JSON.parse(localStorage.getItem(KNOWN_COMP_KEY) || '[]');
    manualKnownComponents = Array.isArray(k) ? k : [];
  } catch (e) { manualKnownComponents = []; }
  try {
    const a = JSON.parse(localStorage.getItem(SAVED_ARTICLES_KEY) || '[]');
    savedArticles = Array.isArray(a) ? a : [];
  } catch (e) { savedArticles = []; }
}
function saveStatusMap(){ try { localStorage.setItem(STATUS_KEY, JSON.stringify(statusMap)); } catch (e) {} notifyCloudMutation(); }
function saveNotesMap(){ try { localStorage.setItem(NOTES_KEY, JSON.stringify(notesMap)); } catch (e) {} notifyCloudMutation(); }
function saveKnownComponents(){ try { localStorage.setItem(KNOWN_COMP_KEY, JSON.stringify(manualKnownComponents)); } catch (e) {} notifyCloudMutation(); }
function saveSavedArticles(){ try { localStorage.setItem(SAVED_ARTICLES_KEY, JSON.stringify(savedArticles.slice(0, 30))); } catch (e) {} notifyCloudMutation(); }

function setWordStatus(key, nextStatus){
  if (!key) return;
  statusMap[key] = nextStatus;
  saveStatusMap();
}
function batchSetWordStatus(keys, nextStatus){
  (keys || []).forEach((k) => { statusMap[k] = nextStatus; });
  saveStatusMap();
}
function setWordNote(key, text){
  const clean = String(text || '').trim();
  if (!clean) delete notesMap[key];
  else notesMap[key] = clean;
  saveNotesMap();
}
function toggleKnownComponent(symbol){
  if (!symbol) return;
  if (manualKnownComponents.includes(symbol)) {
    manualKnownComponents = manualKnownComponents.filter((s) => s !== symbol);
  } else {
    manualKnownComponents = [...manualKnownComponents, symbol];
  }
  saveKnownComponents();
}
function getKnownComponentSet(){
  return computeKnownComponentSet(combinedPool(), statusMap, manualKnownComponents);
}
function toggleSaveArticle(article, forceAdd = false){
  const exists = savedArticles.some((a) => a.id === article.id);
  if (exists && !forceAdd) {
    savedArticles = savedArticles.filter((a) => a.id !== article.id);
  } else if (!exists) {
    savedArticles = [{ ...article, savedAt: Date.now() }, ...savedArticles].slice(0, 30);
  }
  saveSavedArticles();
}
function deleteSavedArticle(id){
  savedArticles = savedArticles.filter((a) => a.id !== id);
  saveSavedArticles();
}

/* ---------- session (score + which lists/round are active, so a reload resumes the game) ---------- */
function clearRoundState(){
  roundKeys = null;
  roundDoneKeys = new Set();
  roundMissedKeys = new Set();
}
function loadSession(){
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return;
    const s = JSON.parse(raw);
    score = s.score || 0;
    total = s.total || 0;
    if (Array.isArray(s.activeTags) && s.activeTags.length) activeTags = new Set(s.activeTags);
    if (Array.isArray(s.activeTopics)) activeTopics = new Set(s.activeTopics);
    roundSize = s.roundSize || 'all';
    quizMode = s.quizMode === 'listening' ? 'listening' : 'reading';
    roundKeys = Array.isArray(s.roundKeys) ? s.roundKeys : null;
    if (Array.isArray(s.roundDoneKeys)) {
      roundDoneKeys = new Set(s.roundDoneKeys);
    } else if (roundKeys) {
      // backward compatibility for sessions saved before roundDoneKeys existed
      roundDoneKeys = new Set(roundKeys.filter(k => statsMap[k] && statsMap[k].correct > 0));
    }
    roundMissedKeys = Array.isArray(s.roundMissedKeys) ? new Set(s.roundMissedKeys) : new Set();
  } catch (e) {}
}
function saveSession(){
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      score, total,
      activeTags: [...activeTags],
      activeTopics: [...activeTopics],
      roundSize, quizMode, roundKeys,
      roundDoneKeys: [...roundDoneKeys],
      roundMissedKeys: [...roundMissedKeys],
    }));
  } catch (e) {}
}

function migrateRenamedKeys(){
  const { statsChanged, srsChanged } = migrateStatsAndSrs(statsMap, srsMap, RENAMED_STAT_KEYS);
  if (statsChanged) saveStats();
  if (srsChanged) saveSrs();

  let sessionChanged = false;
  const remapKey = (k) => {
    if (RENAMED_STAT_KEYS[k]) { sessionChanged = true; return RENAMED_STAT_KEYS[k]; }
    return k;
  };
  if (Array.isArray(roundKeys)) roundKeys = [...new Set(roundKeys.map(remapKey))];
  if (roundDoneKeys.size) roundDoneKeys = new Set([...roundDoneKeys].map(remapKey));
  if (roundMissedKeys.size) roundMissedKeys = new Set([...roundMissedKeys].map(remapKey));
  if (sessionChanged) saveSession();

  try {
    const raw = localStorage.getItem(FLASHCARD_SESSION_KEY);
    if (raw) {
      const fs = JSON.parse(raw);
      if (Array.isArray(fs.poolKeys) && fs.poolKeys.some(k => RENAMED_STAT_KEYS[k])) {
        fs.poolKeys = fs.poolKeys.map(k => RENAMED_STAT_KEYS[k] || k);
        localStorage.setItem(FLASHCARD_SESSION_KEY, JSON.stringify(fs));
      }
    }
  } catch (e) {}
}

/* ---------- combined pool: built-in lists + user's custom words ---------- */
// Merging all 8 built-in lists (6,445 rows) + custom words is invariant except when custom
// `words` changes, so cache the merged base entries once and only attach live stats/SRS on read.
let basePoolCache = null;
function invalidateBasePool(){ basePoolCache = null; }
function basePool(){
  if (basePoolCache) return basePoolCache;
  const map = new Map();
  Object.entries(BUILTIN_LISTS).forEach(([tag, list]) => {
    list.forEach(([c, p, m, pos, topic, chapter]) => {
      const k = statKey(c, m);
      if (!map.has(k)) map.set(k, { key: k, c, p, m, tags: new Set(), pos: pos || null, topic: topic || null, chapters: {} });
      // a word can be shared across lists (e.g. HSK1 and ES1 both teaching 八), each with its
      // own book's own lesson order — a single word can genuinely have a different chapter
      // number per list, so chapters is keyed by list tag rather than one shared value
      if (chapter) map.get(k).chapters[tag] = chapter;
      map.get(k).tags.add(tag);
    });
  });
  words.forEach(w => {
    const k = statKey(w.c, w.m);
    if (!map.has(k)) map.set(k, { key: k, c: w.c, p: w.p, m: w.m, tags: new Set(), pos: w.pos || null, topic: w.topic || null, chapters: {} });
    w.tags.forEach(t => map.get(k).tags.add(t));
  });
  basePoolCache = [...map.values()].map(w => ({
    key: w.key, c: w.c, p: w.p, m: w.m,
    tags: [...w.tags], pos: w.pos, topic: w.topic, chapters: w.chapters,
    pDetoned: detone(w.p), mLower: w.m.toLowerCase(),
  }));
  return basePoolCache;
}
function combinedPool(){
  return basePool().map(w => {
    const s = getStats(w.c, w.m);
    return {
      c: w.c, p: w.p, m: w.m, tags: w.tags, pos: w.pos, topic: w.topic, chapters: w.chapters,
      pDetoned: w.pDetoned, mLower: w.mLower,
      correct: s.correct, wrong: s.wrong, dontknow: s.dontknow,
      writeCorrect: s.writeCorrect, writeWrong: s.writeWrong,
      srs: getSrs(w.c, w.m),
    };
  });
}

// combinedPool() narrowed to the Home screen's active filters: word must be in one of the
// selected lists (activeTags), AND — if any topics are selected — match at least one of them
// (topics union together, but that union is intersected with the list selection)
function filteredPool(){
  return combinedPool().filter(w => w.tags.some(t => activeTags.has(t))
    && (activeTopics.size === 0 || (w.topic && activeTopics.has(w.topic))));
}

// a word is "done" for the current round once answered correctly in THIS round (tracked in
// roundDoneKeys, independent of lifetime statsMap.correct so mastered lists can still be
// replayed in new rounds); wrong/don't-know words keep coming back until answered correctly
function doneCount(pool){
  return pool.filter(w => roundDoneKeys.has(statKey(w.c, w.m))).length;
}

/* ---------- round: a fixed random subset of the tag-filtered pool, sized by roundSize ---------- */
// rolling a round means a fresh round is starting, so per-round progress (roundDoneKeys,
// roundMissedKeys, score/total/streak) resets here while lifetime statsMap stays untouched.
// Words not yet mastered in statsMap (correct === 0) are prioritized first so successive rounds
// walk through an entire deck; once fewer than `n` unmastered words remain, the round tops up
// randomly from mastered words so a finished list can always be reviewed again.
function rollRound(pool){
  roundKeys = rollRoundKeys(pool, roundSize);
  roundDoneKeys = new Set();
  roundMissedKeys = new Set();
  score = 0; total = 0;
  if (typeof quizCtrl !== 'undefined' && quizCtrl) quizCtrl.resetCombo();
  saveSession();
}
function resolveRoundPool(taggedPool){
  const poolKeys = new Set(taggedPool.map(w => statKey(w.c, w.m)));
  if (!roundKeys || roundKeys.every(k => !poolKeys.has(k))) {
    rollRound(taggedPool);
  }
  let roundSet = new Set(roundKeys);
  let resolved = taggedPool.filter(w => roundSet.has(statKey(w.c, w.m)));
  // only repair-reroll if the round is genuinely empty (e.g. every one of its words got deleted);
  // a deliberately small round (like "Practice these words" from My Progress) is fine as-is —
  // numChoices elsewhere already scales the number of options down to match a small pool
  if (resolved.length === 0) {
    rollRound(taggedPool);
    roundSet = new Set(roundKeys);
    resolved = taggedPool.filter(w => roundSet.has(statKey(w.c, w.m)));
  }
  return resolved;
}

/* ---------- per-list accent tint (drives question card, level chip, progress bar, buttons) ---------- */
const TINT_VARS = {
  hsk1: { bg: '--hsk1-bg', text: '--hsk1-text', solid: '--hsk1-solid' },
  hsk2: { bg: '--hsk2-bg', text: '--hsk2-text', solid: '--hsk2-solid' },
  hsk3: { bg: '--hsk3-bg', text: '--hsk3-text', solid: '--hsk3-solid' },
  hsk4: { bg: '--hsk4-bg', text: '--hsk4-text', solid: '--hsk4-solid' },
  hsk5: { bg: '--hsk5-bg', text: '--hsk5-text', solid: '--hsk5-solid' },
  hsk6: { bg: '--hsk6-bg', text: '--hsk6-text', solid: '--hsk6-solid' },
  es: { bg: '--es-bg', text: '--es-text', solid: '--es-solid' },
  es2: { bg: '--es2-bg', text: '--es2-text', solid: '--es2-solid' },
  other: { bg: '--surface-1', text: '--accent-text', solid: '--accent-solid' },
};
function primaryTag(tags){
  const order = ['HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6', 'ES1', 'ES2'];
  for (const t of order) if (tags.includes(t)) return t;
  return tags[0] || null;
}
function tintOf(tag){
  // custom tags get their own badge color (see tagClass/tagHue) but intentionally don't drive
  // accent theming (Start button, score circle, question card) — that stays tied to the 5
  // built-in lists, falling back to the neutral 'other' tint for any custom tag
  const cls = tag ? tagClass(tag) : 'hsk1';
  return TINT_VARS[cls] || TINT_VARS.other;
}

/* ---------- storage ---------- */
function loadWords(){
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    words = raw ? JSON.parse(raw) : [];
  } catch (e) {
    words = [];
  }
  words.forEach(w => { if (!w.tags) w.tags = [w.tag || 'untagged']; });
  invalidateBasePool();
  renderList();
  renderListFilterOptions();
  renderTagOptions();
  renderRoundSizeOptions();
}
function saveWords(){
  invalidateBasePool();
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(words)); } catch (e) {}
  notifyCloudMutation();
}

/* ---------- tags ---------- */
function tagClass(tag){
  if (tag === 'HSK1') return 'hsk1';
  if (tag === 'HSK2') return 'hsk2';
  if (tag === 'HSK3') return 'hsk3';
  if (tag === 'HSK4') return 'hsk4';
  if (tag === 'HSK5') return 'hsk5';
  if (tag === 'HSK6') return 'hsk6';
  if (tag === 'ES2') return 'es2';
  if (tag.startsWith('ES')) return 'es';
  if (tag === 'untagged') return 'other';
  return 'custom-tag';
}

// which visual row a list tag belongs in wherever list-picker buttons are rendered: HSK1-4
// together, then ES1 (and future ES2/ES3 as they're added) on their own row below, regardless
// of container width — see appendTagRowBreak()
function tagGroup(tag){
  if (tag.startsWith('HSK')) return 'hsk';
  if (tag.startsWith('ES')) return 'es';
  return 'other';
}
// inserts a forced line-break in a flex-wrap tag row when the group changes (see tagGroup),
// so callers just need to pass the previous tag in the iteration alongside the current one
function appendTagRowBreak(container, tag, prevTag){
  if (prevTag && tagGroup(tag) !== tagGroup(prevTag)) {
    container.appendChild(document.createElement('span')).className = 'tag-row-break';
  }
}
// tags collected from combinedPool() (via a Set over each word's own tags) end up in
// whatever order words happened to be merged in, not list order — e.g. a word shared between
// HSK1 and ES1 can make 'ES1' appear before 'HSK2' just because that shared word was merged
// early. Sort explicitly instead of relying on incidental insertion order: HSK1-4 first (in
// numeric order), then ES1/ES2/ES3.. (also numeric), then any custom list tags alphabetically.
function sortListTags(tags){
  const groupOrder = { hsk: 0, es: 1, other: 2 };
  return [...tags].sort((a, b) => {
    const ga = tagGroup(a), gb = tagGroup(b);
    if (ga !== gb) return groupOrder[ga] - groupOrder[gb];
    return a.localeCompare(b, undefined, { numeric: true });
  });
}

// deterministic hue (0-359) from a custom list name, so the same name always renders the
// same color; combined with the --tag-sat/--tag-bg-l/--tag-text-l tokens (defined per theme
// alongside the rest of the color tokens) via the .badge.custom-tag / button.active.custom-tag
// CSS rules, so it stays theme-aware without any JS re-render on a dark-mode toggle.
function tagHue(tag){
  let hash = 0;
  for (let i = 0; i < tag.length; i++) hash = (hash * 31 + tag.charCodeAt(i)) >>> 0;
  return hash % 360;
}

function badgeHTML(tag){
  const cls = tagClass(tag);
  const style = cls === 'custom-tag' ? ` style="--tag-hue:${tagHue(tag)}"` : '';
  return `<span class="badge ${cls}"${style}>${escapeHTML(tag)}</span>`;
}

const DECK_ICON_SRCS = {
  HSK1: 'icons/decks/hsk1.png',
  HSK2: 'icons/decks/hsk2.png',
  HSK3: 'icons/decks/hsk3.png',
  HSK4: 'icons/decks/hsk4.png',
  HSK5: 'icons/decks/hsk5.png',
  HSK6: 'icons/decks/hsk6.png',
  ES1: 'icons/decks/es1.png',
  ES2: 'icons/decks/es2.png',
};
function deckIconHTML(tag, fallback = '📝'){
  const src = DECK_ICON_SRCS[tag];
  return src ? `<img src="${src}" alt="" aria-hidden="true">` : fallback;
}
function countWordsByTag(){
  const counts = new Map();
  basePool().forEach(w => {
    w.tags.forEach(t => counts.set(t, (counts.get(t) || 0) + 1));
  });
  return counts;
}
function renderTagOptions(){
  const tags = sortListTags(new Set(basePool().flatMap(w => w.tags)));
  document.getElementById('tagOptions').innerHTML = tags.map(t => `<option value="${escapeHTML(t)}">`).join('');
  renderTagRow('tagFilterRow', tags);
}
function renderTagRow(containerId, tags){
  const filterRow = document.getElementById(containerId);
  filterRow.innerHTML = '';
  const counts = countWordsByTag();
  tags.forEach(t => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const cls = tagClass(t);
    if (cls === 'custom-tag') btn.style.setProperty('--tag-hue', tagHue(t));
    const count = counts.get(t) || 0;
    const icon = deckIconHTML(t);
    btn.innerHTML = `<span class="ai-deck-left"><span class="ai-deck-icon" aria-hidden="true">${icon}</span><span class="ai-deck-name">${escapeHTML(t)}</span></span>`
      + `<span class="ai-deck-count">${count}</span>`;
    const refresh = () => {
      const selected = activeTags.has(t);
      btn.className = `deck-card ${cls}${selected ? ' active' : ''}`;
      btn.setAttribute('aria-pressed', String(selected));
    };
    btn.onclick = () => {
      if (activeTags.has(t)) {
        if (activeTags.size > 1) activeTags.delete(t);
      } else {
        activeTags.add(t);
      }
      clearRoundState();
      saveSession();
      renderTagOptions();
      renderRoundSizeOptions();
      updateHomePoolCount();
    };
    refresh();
    filterRow.appendChild(btn);
  });
}

function renderRoundSizeOptions(){
  const taggedPool = filteredPool();
  const options = [...ROUND_SIZES, 'all'];
  if (roundSize !== 'all' && !options.includes(roundSize)) {
    roundSize = 10;
    saveSession();
  }
  const row = document.getElementById('roundSizeRow');
  row.innerHTML = '';
  options.forEach(opt => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = opt === 'all' ? 'All' : String(opt);
    const refresh = () => {
      btn.className = roundSize === opt ? 'active' : '';
    };
    btn.onclick = () => {
      roundSize = opt;
      clearRoundState();
      saveSession();
      renderRoundSizeOptions();
      updateHomePoolCount();
    };
    refresh();
    row.appendChild(btn);
  });
}

function renderHomeActionCard(){
  const stats = computeCheckinStats(activityMap);
  const goal = prefs.state.dailyGoal;
  const pctNum = Math.min(100, Math.round((stats.todayCount / Math.max(1, goal)) * 100));
  const ringFill = document.getElementById('dailyGoalRingFill');
  if (ringFill) {
    ringFill.setAttribute('stroke-dashoffset', (163.36 * (1 - pctNum / 100)).toFixed(2));
    ringFill.classList.toggle('is-complete', stats.todayCount >= goal);
  }
  const ringText = document.getElementById('dailyGoalRingText');
  if (ringText) ringText.textContent = `${pctNum}%`;
  const fracEl = document.getElementById('dailyGoalFraction');
  if (fracEl) fracEl.textContent = `${stats.todayCount} / ${goal}`;

  const titleEl = document.getElementById('dailyGoalTitle');
  const subEl = document.getElementById('dailyGoalSub');
  const foxEl = document.getElementById('playHeroFox');
  if (titleEl) {
    titleEl.textContent = stats.todayCount >= goal
      ? 'Daily goal complete!'
      : stats.todayCount > 0
      ? 'Keep your momentum going'
      : 'Ready for a quick session?';
  }
  if (subEl) {
    const rem = Math.max(0, goal - stats.todayCount);
    subEl.textContent = rem === 0
      ? `Great job — ${stats.todayCount} word${stats.todayCount === 1 ? '' : 's'} practiced today!`
      : `Guess meanings, hear native tones, flip cards, or practice stroke order (${rem} left for today's goal).`;
  }
  if (foxEl) {
    foxEl.src = stats.todayCount >= goal ? 'icons/fox/fox-cheer.png' : 'icons/fox/fox-tab-quiz.png';
  }

  const streakEl = document.getElementById('homeStreakPill');
  if (streakEl) streakEl.textContent = `🔥 ${stats.currentStreak}d`;

  const scopeEl = document.getElementById('quickQuizScopeText');
  if (scopeEl) {
    const selected = [...activeTags];
    scopeEl.textContent = `Today's practice · ${selected.length ? selected.join(' + ') : 'HSK1'}`;
  }

  const all = combinedPool();
  const covAll = computeDeckCoverage(all, statusMap);
  const learnCountEl = document.getElementById('homeLearningCount');
  const knownCountEl = document.getElementById('homeKnownCount');
  if (learnCountEl) learnCountEl.textContent = String(covAll.learning);
  if (knownCountEl) knownCountEl.textContent = String(covAll.known);

  const dueWords = all.filter(isDue);
  const dueBtn = document.getElementById('homeReviewDueBtn');
  if (dueBtn) {
    dueBtn.disabled = false;
    if (dueWords.length > 0) {
      dueBtn.textContent = `⏰ Review ${dueWords.length} due`;
      dueBtn.onclick = () => flashcardsCtrl.start(dueWords, { from: 'home', mode: 'char' });
    } else if (covAll.learningWords.length > 0) {
      dueBtn.textContent = `🌱 Study ${covAll.learningWords.length} learning`;
      dueBtn.onclick = () => flashcardsCtrl.start(covAll.learningWords.slice(0, 20), { from: 'home', mode: 'char' });
    } else {
      dueBtn.textContent = '🗂️ Quick 10 Flashcards';
      dueBtn.onclick = () => flashcardsCtrl.start(pickHomeLauncherPool(10), { from: 'home', mode: 'char' });
    }
  }
}

function updateHomePoolCount(){
  const taggedPool = filteredPool();
  const poolCountEl = document.getElementById('poolCount');
  const startBtn = document.getElementById('startBtn');
  if (taggedPool.length < 6) {
    poolCountEl.textContent = `${taggedPool.length} words (need 6+)`;
    poolCountEl.classList.add('warning');
  } else {
    poolCountEl.textContent = `${taggedPool.length.toLocaleString()} words ready`;
    poolCountEl.classList.remove('warning');
  }
  const targetN = roundSize === 'all' ? taggedPool.length : Math.min(roundSize, taggedPool.length);
  startBtn.textContent = `▶ Start Quiz (${targetN})`;
  startBtn.disabled = taggedPool.length < 6;
  renderHomeActionCard();
  updateResumeButton();
}

// looks up the in-progress round's own words directly by roundKeys (not through the Home
// screen's current filteredPool()), so the Resume button stays accurate even if the player
// has since poked at different list/topic filters without starting a new round
function updateResumeButton(){
  const resumeBtn = document.getElementById('resumeBtn');
  const strip = document.getElementById('resumeStrip');
  const stripText = document.getElementById('resumeStripText');
  if (!roundKeys) {
    resumeBtn.classList.add('hidden');
    if (strip) strip.classList.add('hidden');
    return;
  }
  const keySet = new Set(roundKeys);
  const pool = combinedPool().filter(w => keySet.has(statKey(w.c, w.m)));
  const done = doneCount(pool);
  if (pool.length === 0 || done >= pool.length) {
    resumeBtn.classList.add('hidden');
    if (strip) strip.classList.add('hidden');
    return;
  }
  const isListen = quizMode === 'listening';
  resumeBtn.textContent = isListen
    ? `🎧 Resume Listening (${done}/${pool.length})`
    : `▶ Resume round (${done}/${pool.length})`;
  resumeBtn.classList.remove('hidden');
  if (strip && stripText) {
    const scope = activeTags.size ? [...activeTags].join(' + ') : (isListen ? 'Listening' : 'Quiz');
    const modeLabel = isListen ? 'Unfinished 🎧 Listening' : 'Unfinished';
    stripText.textContent = `${modeLabel} · ${scope} · ${done}/${pool.length} done · Score ${score}`;
    strip.classList.toggle('hidden', !HUB_SCREENS.has(screen));
  }
}

// Shared topic filter widget: a dropdown that adds chips into a search-box-styled row.
// Chips union together (any selected topic matches). Used on both Home (filters the quiz
// pool, intersected with activeTags) and Word Decks (filters the word list, intersected
// with listFilterTags) — each screen keeps its own Set and passes an onChange callback.
function renderTopicChipFilter(chipsId, selectId, activeSet, onChange, options = TOPICS, placeholder = '+ Add a topic…'){
  const box = document.getElementById(chipsId);
  box.innerHTML = '';
  activeSet.forEach(t => {
    const chip = document.createElement('span');
    chip.className = 'topic-chip';
    chip.innerHTML = `${escapeHTML(t)} <button type="button" aria-label="Remove ${escapeHTML(t)}">×</button>`;
    chip.querySelector('button').onclick = () => {
      activeSet.delete(t);
      onChange();
    };
    box.appendChild(chip);
  });
  const select = document.getElementById(selectId);
  const remaining = options.filter(t => !activeSet.has(t));
  select.innerHTML = `<option value="" selected disabled>${escapeHTML(placeholder)}</option>`
    + remaining.map(t => `<option value="${escapeHTML(t)}">${escapeHTML(t)}</option>`).join('');
  select.classList.toggle('hidden', remaining.length === 0);
}

function renderTopicFilter(){
  renderTopicChipFilter('topicChips', 'topicSelect', activeTopics, () => {
    clearRoundState();
    saveSession();
    renderTopicFilter();
    renderRoundSizeOptions();
    updateHomePoolCount();
  });
}
document.getElementById('topicSelect').onchange = (e) => {
  const t = e.target.value;
  if (!t) return;
  activeTopics.add(t);
  clearRoundState();
  saveSession();
  renderTopicFilter();
  renderRoundSizeOptions();
  updateHomePoolCount();
};

function renderDeckTopicFilter(){
  renderTopicChipFilter('deckTopicChips', 'deckTopicSelect', listFilterTopics, () => {
    wordListRenderLimit = WORD_LIST_PAGE_SIZE;
    renderDeckTopicFilter();
    renderList();
  });
}
document.getElementById('deckTopicSelect').onchange = (e) => {
  const t = e.target.value;
  if (!t) return;
  listFilterTopics.add(t);
  wordListRenderLimit = WORD_LIST_PAGE_SIZE;
  renderDeckTopicFilter();
  renderList();
};

/* ---------- Learning Mode: list/chapter picker ---------- */
function chaptersForList(tag){
  const list = BUILTIN_LISTS[tag] || [];
  const chapters = new Set();
  list.forEach(([, , , , , chapter]) => { if (chapter) chapters.add(chapter); });
  return [...chapters].sort((a, b) => a - b);
}
function chapterTaggedListTags(){
  return Object.keys(BUILTIN_LISTS).filter(t => chaptersForList(t).length > 0);
}
const CHAPTER_DECK_ORDER = ['ES1', 'ES2', 'HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6'];
function effectiveLearningChapters(){
  const units = getDeckUnits(combinedPool(), learningList || 'ES1');
  if (units.length === 0) return new Set();
  if (learningChapters.size === 0) return new Set([units[0].chapter]);
  if (!learningCumulative) return new Set(learningChapters);
  const maxChapter = Math.max(...learningChapters);
  return new Set(units.filter((u) => u.chapter <= maxChapter).map((u) => u.chapter));
}
function learningPool(){
  if (!learningList) return [];
  const units = getDeckUnits(combinedPool(), learningList);
  const chapters = effectiveLearningChapters();
  const out = [];
  units.forEach((u) => { if (chapters.has(u.chapter)) out.push(...u.words); });
  return out;
}

/* ---------- chapter progress: "studied through chapter N" per list, set explicitly in
   Settings or via the end-of-flashcard-session prompt — deliberately independent of
   learningChapters/learningCumulative (the picker above), which is just free browsing and
   never writes here on its own. Used to scope "Review due words" to chapters actually studied. */
function loadChapterProgress(){
  try {
    const raw = localStorage.getItem(CHAPTER_PROGRESS_KEY);
    chapterProgress = raw ? JSON.parse(raw) : {};
  } catch (e) {
    chapterProgress = {};
  }
}
function saveChapterProgress(){
  try { localStorage.setItem(CHAPTER_PROGRESS_KEY, JSON.stringify(chapterProgress)); } catch (e) {}
  notifyCloudMutation();
}
function setChapterProgress(tag, chapter){
  if (chapter > 0) chapterProgress[tag] = chapter; else delete chapterProgress[tag];
  saveChapterProgress();
}
// words in `tag` at or below its marked "studied through" chapter — empty if nothing marked yet
function studiedPoolForList(tag){
  const maxCh = chapterProgress[tag] || 0;
  if (!tag || maxCh === 0) return [];
  return combinedPool().filter(w => w.tags.includes(tag) && w.chapters[tag] && w.chapters[tag] <= maxCh);
}
function renderChapterProgressScreen(){
  const container = document.getElementById('chapterProgressList');
  container.innerHTML = '';
  chapterTaggedListTags().forEach(tag => {
    const current = chapterProgress[tag] || 0;
    const wrap = document.createElement('div');
    wrap.className = 'settings-menu-item settings-menu-item-stack';
    const label = document.createElement('span');
    label.textContent = `${tag} — ${current > 0 ? `studied through chapter ${current}` : 'not started'}`;
    wrap.appendChild(label);
    const select = document.createElement('select');
    select.className = 'chapter-progress-select';
    const noneOpt = document.createElement('option');
    noneOpt.value = '0';
    noneOpt.textContent = 'None';
    select.appendChild(noneOpt);
    chaptersForList(tag).forEach(ch => {
      const opt = document.createElement('option');
      opt.value = String(ch);
      opt.textContent = `Chapter ${ch}`;
      select.appendChild(opt);
    });
    select.value = String(current);
    select.onchange = () => { setChapterProgress(tag, Number(select.value)); renderChapterProgressScreen(); };
    wrap.appendChild(select);
    container.appendChild(wrap);
  });
}

function renderLearningHome(){
  if (!learningList) learningList = 'ES1';
  const allPool = combinedPool();
  const listRow = document.getElementById('learningListRow');
  listRow.innerHTML = '';
  CHAPTER_DECK_ORDER.forEach((t) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const selected = learningList === t;
    btn.className = `chapter-deck-pill${selected ? ' active' : ''}`;
    btn.setAttribute('aria-pressed', String(selected));
    btn.innerHTML = `${deckIconHTML(t, '')}<span>${escapeHTML(t)}</span>`;
    btn.onclick = () => {
      if (learningList !== t) {
        learningList = t;
        learningChapters = new Set([1]);
        learningCumulative = false;
      }
      renderLearningHome();
    };
    listRow.appendChild(btn);
  });

  const cumToggle = document.getElementById('learningCumulativeToggle');
  cumToggle.classList.toggle('on', learningCumulative);
  cumToggle.setAttribute('aria-checked', String(learningCumulative));

  const units = getDeckUnits(allPool, learningList);
  if (units.length > 0 && [...learningChapters].every((c) => !units.some((u) => u.chapter === c))) {
    learningChapters = new Set([units[0].chapter]);
  }
  const effective = effectiveLearningChapters();
  const grid = document.getElementById('learningChapterGrid');
  grid.innerHTML = '';
  const frag = document.createDocumentFragment();
  units.forEach((u) => {
    const directlySelected = learningChapters.has(u.chapter);
    const included = effective.has(u.chapter);
    const knownCount = u.words.filter((w) => deriveWordStatus(w, statusMap) === 'known').length;
    const pct = u.words.length ? Math.round((knownCount / u.words.length) * 100) : 0;
    const preview = u.words.slice(0, 5).map((w) => w.c).join('  ');

    const card = document.createElement('button');
    card.type = 'button';
    card.className = `chapter-card${included ? ' is-included' : ''}`;
    card.setAttribute('aria-pressed', String(included));
    card.innerHTML = `
      <div class="chapter-card-head">
        <div>
          <div class="chapter-card-title">${escapeHTML(u.label)}</div>
          <div class="chapter-card-meta">${u.words.length} words · ${knownCount} known</div>
        </div>
        <span class="chapter-card-check" aria-hidden="true">${included ? '✓' : ''}</span>
      </div>
      <div class="chapter-card-preview">${escapeHTML(preview)}</div>
      <div>
        <div class="chapter-card-bar"><div class="chapter-card-bar-fill" style="width:${pct}%"></div></div>
        <div class="chapter-card-foot">
          <span>${directlySelected ? 'Selected' : included ? 'Included cumulatively' : 'Tap to select'}</span>
          <span>${pct}%</span>
        </div>
      </div>
    `;
    card.onclick = () => {
      if (learningChapters.has(u.chapter)) {
        if (learningChapters.size > 1) learningChapters.delete(u.chapter);
      } else {
        learningChapters.add(u.chapter);
      }
      renderLearningHome();
    };
    frag.appendChild(card);
  });
  grid.appendChild(frag);

  const pool = learningPool();
  const duePool = studiedPoolForList(learningList).filter(isDue);
  const effArr = [...effective].sort((a, b) => a - b);
  const unitName = units[0] && units[0].hasTextbookChapters ? 'Ch.' : 'Unit';
  const selLabel = effArr.length <= 1
    ? `${learningList} · ${unitName} ${effArr[0] || 1}`
    : `${learningList} · ${unitName} ${effArr[0]}–${effArr[effArr.length - 1]}`;
  document.getElementById('learningSelectionLabel').textContent = selLabel;
  document.getElementById('learningPoolCount').textContent = `${pool.length} word${pool.length === 1 ? '' : 's'} selected`;
  document.getElementById('learningReadBtn').disabled = pool.length === 0;
  document.getElementById('learningStartBtn').disabled = pool.length === 0;
  document.getElementById('learningListenBtn').disabled = pool.length === 0;
  document.getElementById('learningQuizBtn').disabled = pool.length === 0;
  document.getElementById('learningWritingBtn').disabled = pool.length === 0;
  const reviewDueBtn = document.getElementById('learningReviewDueBtn');
  reviewDueBtn.classList.toggle('hidden', duePool.length === 0);
  reviewDueBtn.disabled = duePool.length === 0;
  reviewDueBtn.textContent = `⏰ Due (${duePool.length})`;
}
document.getElementById('learningCumulativeToggle').onclick = () => {
  learningCumulative = !learningCumulative;
  renderLearningHome();
};
document.getElementById('learningReadBtn').onclick = () => {
  const effArr = [...effectiveLearningChapters()].sort((a, b) => a - b);
  readerCtrl.setTarget(learningList || 'ES1', effArr[effArr.length - 1] || 1, learningCumulative);
  showScreen('reader');
};
// Read mode is the only one with a review schedule (see isDue/rateFlashcard — Write mode's
// ratings don't touch srsMap at all), so Start flashcards and Review due words both pin to it
// explicitly rather than depending on whatever flashcardMode was last left at
document.getElementById('learningStartBtn').onclick = () => flashcardsCtrl.start(undefined, { from: 'learningHome', mode: 'char' });
document.getElementById('learningListenBtn').onclick = () => startPracticeRound(learningPool(), 'listening');
document.getElementById('learningQuizBtn').onclick = () => startPracticeRound(learningPool(), 'reading');
document.getElementById('learningReviewDueBtn').onclick = () => flashcardsCtrl.start(studiedPoolForList(learningList).filter(isDue), { from: 'learningHome', mode: 'char' });
document.getElementById('learningWritingBtn').onclick = () => flashcardsCtrl.start(undefined, { from: 'learningHome', mode: 'writing' });

/* ---------- word list (Settings: your own custom words) ---------- */
// if 2+ built-in list tags (HSK1/HSK2/ES1) are selected in the filter row, "overlap" means
// present in every one of those selected lists; otherwise it falls back to present in any 2+
// of all built-in lists
function isOverlap(w){
  const selected = [...listFilterTags].filter(t => BUILTIN_LISTS[t]);
  if (selected.length >= 2) return selected.every(t => w.tags.includes(t));
  return Object.keys(BUILTIN_LISTS).filter(t => w.tags.includes(t)).length >= 2;
}
function countOverlaps(){
  return basePool().filter(isOverlap).length;
}
function countChapterTagged(){
  return basePool().filter(w => Object.keys(w.chapters).length > 0).length;
}

function renderListFilterOptions(){
  const tags = sortListTags(new Set(basePool().flatMap(w => w.tags)));
  const filterRow = document.getElementById('listFilterRow');
  filterRow.innerHTML = '';
  // drop selected tags that no longer exist (e.g. after deleting the last custom word with that tag)
  listFilterTags.forEach(t => { if (!tags.includes(t)) listFilterTags.delete(t); });
  tags.forEach(t => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = t;
    const cls = tagClass(t);
    if (cls === 'custom-tag') btn.style.setProperty('--tag-hue', tagHue(t));
    const refresh = () => {
      btn.className = listFilterTags.has(t) ? `active ${cls}` : '';
    };
    btn.onclick = () => {
      if (listFilterTags.has(t)) listFilterTags.delete(t); else listFilterTags.add(t);
      wordListRenderLimit = WORD_LIST_PAGE_SIZE;
      refresh();
      renderList();
    };
    refresh();
    filterRow.appendChild(btn);
  });
}

function renderList(){
  const allCombined = combinedPool();
  document.getElementById('overlapCount').textContent = `(${countOverlaps()})`;
  document.getElementById('chapterTaggedCount').textContent = `(${countChapterTagged()})`;
  document.getElementById('notesCount').textContent = `(${Object.keys(notesMap).length})`;
  document.getElementById('learningFilterCount').textContent = `(${allCombined.filter((w) => deriveWordStatus(w, statusMap) === 'learning').length})`;
  const query = listSearch.trim();
  const hasQuery = query.length > 0;
  const hasFilter = listFilterTags.size > 0 || listFilterTopics.size > 0;
  const expanded = hasQuery || hasFilter || overlapOnly || chapterTaggedOnly || notesOnly || learningOnly;
  const q = detone(query); // lowercases + strips tone marks; a no-op for Chinese characters
  const source = expanded
    ? allCombined
    : words.map(w => { const s = getStats(w.c, w.m); return { c: w.c, p: w.p, m: w.m, tags: w.tags, topic: w.topic, pos: w.pos, pDetoned: detone(w.p), mLower: w.m.toLowerCase(), correct: s.correct, wrong: s.wrong, dontknow: s.dontknow, writeCorrect: s.writeCorrect, writeWrong: s.writeWrong, srs: getSrs(w.c, w.m) }; });
  const filtered = source.filter(w => {
    const k = statKey(w.c, w.m);
    if (overlapOnly && !isOverlap(w)) return false;
    if (chapterTaggedOnly && Object.keys(w.chapters || {}).length === 0) return false;
    if (notesOnly && !notesMap[k]) return false;
    if (learningOnly && deriveWordStatus(w, statusMap) !== 'learning') return false;
    if (listFilterTags.size && !w.tags.some(t => listFilterTags.has(t))) return false;
    if (listFilterTopics.size && !(w.topic && listFilterTopics.has(w.topic))) return false;
    if (!hasQuery) return true;
    const noteText = (notesMap[k] || '').toLowerCase();
    const thText = (getThaiMeaning(w) || '').toLowerCase();
    return w.c.includes(query) || (w.pDetoned || detone(w.p)).includes(q) || (w.mLower || w.m.toLowerCase()).includes(q) || thText.includes(query.toLowerCase()) || noteText.includes(query.toLowerCase());
  });
  document.getElementById('countLabel').textContent = expanded
    ? `${filtered.length} match${filtered.length === 1 ? '' : 'es'} across all lists`
    : `${filtered.length} of ${words.length} ${words.length === 1 ? 'word' : 'words'} shown`;
  const box = document.getElementById('wordList');
  const grid = document.getElementById('wordGrid');
  const view = prefs.state.wordListView;
  box.classList.toggle('hidden', view !== 'list');
  grid.classList.toggle('hidden', view !== 'grid');
  document.getElementById('wordViewListBtn').classList.toggle('active', view === 'list');
  document.getElementById('wordViewGridBtn').classList.toggle('active', view === 'grid');
  const emptyState = !expanded && words.length === 0
    ? '<div class="empty-fox-state"><img src="icons/fox/fox-think.png" alt="" aria-hidden="true"><p>No custom words yet — tap <b>+ Add word</b> above, or pick a filter to browse built-in lists.</p></div>'
    : filtered.length === 0
    ? '<div class="empty-fox-state"><img src="icons/fox/fox-think.png" alt="" aria-hidden="true"><p>No words match your search or filter.</p></div>'
    : null;
  const orderedFiltered = sortWordsByPinyin(filtered);
  if (view === 'grid') {
    renderWordGrid(grid, orderedFiltered, emptyState, undefined, wordListRenderLimit, () => {
      wordListRenderLimit += WORD_LIST_PAGE_SIZE;
      renderList();
    });
  } else {
    renderWordListRows(box, orderedFiltered, emptyState, wordListRenderLimit, () => {
      wordListRenderLimit += WORD_LIST_PAGE_SIZE;
      renderList();
    });
  }
}
// makes clickable div rows/cells accessible to keyboard navigation without intercepting inner buttons
function bindRowActivation(el, onActivate){
  el.setAttribute('role', 'button');
  el.tabIndex = 0;
  el.onclick = (e) => {
    if (e.target.closest('.del-btn, .row-mini-btn')) return;
    onActivate();
  };
  el.onkeydown = (e) => {
    if (e.target !== el) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onActivate(); }
  };
}
function sortWordsByPinyin(list){
  return [...list].sort((a, b) =>
    (a.pDetoned || detone(a.p)).localeCompare(b.pDetoned || detone(b.p))
    || a.c.localeCompare(b.c)
  );
}
function renderWordListRows(box, filtered, emptyState, limit, onShowMore){
  box.innerHTML = '';
  if (emptyState) { box.innerHTML = emptyState; return; }
  const customIdxByKey = new Map(words.map((w2, i) => [statKey(w2.c, w2.m), i]));
  const ordered = filtered;
  const visible = limit && ordered.length > limit ? ordered.slice(0, limit) : ordered;
  const frag = document.createDocumentFragment();
  visible.forEach(w => {
    const idx = customIdxByKey.has(statKey(w.c, w.m)) ? customIdxByKey.get(statKey(w.c, w.m)) : -1;
    const badges = w.tags.map(badgeHTML).join('');
    const seen = w.correct + w.wrong;
    const acc = seen > 0 ? Math.round(100 * w.correct / seen) : null;
    const pTag = primaryTag(w.tags);
    const pCls = pTag ? tagClass(pTag) : 'other';
    const tileStyle = pCls === 'custom-tag' ? ` style="--tag-hue:${tagHue(pTag)}"` : '';
    const wKey = statKey(w.c, w.m);
    const wStatus = deriveWordStatus(w, statusMap);
    const statusChip = wStatus === 'known' ? '<span class="status-chip-mini is-known">Known</span>'
      : wStatus === 'learning' ? '<span class="status-chip-mini is-learning">Learning</span>' : '';
    const noteLine = notesMap[wKey] ? `<div class="wc-note-preview">📝 ${escapeHTML(notesMap[wKey])}</div>` : '';
    const row = document.createElement('div');
    row.className = 'word-card-row';
    row.innerHTML = `
      <div class="word-tile ${pCls}"${tileStyle}>${escapeHTML(w.c)}</div>
      <div class="word-card-body">
        <div class="word-card-line">${escapeHTML(spacedPinyin(w.p))} · <span class="wc-meaning">${escapeHTML(displayMeaning(w))}</span></div>
        <div class="word-card-tags">${badges}${statusChip}<span class="wc-acc">${acc !== null ? acc + '%' : 'new'}</span></div>
        ${noteLine}
      </div>
      <div class="word-card-actions">
        <button type="button" class="row-mini-btn row-stroke-btn" aria-label="View stroke order and details">🖌️</button>
        <button type="button" class="row-mini-btn row-speak-btn" aria-label="Play audio">🔊</button>
        ${idx !== -1 ? `<button type="button" class="del-btn" data-idx="${idx}" aria-label="Delete">✕</button>` : ''}
      </div>
    `;
    row.querySelector('.row-stroke-btn').onclick = (e) => { e.stopPropagation(); showWordDetail(w); };
    row.querySelector('.row-speak-btn').onclick = (e) => { e.stopPropagation(); speak(w.c); };
    bindRowActivation(row, () => showWordDetail(w));
    frag.appendChild(row);
  });
  if (limit && ordered.length > limit && onShowMore) {
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'outline-btn show-more-btn';
    moreBtn.textContent = `Show more (${visible.length} of ${ordered.length})`;
    moreBtn.onclick = onShowMore;
    frag.appendChild(moreBtn);
  }
  box.appendChild(frag);
  box.querySelectorAll('.del-btn').forEach(b => {
    b.onclick = (e) => {
      e.stopPropagation();
      words.splice(parseInt(b.dataset.idx), 1);
      saveWords();
      renderList();
      renderListFilterOptions();
      renderTagOptions();
      renderRoundSizeOptions();
    };
  });
}
// dense vocabulary-table style view (like a printed HSK word list): pinyin over hanzi, no
// meaning shown — preserves the exact same order as the companion list view
function renderWordGrid(grid, filtered, emptyState, fromScreen, limit, onShowMore){
  grid.innerHTML = '';
  if (emptyState) { grid.innerHTML = emptyState; return; }
  const sorted = filtered;
  const visible = limit && sorted.length > limit ? sorted.slice(0, limit) : sorted;
  const frag = document.createDocumentFragment();
  visible.forEach(w => {
    const cell = document.createElement('div');
    cell.className = 'grid-cell';
    cell.innerHTML = `
      <span class="grid-cell-pinyin">${escapeHTML(spacedPinyin(w.p))}</span>
      <span class="grid-cell-char">${escapeHTML(w.c)}</span>
    `;
    bindRowActivation(cell, () => openWordDetailFrom(w, fromScreen));
    frag.appendChild(cell);
  });
  if (limit && sorted.length > limit && onShowMore) {
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'outline-btn show-more-btn';
    moreBtn.textContent = `Show more (${visible.length} of ${sorted.length})`;
    moreBtn.onclick = onShowMore;
    frag.appendChild(moreBtn);
  }
  grid.appendChild(frag);
}

/* ---------- progress: words ever answered wrong / marked "I don't know" / mastered ---------- */
function buildWordRow(w, clearField, onCleared, fromScreen){
  const seen = w.correct + w.wrong;
  const acc = seen > 0 ? Math.round(100 * w.correct / seen) : null;
  const badges = w.tags.map(badgeHTML).join(' ');
  const row = document.createElement('div');
  row.className = fromScreen ? 'word-row clickable' : 'word-row';
  row.innerHTML = `
    <span class="char">${escapeHTML(w.c)}</span>
    <span class="pinyin">${escapeHTML(spacedPinyin(w.p))}</span>
    <span class="meaning">${escapeHTML(displayMeaning(w))}</span>
    <span class="row-meta">
      <span class="tags">${badges}</span>
      <span class="acc">${acc !== null ? acc + '%' : 'new'}</span>
    </span>
    ${clearField ? '<button class="del-btn" aria-label="Clear">✕</button>' : ''}
  `;
  if (clearField) {
    row.querySelector('.del-btn').onclick = () => {
      clearWordStat(w.c, w.m, clearField);
      if (onCleared) onCleared();
    };
  }
  if (fromScreen) {
    bindRowActivation(row, () => openWordDetailFrom(w, fromScreen));
  }
  return row;
}

// a list-tag filter row bound to whichever Set the calling screen keeps its selection in:
// progressTags for the 4 My Progress lists (one shared selection between them), familyTags for
// the component family screen. `tagsOverride` narrows which buttons appear without narrowing
// what counts as a valid tag.
function renderTagFilterRow(containerId, selectedTags, onChange, tagsOverride){
  const allTags = sortListTags(new Set(basePool().flatMap(w => w.tags)));
  const tags = tagsOverride || allTags;
  // drop selections that no longer exist (e.g. after deleting the last custom word with that
  // tag) — checked against every valid tag, not just this row's possibly-restricted button set
  selectedTags.forEach(t => { if (!allTags.includes(t)) selectedTags.delete(t); });
  const row = document.getElementById(containerId);
  row.innerHTML = '';
  let prevTag = null;
  tags.forEach(t => {
    appendTagRowBreak(row, t, prevTag);
    prevTag = t;
    const btn = document.createElement('button');
    btn.textContent = t;
    const cls = tagClass(t);
    if (cls === 'custom-tag') btn.style.setProperty('--tag-hue', tagHue(t));
    const refresh = () => {
      btn.className = selectedTags.has(t) ? `active ${cls}` : '';
    };
    btn.onclick = () => {
      if (selectedTags.has(t)) selectedTags.delete(t); else selectedTags.add(t);
      refresh();
      onChange();
    };
    refresh();
    row.appendChild(btn);
  });
}
// shared by each dedicated progress list screen — progressTags itself stays one global
// selection (not per-screen), only the control to change it moved off the My Progress hub
function renderProgressFilterRow(containerId, onChange, tagsOverride){
  renderTagFilterRow(containerId, progressTags, onChange, tagsOverride);
}

function progressPool(){
  return combinedPool().filter(w => progressTags.size === 0 || w.tags.some(t => progressTags.has(t)));
}

// My Progress: Character Grid & Reading Coverage + Stats, 52-week Check-in Heatmap & 6 Unified Tabs
function renderProgress(){
  const pool = progressPool();
  const knownCount = pool.filter(w => deriveWordStatus(w, statusMap) === 'known').length;
  const learningCount = pool.filter(w => deriveWordStatus(w, statusMap) === 'learning').length;
  document.getElementById('progressLearningCount').textContent = learningCount;
  document.getElementById('progressWrongCount').textContent = pool.filter(w => w.wrong > 0).length;
  document.getElementById('progressDontKnowCount').textContent = pool.filter(w => w.dontknow > 0).length;
  document.getElementById('progressMasteredCount').textContent = knownCount;
  document.getElementById('progressFlashcardCount').textContent = flashcardStudiedPool().length;
  document.getElementById('progressWritingCount').textContent = writingPracticePool().length;
  document.getElementById('resetProgressBtn').textContent = progressTags.size === 0
    ? 'Reset quiz & writing'
    : `Reset (${[...progressTags].join(', ')})`;

  const todayCount = Number(activityMap[todayDateKey()]) || 0;
  document.getElementById('progressBannerStat').textContent = `🏆 ${knownCount} Known · 🌱 ${learningCount} Learning`;
  document.getElementById('progressBannerTitle').textContent = todayCount > 0 ? 'Keep going! ✨' : 'Ready to study?';

  document.querySelectorAll('#progressViewSwitch [data-pview]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.pview === activeProgressView);
  });
  document.getElementById('progressGridView').classList.toggle('hidden', activeProgressView !== 'grid');
  document.getElementById('progressOverviewView').classList.toggle('hidden', activeProgressView !== 'overview');

  if (activeProgressView === 'grid') {
    charGridCtrl.render();
  } else {
    renderCheckinHeatmap();
    renderWeeklyActivityChart();
    renderProgressTab();
  }
}
function renderCheckinHeatmap(){
  const grid = document.getElementById('checkinHeatmapGrid');
  const monthRow = document.getElementById('checkinMonthRow');
  const detailEl = document.getElementById('checkinDetailText');
  if (!grid || !monthRow) return;

  const stats = computeCheckinStats(activityMap);
  document.getElementById('checkinStreakPill').textContent = `🔥 ${stats.currentStreak} day streak`;
  document.getElementById('checkinBestPill').textContent = `🏆 Best ${stats.bestStreak}`;
  document.getElementById('checkinDaysPill').textContent = `📅 ${stats.totalDays} day${stats.totalDays === 1 ? '' : 's'}`;
  if (detailEl) {
    detailEl.textContent = stats.checkedInToday
      ? `Today · ${stats.todayCount} review${stats.todayCount === 1 ? '' : 's'}`
      : 'Not checked in today yet — play 1 word!';
  }

  const weeks = buildHeatmapWeeks(activityMap, 52);
  monthRow.innerHTML = '';
  grid.innerHTML = '';

  const monthFrag = document.createDocumentFragment();
  const gridFrag = document.createDocumentFragment();
  let selectedCell = null;

  weeks.forEach((week) => {
    const mSlot = document.createElement('span');
    mSlot.className = 'checkin-month-slot';
    mSlot.textContent = week.monthLabel;
    monthFrag.appendChild(mSlot);

    const col = document.createElement('div');
    col.className = 'checkin-week-col';
    week.days.forEach((day) => {
      const cell = document.createElement('button');
      cell.type = 'button';
      if (day.isFuture) {
        cell.className = 'checkin-cell is-future';
        cell.tabIndex = -1;
        cell.setAttribute('aria-hidden', 'true');
      } else {
        const desc = `${day.label} · ${day.count} review${day.count === 1 ? '' : 's'}`;
        cell.className = `checkin-cell level-${day.level}${day.isToday ? ' is-today' : ''}`;
        cell.title = desc;
        cell.setAttribute('aria-label', desc);
        cell.onclick = () => {
          if (selectedCell) selectedCell.classList.remove('is-selected');
          selectedCell = cell;
          cell.classList.add('is-selected');
          if (detailEl) detailEl.textContent = desc;
        };
      }
      col.appendChild(cell);
    });
    gridFrag.appendChild(col);
  });

  monthRow.appendChild(monthFrag);
  grid.appendChild(gridFrag);

  const scrollEl = document.getElementById('checkinHeatmapScroll');
  if (scrollEl && typeof scrollEl.scrollWidth === 'number') {
    scrollEl.scrollLeft = scrollEl.scrollWidth;
  }
}
function renderWeeklyActivityChart(){
  const chart = document.getElementById('weeklyActivityChart');
  const totalEl = document.getElementById('weeklyActivityTotal');
  if (!chart || !totalEl) return;

  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DAILY_GOAL = prefs.state.dailyGoal;
  const MAX_BAR_PX = 62;
  const now = new Date();
  const days = [];
  let weekSum = 0;
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const key = todayDateKey(d);
    const count = Number(activityMap[key]) || 0;
    weekSum += count;
    days.push({ key, label: DAY_NAMES[d.getDay()], count, isToday: offset === 0 });
  }

  totalEl.textContent = `${weekSum} review${weekSum === 1 ? '' : 's'} this week`;
  const maxVal = Math.max(DAILY_GOAL, ...days.map((d) => d.count));
  const goalBottomPx = 22 + Math.round((DAILY_GOAL / maxVal) * MAX_BAR_PX);

  chart.innerHTML = `<div class="weekly-goal-line" style="bottom:${goalBottomPx}px"><span class="weekly-goal-label">Daily Goal (${DAILY_GOAL})</span></div>`
    + days.map((d) => {
      const h = d.count > 0 ? Math.max(8, Math.round((d.count / maxVal) * MAX_BAR_PX)) : 6;
      const barCls = `weekly-bar${d.count > 0 ? ' has-activity' : ''}${d.isToday ? ' is-today' : ''}`;
      const lblCls = `weekly-day-label${d.isToday ? ' is-today' : ''}`;
      return `<div class="weekly-bar-col" title="${escapeHTML(d.label)}: ${d.count}">`
        + `<span class="weekly-bar-count">${d.count > 0 ? d.count : ''}</span>`
        + `<div class="${barCls}" style="height:${h}px"></div>`
        + `<span class="${lblCls}">${escapeHTML(d.label)}</span>`
        + `</div>`;
    }).join('');
}

// shared sort control for each dedicated progress screen — one mode applies across all three,
// same as progressTags. 'list' groups by primary list (HSK1..HSK5, ES1, then custom tags),
// falling back to `field` (wrong/dontknow/correct count) as a tiebreaker within the same list;
// 'percent' sorts by accuracy ascending (worst first — the words most worth reviewing).
let progressSortMode = 'list';
const LIST_SORT_ORDER = ['HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6', 'ES1', 'ES2'];
function listSortIndex(tags){
  const idx = LIST_SORT_ORDER.indexOf(primaryTag(tags));
  return idx === -1 ? LIST_SORT_ORDER.length : idx;
}
// percentFields lets the writing-practice screen sort "By %" using writeCorrect/writeWrong
// instead of the quiz correct/wrong fields — defaults to quiz fields for the other 3 screens
function sortProgressWords(words, field, percentFields){
  const [okField, badField] = percentFields || ['correct', 'wrong'];
  const sorted = [...words];
  if (progressSortMode === 'percent') {
    sorted.sort((a, b) => {
      const seenA = a[okField] + a[badField], seenB = b[okField] + b[badField];
      const accA = seenA > 0 ? a[okField] / seenA : -1;
      const accB = seenB > 0 ? b[okField] / seenB : -1;
      return accA - accB;
    });
  } else {
    sorted.sort((a, b) => listSortIndex(a.tags) - listSortIndex(b.tags) || b[field] - a[field]);
  }
  return sorted;
}
function renderProgressSortRow(containerId, onChange){
  const row = document.getElementById(containerId);
  row.innerHTML = '';
  [['list', 'By list'], ['percent', 'By %']].forEach(([mode, label]) => {
    const btn = document.createElement('button');
    btn.textContent = label;
    const refresh = () => { btn.className = progressSortMode === mode ? 'active' : ''; };
    btn.onclick = () => { progressSortMode = mode; refresh(); onChange(); };
    refresh();
    row.appendChild(btn);
  });
}

// starts a fresh round scoped to exactly these words, regardless of which lists are currently
// selected on Home — broadens activeTags to cover whatever lists these words actually belong to
// so they don't get filtered back out, then pins roundKeys directly to them
function startPracticeRound(words, mode = 'reading'){
  if (words.length === 0) return;
  quizMode = mode === 'listening' ? 'listening' : 'reading';
  activeTags = new Set(words.flatMap(w => w.tags));
  activeTopics = new Set();
  roundKeys = words.map(w => statKey(w.c, w.m));
  roundDoneKeys = new Set();
  roundMissedKeys = new Set();
  score = 0; total = 0;
  quizCtrl.resetCombo();
  saveSession();
  showScreen('quiz');
}

// shared by My Progress, Component Family, and Word Decks — shows/hides the row-list vs.
// grid containers and syncs the toggle buttons' active state to the one global wordListView
function applyWordListView(listBoxId, gridBoxId, listBtnId, gridBtnId){
  const view = prefs.state.wordListView;
  document.getElementById(listBoxId).classList.toggle('hidden', view !== 'list');
  document.getElementById(gridBoxId).classList.toggle('hidden', view !== 'grid');
  document.getElementById(listBtnId).classList.toggle('active', view === 'list');
  document.getElementById(gridBtnId).classList.toggle('active', view === 'grid');
}
// renders either the row list (via buildRow, screen-specific) or the shared pinyin/hanzi grid,
// whichever wordListView currently selects — both draw from the same `words` array/emptyState
function renderListOrGrid(words, emptyState, listBoxId, gridBoxId, fromScreen, buildRow, limit, onShowMore){
  if (prefs.state.wordListView === 'grid') {
    renderWordGrid(document.getElementById(gridBoxId), words, emptyState, fromScreen, limit, onShowMore);
  } else {
    const box = document.getElementById(listBoxId);
    box.innerHTML = '';
    if (emptyState) { box.innerHTML = emptyState; return; }
    const visible = limit && words.length > limit ? words.slice(0, limit) : words;
    const frag = document.createDocumentFragment();
    visible.forEach(w => frag.appendChild(buildRow(w)));
    if (limit && words.length > limit && onShowMore) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'outline-btn show-more-btn';
      moreBtn.textContent = `Show more (${visible.length} of ${words.length})`;
      moreBtn.onclick = onShowMore;
      frag.appendChild(moreBtn);
    }
    box.appendChild(frag);
  }
}

// words with at least one writing-mode rating — separate from progressPool()'s quiz-derived
// stats (Wrong/DontKnow/Mastered), since writeCorrect/writeWrong track a different skill
function writingPracticePool(){
  return progressPool().filter(w => w.writeCorrect > 0 || w.writeWrong > 0);
}
function buildWritingProgressRow(w, onCleared){
  const badges = w.tags.map(badgeHTML).join(' ');
  const seen = w.writeCorrect + w.writeWrong;
  const acc = seen > 0 ? Math.round(100 * w.writeCorrect / seen) : null;
  const row = document.createElement('div');
  row.className = 'word-row clickable';
  row.innerHTML = `
    <span class="char">${escapeHTML(w.c)}</span>
    <span class="pinyin">${escapeHTML(spacedPinyin(w.p))}</span>
    <span class="meaning">${escapeHTML(displayMeaning(w))}</span>
    <span class="row-meta">
      <span class="tags">${badges}</span>
      <span class="acc">${acc !== null ? acc + '%' : 'new'}</span>
      <button class="del-btn" aria-label="Clear">✕</button>
    </span>
  `;
  row.querySelector('.del-btn').onclick = (e) => {
    e.stopPropagation();
    clearWordWriting(w.c, w.m);
    if (onCleared) onCleared();
  };
  bindRowActivation(row, () => showWordDetail(w, 'myProgress'));
  return row;
}

/* ---------- component family: every word built from one component ---------- */
function renderComponentFamily(){
  const piece = familyComponent;
  if (!piece) { charNavBack(); return; }
  const gloss = componentGloss(piece);
  const reading = componentPinyin(piece);
  document.getElementById('componentChar').textContent = piece;
  document.getElementById('componentPinyin').textContent = reading ? spacedPinyin(reading) : '';
  document.getElementById('componentGloss').textContent = gloss || '—';
  document.getElementById('componentSpeakBtn').onclick = () => speak(piece);
  const compKnownBtn = document.getElementById('componentKnownBtn');
  if (compKnownBtn) {
    const knownSet = getKnownComponentSet();
    const isManual = manualKnownComponents.includes(piece);
    const isKnown = knownSet.has(piece);
    compKnownBtn.classList.toggle('is-known', isKnown);
    compKnownBtn.textContent = isManual
      ? `✓ “${piece}” marked known`
      : isKnown
      ? `✓ “${piece}” known via words`
      : `Mark “${piece}” known`;
    compKnownBtn.onclick = () => {
      toggleKnownComponent(piece);
      renderComponentFamily();
    };
  }

  const usage = document.getElementById('familyUsage');
  usage.innerHTML = '';
  const usageCard = buildComponentUsage(piece);
  if (usageCard) usage.appendChild(usageCard);

  renderTagFilterRow('familyFilterRow', familyTags, renderComponentFamily);
  const pool = combinedPool().filter(w => familyTags.size === 0 || w.tags.some(t => familyTags.has(t)));
  const family = sortWordsByPinyin(wordsWithComponent(piece, pool));
  applyWordListView('familyList', 'familyGrid', 'familyViewListBtn', 'familyViewGridBtn');
  const label = document.getElementById('familyCount');
  label.textContent = family.length
    ? `${family.length} word${family.length === 1 ? '' : 's'} using ${piece}`
    : '';
  const emptyState = family.length === 0
    ? `<div class="empty-fox-state"><img src="icons/fox/fox-think.png" alt="" aria-hidden="true"><p>No words with ${escapeHTML(piece)} in the selected lists.</p></div>`
    : null;
  renderListOrGrid(family, emptyState, 'familyList', 'familyGrid', 'componentFamily',
    w => buildWordRow(w, null, null, 'componentFamily'));
}

// this list filters by memory level (New/Learning/.../Expert) instead of by word list — the
// other 3 lists' progressTags filter doesn't apply here
let progressSrsLevels = new Set();
function renderSrsLevelFilterRow(containerId, onChange){
  const row = document.getElementById(containerId);
  row.innerHTML = '';
  SRS_LEVELS.forEach((lvl, i) => {
    const btn = document.createElement('button');
    btn.className = 'srs-filter-btn';
    btn.innerHTML = `${lvl.icon}<span>${lvl.label}</span>`;
    const refresh = () => { btn.classList.toggle('active', progressSrsLevels.has(i)); };
    btn.onclick = () => {
      if (progressSrsLevels.has(i)) progressSrsLevels.delete(i); else progressSrsLevels.add(i);
      refresh();
      onChange();
    };
    refresh();
    row.appendChild(btn);
  });
}
function flashcardStudiedPool(){
  return combinedPool().filter(w => w.srs
    && (progressSrsLevels.size === 0 || progressSrsLevels.has(w.srs.intervalIndex))
    && (progressTags.size === 0 || w.tags.some(t => progressTags.has(t))));
}

function buildFlashcardProgressRow(w, onCleared){
  const badges = w.tags.map(badgeHTML).join(' ');
  const row = document.createElement('div');
  row.className = 'word-row clickable';
  row.innerHTML = `
    <span class="char">${escapeHTML(w.c)}</span>
    <span class="pinyin">${escapeHTML(spacedPinyin(w.p))}</span>
    <span class="meaning">${escapeHTML(displayMeaning(w))}</span>
    <span class="row-meta">
      <span class="tags">${badges}</span>
      ${srsBadgeHTML(w.srs.intervalIndex)}
    </span>
    <button class="del-btn" aria-label="Clear">✕</button>
  `;
  row.querySelector('.del-btn').onclick = () => {
    clearWordSrs(w.c, w.m);
    if (onCleared) onCleared();
  };
  bindRowActivation(row, () => showWordDetail(w, 'myProgress'));
  return row;
}

// clears just one stat field across the filtered pool, leaving the other fields untouched —
// unlike "Reset quiz & writing" on the hub, which wipes every field for those words
function resetProgressField(field, label, onDone){
  const scopeLabel = progressTags.size === 0 ? 'all lists' : [...progressTags].join(', ');
  const ok = confirm(`Clear "${label}" history for ${scopeLabel}? This can't be undone.`);
  if (!ok) return;
  progressPool().forEach(w => clearWordStat(w.c, w.m, field));
  onDone();
}

// Unified 5-tab explorer inside My Progress: Mastered / Flashcards / Writing / Wrong / Don't know
function renderProgressTab(){
  document.querySelectorAll('#progressViewSwitch [data-pview]').forEach((btn) => {
  btn.onclick = () => {
    activeProgressView = btn.dataset.pview;
    renderProgress();
    const targetPanel = activeProgressView === 'grid'
      ? document.getElementById('progressGridView')
      : document.getElementById('progressOverviewView');
    replayAnim(targetPanel, 'anim-tab-panel', 240);
  };
});
document.querySelectorAll('#progressTabsRow [data-ptab]').forEach((btn) => {
    const active = btn.dataset.ptab === activeProgressTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  const isFc = activeProgressTab === 'flashcard';
  renderProgressFilterRow('progressTabListFilterRow', () => {
    progressTabRenderLimit = WORD_LIST_PAGE_SIZE;
    renderProgress();
  }, isFc ? chapterTaggedListTags() : undefined);

  const srsRow = document.getElementById('progressTabSrsFilterRow');
  const sortRow = document.getElementById('progressTabSortRow');
  srsRow.classList.toggle('hidden', !isFc);
  sortRow.classList.toggle('hidden', isFc);
  if (isFc) {
    renderSrsLevelFilterRow('progressTabSrsFilterRow', () => {
      progressTabRenderLimit = WORD_LIST_PAGE_SIZE;
      renderProgress();
    });
  } else {
    renderProgressSortRow('progressTabSortRow', () => {
      progressTabRenderLimit = WORD_LIST_PAGE_SIZE;
      renderProgressTab();
    });
  }

  let items = [];
  let emptyMsg = 'Nothing here yet.';
  let buildRow = null;
  let practiceLabel = '';
  let onPractice = null;
  let onReset = null;

  if (activeProgressTab === 'learning') {
    items = sortProgressWords(progressPool().filter(w => deriveWordStatus(w, statusMap) === 'learning'), 'wrong');
    emptyMsg = 'No words in Learning yet — mark words in Character Grid or start a chapter!';
    buildRow = w => buildWordRow(w, null, renderProgress, 'myProgress');
    practiceLabel = `🗂️ Study learning (${items.length})`;
    onPractice = () => flashcardsCtrl.start(items.slice(0, 30), { from: 'myProgress', mode: 'char' });
    onReset = () => {
      if (!confirm('Clear explicit "Learning" marks in the filtered lists?')) return;
      items.forEach((w) => {
        const k = statKey(w.c, w.m);
        if (statusMap[k] === 'learning') delete statusMap[k];
      });
      saveStatusMap();
      renderProgress();
    };
  } else if (activeProgressTab === 'mastered') {
    items = sortProgressWords(progressPool().filter(w => deriveWordStatus(w, statusMap) === 'known'), 'correct');
    emptyMsg = 'No known words yet — answer quiz questions or mark Known in Character Grid.';
    buildRow = w => buildWordRow(w, 'correct', renderProgress, 'myProgress');
    practiceLabel = `▶ Practice known (${items.length})`;
    onPractice = () => startPracticeRound(items);
    onReset = () => resetProgressField('correct', 'mastered', renderProgress);
  } else if (activeProgressTab === 'flashcard') {
    items = flashcardStudiedPool().sort((a, b) => a.srs.intervalIndex - b.srs.intervalIndex);
    emptyMsg = 'No words studied in Flashcard mode yet.';
    buildRow = w => buildFlashcardProgressRow(w, renderProgress);
    practiceLabel = `▶ Review flashcards (${items.length})`;
    onPractice = () => flashcardsCtrl.start(items, { from: 'myProgress', mode: 'char' });
    onReset = () => {
      const levelLabel = progressSrsLevels.size === 0 ? 'all levels' : [...progressSrsLevels].map(i => SRS_LEVELS[i].label).join(', ');
      const listLabel = progressTags.size === 0 ? 'all lists' : [...progressTags].join(', ');
      if (!confirm(`Clear flashcard study progress for ${levelLabel} (${listLabel})? This can't be undone.`)) return;
      flashcardStudiedPool().forEach(w => clearWordSrs(w.c, w.m));
      renderProgress();
    };
  } else if (activeProgressTab === 'writing') {
    items = sortProgressWords(writingPracticePool(), 'writeCorrect', ['writeCorrect', 'writeWrong']);
    emptyMsg = 'No words practiced with Write mode yet.';
    buildRow = w => buildWritingProgressRow(w, renderProgress);
    practiceLabel = `▶ Practice writing (${items.length})`;
    onPractice = () => flashcardsCtrl.start(items, { from: 'myProgress', mode: 'writing' });
    onReset = () => {
      const scopeLabel = progressTags.size === 0 ? 'all lists' : [...progressTags].join(', ');
      if (!confirm(`Clear writing-practice progress for ${scopeLabel}? This can't be undone.`)) return;
      writingPracticePool().forEach(w => clearWordWriting(w.c, w.m));
      renderProgress();
    };
  } else if (activeProgressTab === 'wrong') {
    items = sortProgressWords(progressPool().filter(w => w.wrong > 0), 'wrong');
    emptyMsg = 'No wrong answers yet — nice!';
    buildRow = w => buildWordRow(w, 'wrong', renderProgress, 'myProgress');
    practiceLabel = `▶ Practice wrong words (${items.length})`;
    onPractice = () => startPracticeRound(items);
    onReset = () => resetProgressField('wrong', 'gotten wrong', renderProgress);
  } else {
    items = sortProgressWords(progressPool().filter(w => w.dontknow > 0), 'dontknow');
    emptyMsg = 'Nothing marked "I don\'t know" yet.';
    buildRow = w => buildWordRow(w, 'dontknow', renderProgress, 'myProgress');
    practiceLabel = `▶ Practice these words (${items.length})`;
    onPractice = () => startPracticeRound(items);
    onReset = () => resetProgressField('dontknow', "marked I don't know", renderProgress);
  }

  applyWordListView('progressTabList', 'progressTabGrid', 'progressTabViewListBtn', 'progressTabViewGridBtn');
  const emptyState = items.length === 0
    ? `<div class="empty-fox-state"><img src="icons/fox/fox-sleep.png" alt="" aria-hidden="true"><p>${escapeHTML(emptyMsg)}</p></div>`
    : null;
  renderListOrGrid(items, emptyState, 'progressTabList', 'progressTabGrid', 'myProgress', buildRow, progressTabRenderLimit, () => {
    progressTabRenderLimit += WORD_LIST_PAGE_SIZE;
    renderProgressTab();
  });

  const practiceBtn = document.getElementById('progressTabPracticeBtn');
  practiceBtn.classList.toggle('hidden', items.length === 0);
  practiceBtn.textContent = practiceLabel;
  practiceBtn.onclick = onPractice;

  const resetBtn = document.getElementById('progressTabResetBtn');
  resetBtn.classList.toggle('hidden', items.length === 0);
  resetBtn.onclick = onReset;
}

document.getElementById('resetProgressBtn').onclick = () => {
  const scopeLabel = progressTags.size === 0 ? 'all lists' : [...progressTags].join(', ');
  const ok = confirm(`Reset quiz progress for ${scopeLabel}? This clears correct/wrong/"don't know" history and writing-practice stats for those words. This can't be undone.`);
  if (!ok) return;
  progressPool().forEach(w => { delete statsMap[statKey(w.c, w.m)]; });
  saveStats();
  renderProgress();
};

document.getElementById('searchWord').oninput = (e) => {
  listSearch = e.target.value;
  wordListRenderLimit = WORD_LIST_PAGE_SIZE;
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(renderList, 150);
};

document.getElementById('overlapOnly').onchange = (e) => {
  overlapOnly = e.target.checked;
  wordListRenderLimit = WORD_LIST_PAGE_SIZE;
  renderList();
};

document.getElementById('chapterTaggedOnly').onchange = (e) => {
  chapterTaggedOnly = e.target.checked;
  wordListRenderLimit = WORD_LIST_PAGE_SIZE;
  renderList();
};

document.getElementById('notesOnly').onchange = (e) => {
  notesOnly = e.target.checked;
  wordListRenderLimit = WORD_LIST_PAGE_SIZE;
  renderList();
};

document.getElementById('learningOnly').onchange = (e) => {
  learningOnly = e.target.checked;
  wordListRenderLimit = WORD_LIST_PAGE_SIZE;
  renderList();
};

/* ---------- add word ---------- */
function renderAddWordLevelOptions(){
  const row = document.getElementById('addWordLevelRow');
  row.innerHTML = '';
  const current = document.getElementById('inTag').value.trim();
  let prevTag = null;
  // hardcoded rather than derived from BUILTIN_LISTS since this offers every built-in list as
  // an Add Word destination regardless of whether the user has any words in it yet — add future
  // lists (e.g. ES2/ES3) here too when they're added to data.js
  ['HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6', 'ES1', 'ES2'].forEach(t => {
    appendTagRowBreak(row, t, prevTag);
    prevTag = t;
    const btn = document.createElement('button');
    btn.textContent = t;
    const cls = tagClass(t);
    btn.className = current === t ? `active ${cls}` : '';
    btn.onclick = () => {
      document.getElementById('inTag').value = t;
      renderAddWordLevelOptions();
    };
    row.appendChild(btn);
  });
}
document.getElementById('inTag').addEventListener('input', renderAddWordLevelOptions);

// topic/POS are optional single-select fields — clicking the already-active chip
// deselects it, unlike the required list-tag row above.
function renderAddWordTopicOptions(){
  const row = document.getElementById('addWordTopicRow');
  row.innerHTML = '';
  TOPICS.forEach(t => {
    const btn = document.createElement('button');
    btn.textContent = t;
    btn.className = newWordTopic === t ? 'active' : '';
    btn.onclick = () => {
      newWordTopic = (newWordTopic === t ? '' : t);
      renderAddWordTopicOptions();
    };
    row.appendChild(btn);
  });
}
function renderAddWordPosOptions(){
  const row = document.getElementById('addWordPosRow');
  row.innerHTML = '';
  POS_LIST.forEach(p => {
    const btn = document.createElement('button');
    btn.textContent = p;
    btn.className = newWordPos === p ? 'active' : '';
    btn.onclick = () => {
      newWordPos = (newWordPos === p ? '' : p);
      renderAddWordPosOptions();
    };
    row.appendChild(btn);
  });
}

function resetAddWordForm(){
  document.getElementById('inChar').value = '';
  document.getElementById('inPinyin').value = '';
  document.getElementById('inMeaning').value = '';
  document.getElementById('inTag').value = '';
  document.getElementById('addMsg').textContent = '';
  newWordTopic = '';
  newWordPos = '';
  renderAddWordLevelOptions();
  renderAddWordTopicOptions();
  renderAddWordPosOptions();
}

document.getElementById('addBtn').onclick = () => {
  const c = document.getElementById('inChar').value.trim();
  const p = document.getElementById('inPinyin').value.trim();
  const m = document.getElementById('inMeaning').value.trim();
  const tag = document.getElementById('inTag').value.trim() || 'untagged';
  const msg = document.getElementById('addMsg');
  if (!c || !p || !m) {
    msg.textContent = 'Fill in all fields first.';
    return;
  }
  const existing = words.find(w => w.c === c && w.m === m);
  if (existing) {
    if (!existing.tags.includes(tag)) existing.tags.push(tag);
    if (newWordTopic) existing.topic = newWordTopic;
    if (newWordPos) existing.pos = newWordPos;
  } else {
    words.push({ c, p, m, tags: [tag], topic: newWordTopic || undefined, pos: newWordPos || undefined });
  }
  saveWords();
  resetAddWordForm();
  renderList();
  renderListFilterOptions();
  renderTagOptions();
  renderRoundSizeOptions();
  showScreen('wordDecks');
};

document.getElementById('cancelAddWordBtn').onclick = () => {
  resetAddWordForm();
  showScreen('wordDecks');
};

/* ---------- Quiz & Home launcher controls (quiz UI lives in js/quiz-ui.js, flashcards in js/flashcards-ui.js) ---------- */
document.getElementById('playAgainBtn').onclick = () => {
  // replay the exact same roundKeys without deleting lifetime statsMap (quiz + writing history)
  roundDoneKeys = new Set();
  roundMissedKeys = new Set();
  score = 0; total = 0;
  quizCtrl.resetCombo();
  saveSession();
  showScreen('quiz');
};
document.getElementById('newRoundBtn').onclick = () => {
  clearRoundState();
  saveSession();
  showScreen('home');
};

document.getElementById('startBtn').onclick = () => {
  // Start always begins a genuinely new round — Resume is the explicit way to continue
  // whatever round was already in progress instead
  quizMode = 'reading';
  clearRoundState();
  quizCtrl.resetCombo();
  saveSession();
  showScreen('quiz');
};
document.getElementById('resumeBtn').onclick = () => showScreen('quiz');
document.getElementById('resumeStripBtn').onclick = () => showScreen('quiz');
document.getElementById('resumeStripDiscardBtn').onclick = () => {
  clearRoundState();
  saveSession();
  updateResumeButton();
};
function pickHomeLauncherPool(maxCount = 10){
  let pool = filteredPool();
  if (pool.length === 0) {
    activeTags = new Set(['HSK1']);
    activeTopics = new Set();
    renderTagOptions();
    renderTopicFilter();
    renderRoundSizeOptions();
    updateHomePoolCount();
    pool = filteredPool();
  }
  return pickRandom(pool, Math.min(maxCount, pool.length), null);
}
document.getElementById('homeQuickListenBtn').onclick = () => {
  if (filteredPool().length < 6) {
    activeTags = new Set(['HSK1']);
    activeTopics = new Set();
    renderTagOptions();
    renderTopicFilter();
    renderRoundSizeOptions();
    updateHomePoolCount();
  }
  quizMode = 'listening';
  clearRoundState();
  quizCtrl.resetCombo();
  saveSession();
  showScreen('quiz');
};
document.getElementById('homeQuickFlashcardsBtn').onclick = () => flashcardsCtrl.start(pickHomeLauncherPool(10), { from: 'home', mode: 'char' });
document.getElementById('homeQuickWriteBtn').onclick = () => flashcardsCtrl.start(pickHomeLauncherPool(10), { from: 'home', mode: 'writing' });

document.querySelectorAll('[data-quick-quiz]').forEach((btn) => {
  btn.onclick = () => {
    const size = Number(btn.dataset.quickQuiz) || 10;
    if (filteredPool().length < 6) {
      activeTags = new Set(['HSK1']);
      activeTopics = new Set();
      renderTagOptions();
      renderTopicFilter();
    }
    quizMode = 'reading';
    roundSize = size;
    clearRoundState();
    quizCtrl.resetCombo();
    saveSession();
    renderRoundSizeOptions();
    updateHomePoolCount();
    showScreen('quiz');
  };
});

/* ---------- navigation ---------- */
const SCREENS = ['home', 'learningHome', 'reader', 'flashcards', 'quiz', 'results', 'chapterProgress', 'wordDecks', 'myProgress', 'addWord', 'wordDetail', 'componentFamily'];
const HUB_SCREENS = new Set(['home', 'learningHome', 'reader', 'wordDecks', 'myProgress']);
function openSettingsModal(){
  screenBeforeSettings = screen;
  refreshSpeechStatusUI();
  document.getElementById('settingsScreen').classList.remove('hidden');
}
function closeSettingsModal(){
  document.getElementById('settingsScreen').classList.add('hidden');
}
function showScreen(name, options = {}){
  if (name !== screen) stopSpeech();
  if (name !== 'quiz' && quizCtrl) {
    quizCtrl.cancelAutoAdvance();
  }
  if (name !== 'flashcards' && flashcardsCtrl) {
    flashcardsCtrl.teardown();
  }
  if (name !== 'reader' && readerCtrl) {
    readerCtrl.closePopover();
    readerCtrl.stopAudio();
  }
  SCREENS.forEach(s => document.getElementById(s + 'Screen').classList.toggle('hidden', s !== name));
  const nextScreenEl = document.getElementById(name + 'Screen');
  if (name !== screen) {
    replayAnim(nextScreenEl, 'anim-page-enter', 250);
    const shellEl = document.getElementById('appShell');
    if (shellEl) shellEl.scrollTop = 0;
    if (typeof window !== 'undefined' && window.scrollTo) window.scrollTo(0, 0);
  }
  screen = name;
  const isHub = HUB_SCREENS.has(name);
  const appShell = document.getElementById('appShell');
  if (appShell) appShell.classList.toggle('nav-hidden', !isHub);
  const bottomNav = document.getElementById('bottomNav');
  if (bottomNav) bottomNav.classList.toggle('hidden', !isHub);
  updateResumeButton();
  document.querySelectorAll('#bottomNav .bottom-nav-btn[data-nav], #sidebarNav .sidebar-nav-btn[data-nav]').forEach((btn) => {
    const active = btn.dataset.nav === name;
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  // which of the two resumable sessions to prefer on the next load, if both are pending
  if (name === 'quiz' || name === 'flashcards') {
    try { localStorage.setItem(LAST_STUDY_MODE_KEY, name); } catch (e) {}
  }
  if (name === 'home') { renderTopicFilter(); updateHomePoolCount(); }
  if (name === 'learningHome') renderLearningHome();
  if (name === 'reader') readerCtrl.render();
  if (name === 'flashcards') flashcardsCtrl.render();
  if (name === 'quiz' && !options.preserveQuestion) quizCtrl.newQuestion();
  if (name === 'results') quizCtrl.renderResults();
  if (name === 'chapterProgress') renderChapterProgressScreen();
  if (name === 'wordDecks') { renderListFilterOptions(); renderDeckTopicFilter(); renderList(); }
  if (name === 'myProgress') renderProgress();
  if (name === 'addWord') { renderAddWordLevelOptions(); renderAddWordTopicOptions(); renderAddWordPosOptions(); }
  if (name === 'wordDetail') renderWordDetail();
  if (name === 'componentFamily') renderComponentFamily();
}

// arriving from anywhere outside the Word Detail / Component pair starts a fresh trail
function showWordDetail(w, fromScreen){
  charNavStack = [() => showScreen(fromScreen || 'wordDecks')];
  detailWord = w;
  showScreen('wordDetail');
}
// the two screens opening each other stack instead, so back unwinds the whole detour
function pushWordDetail(w){
  const piece = familyComponent;
  charNavStack.push(() => { familyComponent = piece; showScreen('componentFamily'); });
  detailWord = w;
  showScreen('wordDetail');
}
function pushComponentFamily(piece){
  const word = detailWord;
  charNavStack.push(() => { detailWord = word; showScreen('wordDetail'); });
  familyComponent = piece;
  showScreen('componentFamily');
}
function charNavBack(){
  const restore = charNavStack.pop();
  if (restore) restore(); else showScreen('wordDecks');
}
// the word lists on both screens share one row builder, so the jump has to pick the right mode
function openWordDetailFrom(w, fromScreen){
  if (fromScreen === 'componentFamily') pushWordDetail(w); else showWordDetail(w, fromScreen);
}
function renderWordDetail(){
  const w = detailWord;
  if (!w) { showScreen('wordDecks'); return; }
  document.getElementById('detailChar').textContent = w.c;
  document.getElementById('detailPinyin').textContent = spacedPinyin(w.p);
  document.getElementById('detailMeaning').textContent = displayMeaning(w);
  document.getElementById('detailListTags').innerHTML = w.tags.map(badgeHTML).join('');
  document.getElementById('detailSpeakBtn').onclick = () => speak(w.c);
  const tv = tintOf(primaryTag(w.tags));
  document.getElementById('detailCard').style.background = `var(${tv.bg})`;

  // the stroke animation is now the primary display, taking over the same tinted card the
  // plain character used to own — tries automatically on every entry to this screen (no click
  // needed), and only falls back to the plain character/pinyin/meaning if it can't load
  // (offline, CDN down): the fallback elements stay populated above so they're ready instantly
  // once onDone reports failure, no flash of empty content either way.
  const detailCharEl = document.getElementById('detailChar');
  const detailPinyinEl = document.getElementById('detailPinyin');
  const detailMeaningEl = document.getElementById('detailMeaning');
  const strokeControls = document.getElementById('detailStrokeControls');
  const strokeContainer = document.getElementById('detailStrokeAnim');
  detailCharEl.classList.remove('hidden');
  detailPinyinEl.classList.remove('hidden');
  detailMeaningEl.classList.remove('hidden');
  strokeContainer.classList.add('hidden');
  strokeControls.classList.add('hidden');
  renderStrokeAnimation(strokeContainer, w, (ok) => {
    detailCharEl.classList.toggle('hidden', ok);
    detailPinyinEl.classList.toggle('hidden', ok);
    detailMeaningEl.classList.toggle('hidden', ok);
    strokeControls.classList.toggle('hidden', !ok);
  }, { large: true, meaningText: displayMeaning(w) });

  renderCharBreakdown(
    document.getElementById('detailBreakdownSection'),
    document.getElementById('detailBreakdown'),
    w.c
  );

  // 3-state Study Status switcher
  const detailKey = statKey(w.c, w.m);
  const syncDetailStatus = () => {
    const cur = deriveWordStatus(w, statusMap);
    document.querySelectorAll('#detailStatusRow [data-dstatus]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.dstatus === cur);
      btn.onclick = () => {
        setWordStatus(detailKey, btn.dataset.dstatus);
        syncDetailStatus();
        renderCharBreakdown(
          document.getElementById('detailBreakdownSection'),
          document.getElementById('detailBreakdown'),
          w.c
        );
      };
    });
  };
  syncDetailStatus();

  // Personal Memory Note (Mnemonic) editor
  const noteInput = document.getElementById('detailNoteInput');
  const noteSave = document.getElementById('detailNoteSaveBtn');
  const noteClear = document.getElementById('detailNoteClearBtn');
  const noteStatus = document.getElementById('detailNoteStatus');
  const syncDetailNote = (justSaved = false) => {
    const saved = notesMap[detailKey] || '';
    noteInput.value = saved;
    noteClear.classList.toggle('hidden', !saved);
    noteStatus.textContent = justSaved ? 'Saved ✓' : (saved ? 'Shown in Quiz, Flashcards & Reader' : 'Thai or English');
  };
  syncDetailNote(false);
  noteSave.onclick = () => {
    setWordNote(detailKey, noteInput.value);
    syncDetailNote(true);
  };
  noteClear.onclick = () => {
    setWordNote(detailKey, '');
    syncDetailNote(false);
  };

  renderComponentUsage(
    document.getElementById('detailUsageSection'),
    document.getElementById('detailUsage'),
    w.c
  );

  // topic and part of speech are attributes of the word rather than progress, so they read as
  // plain chips under the card instead of taking a labelled row each
  document.getElementById('detailAttributes').innerHTML =
    [w.topic, w.pos].filter(Boolean).map(a => `<span class="detail-attribute">${escapeHTML(a)}</span>`).join('');

  // lifetime stats for this word, fetched fresh (not from whatever fields the calling
  // screen's row happened to carry) so they're always accurate. Each line only appears once
  // there is something to report — a word nobody has touched yet used to show seven rows of
  // zeroes and "not studied yet", which is a lot of screen saying nothing happened.
  const s = getStats(w.c, w.m);
  const tally = (ok, bad) => {
    const pct = Math.round(100 * ok / (ok + bad));
    return `<span class="stat-ok">${ok} ✓</span><span class="stat-bad">${bad} ✗</span><span class="stat-pct">${pct}%</span>`;
  };
  const setRow = (rowId, valueId, show, html) => {
    document.getElementById(rowId).classList.toggle('hidden', !show);
    if (show) document.getElementById(valueId).innerHTML = html;
    return show;
  };

  const srs = getSrs(w.c, w.m);
  const anyQuiz = setRow('detailQuizRow', 'detailQuizValue',
    s.correct + s.wrong > 0, tally(s.correct, s.wrong));
  const anyWriting = setRow('detailWriteRow', 'detailWriteValue',
    s.writeCorrect + s.writeWrong > 0, tally(s.writeCorrect, s.writeWrong));
  const anyMemory = setRow('detailMemoryRow', 'detailMemoryValue',
    !!srs, srs ? `${srsBadgeHTML(srs.intervalIndex)}<span class="stat-due">${formatSrsDue(srs.nextReviewAt)}</span>` : '');
  document.getElementById('detailStats').classList.toggle('hidden', !anyQuiz && !anyWriting && !anyMemory);
}

document.querySelectorAll('#bottomNav .bottom-nav-btn[data-nav], #sidebarNav .sidebar-nav-btn[data-nav]').forEach((btn) => {
  btn.onclick = () => showScreen(btn.dataset.nav);
});
document.getElementById('sidebarSettingsBtn').onclick = openSettingsModal;
document.getElementById('homeSettingsBtn').onclick = openSettingsModal;
document.getElementById('mobileBrandBtn').onclick = () => showScreen('home');
document.getElementById('quizSettingsBtn').onclick = openSettingsModal;
document.getElementById('quizExitBtn').onclick = () => showScreen('home');
document.getElementById('settingsBackBtn').onclick = closeSettingsModal;
document.getElementById('settingsScreen').onclick = (e) => {
  if (e.target === e.currentTarget) closeSettingsModal();
};
document.getElementById('settingsModalCard').onclick = (e) => e.stopPropagation();
// one shared list/grid preference across Word Decks, My Progress, and Component Family —
// onRender re-renders whichever screen the toggle was clicked from
function setWordListView(mode, onRender){
  prefs.setWordListView(mode);
  wordListRenderLimit = WORD_LIST_PAGE_SIZE;
  progressTabRenderLimit = WORD_LIST_PAGE_SIZE;
  onRender();
}
[
  ['wordViewListBtn', 'wordViewGridBtn', renderList],
  ['progressTabViewListBtn', 'progressTabViewGridBtn', renderProgressTab],
  ['familyViewListBtn', 'familyViewGridBtn', renderComponentFamily],
].forEach(([listId, gridId, onRender]) => {
  document.getElementById(listId).onclick = () => setWordListView('list', onRender);
  document.getElementById(gridId).onclick = () => setWordListView('grid', onRender);
});
document.querySelectorAll('#progressViewSwitch [data-pview]').forEach((btn) => {
  btn.onclick = () => {
    activeProgressView = btn.dataset.pview;
    renderProgress();
  };
});
document.querySelectorAll('#progressTabsRow [data-ptab]').forEach((btn) => {
  btn.onclick = () => {
    activeProgressTab = btn.dataset.ptab;
    progressTabRenderLimit = WORD_LIST_PAGE_SIZE;
    renderProgressTab();
  };
});
document.getElementById('openChapterProgressBtn').onclick = () => {
  closeSettingsModal();
  showScreen('chapterProgress');
};
document.getElementById('chapterProgressBackBtn').onclick = () => {
  showScreen(screenBeforeSettings || 'home');
  openSettingsModal();
};
document.getElementById('openAddWordBtn').onclick = () => showScreen('addWord');
document.getElementById('addWordBackBtn').onclick = () => showScreen('wordDecks');
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !document.getElementById('settingsScreen').classList.contains('hidden')) {
    e.preventDefault();
    closeSettingsModal();
    return;
  }
  // Mac/desktop keyboard shortcuts — ignore when typing in a form field or holding modifiers
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;

  if (screen === 'quiz') {
    quizCtrl.handleKeydown(e);
  } else if (screen === 'flashcards') {
    flashcardsCtrl.handleKeydown(e);
  }
});
document.getElementById('wordDetailBackBtn').onclick = charNavBack;
document.getElementById('componentFamilyBackBtn').onclick = charNavBack;
document.getElementById('detailStrokeReplayBtn').onclick = () => {
  const c = document.getElementById('detailStrokeAnim');
  if (c._word) renderStrokeAnimation(c, c._word, undefined, c._animOpts);
};
document.getElementById('detailSpeed1xBtn').onclick = () => setStrokeAnimSpeed(1);
document.getElementById('detailSpeed2xBtn').onclick = () => setStrokeAnimSpeed(2);
document.querySelectorAll('#themeModeRow [data-theme-mode]').forEach((btn) => {
  btn.onclick = () => prefs.setThemeMode(btn.dataset.themeMode);
});
document.querySelectorAll('#dailyGoalRow [data-goal]').forEach((btn) => {
  btn.onclick = () => {
    prefs.setDailyGoal(btn.dataset.goal);
    renderHomeActionCard();
    renderWeeklyActivityChart();
  };
});
const dailyGoalCustomInput = document.getElementById('dailyGoalCustomInput');
dailyGoalCustomInput.onchange = (e) => {
  prefs.setDailyGoal(e.target.value);
  renderHomeActionCard();
  renderWeeklyActivityChart();
};
document.querySelectorAll('#paletteRow .mode-switch-btn').forEach((btn) => {
  btn.onclick = () => prefs.setPalette(btn.dataset.palette);
});
document.getElementById('autoPlaySoundToggle').onclick = () => prefs.toggleBoolPref('autoPlaySound', 'autoPlaySoundToggle');
let speechToastTimer = null;
function showSpeechNotice(message){
  const el = document.getElementById('speechToast');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(speechToastTimer);
  speechToastTimer = setTimeout(() => el.classList.add('hidden'), 5000);
}
function formatSpeechStatusText(st){
  if (!st.supported) return 'Speech synthesis unsupported in this browser.';
  if (st.voiceName) return `Voice: ${st.voiceName} (${st.voiceLang})`;
  if (st.totalVoiceCount === 0) return 'No system voices exposed in this browser view — try Chrome or Safari.';
  return 'Using default zh-CN voice (no dedicated Mandarin voice listed).';
}
function refreshSpeechStatusUI(note = ''){
  const el = document.getElementById('speechStatusLine');
  if (!el) return;
  const st = getSpeechStatus();
  el.textContent = note || formatSpeechStatusText(st);
}
onVoicesUpdated(() => refreshSpeechStatusUI());
onSpeechIssue((reason, st) => {
  refreshSpeechStatusUI();
  const hint = st.totalVoiceCount === 0
    ? 'Mandarin audio is unavailable in this embedded preview — open the app in Chrome or Safari for voice playback.'
    : `Mandarin audio failed (${reason}) — check browser sound or try Chrome/Safari.`;
  showSpeechNotice(hint);
});
document.getElementById('testSpeechBtn').onclick = () => {
  refreshSpeechStatusUI('Playing “你好”…');
  speak('你好', {
    onStart: () => refreshSpeechStatusUI(`✓ Playing (${getSpeechStatus().voiceName || 'zh-CN'})`),
    onEnd: () => {
      const st = getSpeechStatus();
      if (!st.lastError) refreshSpeechStatusUI(`✓ ${formatSpeechStatusText(st)}`);
    },
    onError: (reason) => {
      refreshSpeechStatusUI(`⚠ Audio blocked (${reason}) — open in Chrome or Safari`);
    },
  });
};
document.getElementById('sfxToggle').onclick = () => {
  prefs.toggleBoolPref('sfxEnabled', 'sfxToggle');
  if (prefs.state.sfxEnabled) playCorrectSfx(true);
};
document.getElementById('hardModeToggle').onclick = () => prefs.toggleBoolPref('hardMode', 'hardModeToggle');
document.getElementById('lookAlikeToggle').onclick = () => prefs.toggleBoolPref('lookAlikeChoices', 'lookAlikeToggle');
document.querySelectorAll('#hanziFontRow .mode-switch-btn').forEach((btn) => {
  btn.onclick = () => prefs.setHanziFont(btn.dataset.font);
});
function displayMeaning(w){
  return getDisplayMeaning(w, prefs.state.meaningLang);
}
function refreshActiveScreenForLanguage(){
  if (screen === 'wordDecks') renderList();
  else if (screen === 'wordDetail') renderWordDetail();
  else if (screen === 'flashcards') flashcardsCtrl.render();
  else if (screen === 'myProgress') renderProgress();
  else if (screen === 'reader' && readerCtrl) readerCtrl.render();
  else if (screen === 'results') quizCtrl.renderResults();
  else if (screen === 'componentFamily') renderComponentFamily();
  else if (screen === 'quiz') quizCtrl.refreshForLanguage();
}
document.querySelectorAll('#listenStyleRow [data-listen-style]').forEach((btn) => {
  btn.onclick = () => {
    prefs.setListeningChoiceStyle(btn.dataset.listenStyle);
    quizCtrl.refreshChoices();
  };
});
document.querySelectorAll('#meaningLangRow .mode-switch-btn').forEach((btn) => {
  btn.onclick = () => {
    prefs.setMeaningLang(btn.dataset.meaningLang);
    refreshActiveScreenForLanguage();
    if (pwaCtrl) pwaCtrl.refreshUpdateBannerLang();
  };
});
prefs.setupHanziFontMenu('qFontBtn', 'qFontMenu');
prefs.setupHanziFontMenu('flashcardFontBtn', 'flashcardFontMenu');
document.getElementById('appVersionBtn').textContent = `HanZiFox · Build ${APP_BUILD}`;
document.getElementById('appVersionBtn').onclick = () => {
  alert(`HanZiFox\nBuild ${APP_BUILD}\n\nWord lists:\nHSK1-6 — official HSK 3.0 vocabulary lists\nES1/ES2 — Easy Steps to Chinese 1/2 (textbooks)`);
};
/* ---------- backup: export & import progress + custom words as JSON ---------- */
function buildBackupPayload(){
  return createBackupPayload({
    build: APP_BUILD,
    words,
    statsMap,
    srsMap,
    chapterProgress,
    activityMap,
    statusMap,
    notesMap,
    knownComponents: manualKnownComponents,
    savedArticles,
    settings: prefs.toBackupSettings(),
  });
}
function applyBackupPayload(data){
  const check = validateBackupPayload(data);
  if (!check.ok) return check;
  words = normalizeImportedWords(data.words);
  statsMap = isPlainObject(data.statsMap) ? data.statsMap : {};
  srsMap = isPlainObject(data.srsMap) ? data.srsMap : {};
  chapterProgress = isPlainObject(data.chapterProgress) ? data.chapterProgress : {};
  activityMap = isPlainObject(data.activityMap) ? data.activityMap : {};
  statusMap = isPlainObject(data.statusMap) ? data.statusMap : {};
  notesMap = isPlainObject(data.notesMap) ? data.notesMap : {};
  manualKnownComponents = Array.isArray(data.knownComponents) ? data.knownComponents : [];
  savedArticles = Array.isArray(data.savedArticles) ? data.savedArticles : [];
  saveWords();
  saveStats();
  saveSrs();
  saveChapterProgress();
  saveActivity();
  saveStatusMap();
  saveNotesMap();
  saveKnownComponents();
  saveSavedArticles();
  prefs.applyBackupSettings(data.settings);
  clearRoundState();
  saveSession();
  migrateRenamedKeys();
  renderList();
  renderListFilterOptions();
  renderTagOptions();
  renderRoundSizeOptions();
  updateHomePoolCount();
  return { ok: true };
}
document.getElementById('exportBackupBtn').onclick = () => {
  const payload = buildBackupPayload();
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const dateStr = new Date().toISOString().slice(0, 10);
  const a = document.createElement('a');
  a.href = url;
  a.download = `hanzifox-backup-${dateStr}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
document.getElementById('importBackupBtn').onclick = () => {
  const input = document.getElementById('importBackupInput');
  input.value = '';
  input.click();
};
document.getElementById('importBackupInput').onchange = (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    let parsed;
    try { parsed = JSON.parse(String(reader.result || '')); }
    catch (err) { alert('Could not read backup file — invalid JSON.'); return; }
    const check = validateBackupPayload(parsed);
    if (!check.ok) { alert(check.error); return; }
    const wCount = Array.isArray(parsed.words) ? parsed.words.length : 0;
    const stCount = isPlainObject(parsed.statsMap) ? Object.keys(parsed.statsMap).length : 0;
    const srsCount = isPlainObject(parsed.srsMap) ? Object.keys(parsed.srsMap).length : 0;
    const actCount = isPlainObject(parsed.activityMap) ? Object.keys(parsed.activityMap).length : 0;
    const ok = confirm(
      `Import backup?\n\n`
      + `• ${wCount} custom word(s)\n`
      + `• ${stCount} quiz/writing stat record(s)\n`
      + `• ${srsCount} flashcard SRS record(s)\n`
      + `• ${actCount} daily check-in day(s)\n\n`
      + `This will replace your current local progress on this browser.`
    );
    if (!ok) return;
    const res = applyBackupPayload(parsed);
    if (!res.ok) { alert(res.error); return; }
    alert('Backup imported successfully.');
  };
  reader.onerror = () => alert('Failed to read the selected file.');
  reader.readAsText(file);
};

document.getElementById('checkUpdateBtn').onclick = async () => {
  if (!('serviceWorker' in navigator)) { alert('Updates aren\'t supported in this browser.'); return; }
  if (!navigator.onLine) { alert('You\'re offline — connect to the internet to check for updates.'); return; }
  if (pwaCtrl) {
    await pwaCtrl.applyUpdateNow();
    return;
  }
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((r) => r.unregister()));
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => !k.includes('fonts')).map((k) => caches.delete(k)));
  } catch (e) {}
  location.reload();
};

/* ---------- Quiz, Character Grid & Interactive Reader controllers ---------- */
const quizCtrl = createQuizController({
  getBuiltinLists: () => BUILTIN_LISTS,
  getActiveTags: () => activeTags,
  getCombinedPool: combinedPool,
  getFilteredPool: filteredPool,
  resolveRoundPool,
  doneCount,
  getRoundDoneKeys: () => roundDoneKeys,
  getRoundMissedKeys: () => roundMissedKeys,
  getQuizMode: () => quizMode,
  getScore: () => score,
  getTotal: () => total,
  getScreen: () => screen,
  getPrefsState: () => prefs.state,
  getNotesMap: () => notesMap,
  getKnownComponentSet,
  displayMeaning,
  badgeHTML,
  tintOf,
  primaryTag,
  renderKnownPartsStrip,
  buildWordRow,
  onIncrementScore: () => { score++; },
  onIncrementTotal: () => { total++; },
  bumpStat,
  recordActivity,
  saveSession,
  setWordNote,
  showScreen,
  openWordDetailFromQuiz: (word) => {
    charNavStack = [() => showScreen('quiz')];
    detailWord = word;
    showScreen('wordDetail');
  },
});
const flashcardsCtrl = createFlashcardsController({
  sessionKey: FLASHCARD_SESSION_KEY,
  getBasePool: basePool,
  getCombinedPool: combinedPool,
  getLearningPool: learningPool,
  getLearningList: () => learningList,
  setLearningList: (list) => { learningList = list; },
  getChapterProgress: () => chapterProgress,
  setChapterProgress,
  getScreen: () => screen,
  getPrefs: () => prefs,
  getNotesMap: () => notesMap,
  setWordNote,
  displayMeaning,
  badgeHTML,
  renderKnownPartsStrip,
  rateFlashcard,
  bumpStat,
  recordActivity,
  showScreen,
});
const charGridCtrl = createCharGridController({
  getCombinedPool: combinedPool,
  getStatusMap: () => statusMap,
  getMeaningLang: () => prefs.state.meaningLang,
  deckIconHTML,
  setWordStatus,
  batchSetWordStatus,
  openWordDetail: (w, from) => showWordDetail(w, from),
  startFlashcards: (pool, from, mode) => flashcardsCtrl.start(pool, { from, mode }),
  startPracticeRound,
});
const readerCtrl = createReaderController({
  getCombinedPool: combinedPool,
  getStatusMap: () => statusMap,
  getNotesMap: () => notesMap,
  getKnownComponents: getKnownComponentSet,
  getSavedArticles: () => savedArticles,
  getMeaningLang: () => prefs.state.meaningLang,
  setWordStatus,
  batchSetWordStatus,
  toggleSaveArticle,
  deleteSavedArticle,
  openWordDetail: (w, from) => showWordDetail(w, from),
  addCustomWord: ({ c, p, m, tags }) => {
    const existing = words.find((w) => w.c === c && w.m === m);
    if (!existing) words.push({ c, p, m, tags: tags && tags.length ? tags : ['untagged'] });
    saveWords();
    renderList();
    renderListFilterOptions();
    renderTagOptions();
  },
  startFlashcards: (pool, from, mode) => flashcardsCtrl.start(pool, { from, mode }),
  startPracticeRound,
});

function formatSyncTime(ts){
  if (!ts) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.round(diffSec / 60)}m ago`;
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
function renderCloudSyncUI(info){
  const badge = document.getElementById('cloudSyncBadge');
  const signedOutBox = document.getElementById('cloudSyncSignedOut');
  const signedInBox = document.getElementById('cloudSyncSignedIn');
  const signInBtn = document.getElementById('cloudSignInGoogleBtn');
  const syncNowBtn = document.getElementById('cloudSyncNowBtn');
  const noteEl = document.getElementById('cloudSyncNote');
  if (!badge || !signedOutBox || !signedInBox) return;

  badge.classList.remove('is-synced', 'is-syncing', 'is-error');
  const signedIn = !!info.user;
  signedOutBox.classList.toggle('hidden', signedIn);
  signedInBox.classList.toggle('hidden', !signedIn);

  if (signedIn) {
    document.getElementById('cloudUserName').textContent = info.user.displayName || 'Google Account';
    document.getElementById('cloudUserEmail').textContent = info.user.email || '';
    if (syncNowBtn) syncNowBtn.disabled = info.state === 'syncing';
  }
  if (signInBtn) {
    signInBtn.disabled = !info.configured || info.state === 'connecting';
  }

  if (!info.configured) {
    badge.textContent = 'Setup needed';
  } else if (info.state === 'connecting' || info.state === 'syncing') {
    badge.textContent = info.state === 'connecting' ? 'Signing in…' : 'Syncing…';
    badge.classList.add('is-syncing');
  } else if (info.state === 'synced') {
    const t = formatSyncTime(info.lastSyncedAt);
    badge.textContent = t ? `✓ Synced · ${t}` : '✓ Synced';
    badge.classList.add('is-synced');
  } else if (info.state === 'offline-queued') {
    badge.textContent = 'Offline · queued';
    badge.classList.add('is-syncing');
  } else if (info.state === 'error') {
    badge.textContent = 'Sync issue';
    badge.classList.add('is-error');
  } else {
    badge.textContent = 'Local only';
  }

  const noteText = info.note
    || (!info.configured ? 'To enable Cloud Sync, paste your Firebase web config into js/firebase-config.js.' : '');
  if (noteEl) {
    noteEl.textContent = noteText;
    noteEl.classList.toggle('hidden', !noteText);
  }
}
function applyCloudMergedPayload(data){
  suppressCloudSync = true;
  try {
    words = normalizeImportedWords(data.words);
    statsMap = isPlainObject(data.statsMap) ? data.statsMap : {};
    srsMap = isPlainObject(data.srsMap) ? data.srsMap : {};
    chapterProgress = isPlainObject(data.chapterProgress) ? data.chapterProgress : {};
    activityMap = isPlainObject(data.activityMap) ? data.activityMap : {};
    statusMap = isPlainObject(data.statusMap) ? data.statusMap : {};
    notesMap = isPlainObject(data.notesMap) ? data.notesMap : {};
    manualKnownComponents = Array.isArray(data.knownComponents) ? data.knownComponents : [];
    savedArticles = Array.isArray(data.savedArticles) ? data.savedArticles : [];
    saveWords();
    saveStats();
    saveSrs();
    saveChapterProgress();
    saveActivity();
    saveStatusMap();
    saveNotesMap();
    saveKnownComponents();
    saveSavedArticles();
    if (isPlainObject(data.settings)) prefs.applyBackupSettings(data.settings);
    migrateRenamedKeys();
    renderList();
    renderListFilterOptions();
    renderTagOptions();
    renderRoundSizeOptions();
    updateHomePoolCount();
    renderHomeActionCard();
    if (screen === 'myProgress') renderProgress();
    else if (screen === 'reader' && readerCtrl) readerCtrl.render();
    else if (screen === 'learningHome') renderLearningHome();
  } finally {
    suppressCloudSync = false;
  }
}

cloudSync = createCloudSyncController({
  buildLocalPayload: buildBackupPayload,
  applyMergedPayload: applyCloudMergedPayload,
  onStatusChange: renderCloudSyncUI,
});

document.getElementById('cloudSignInGoogleBtn').onclick = () => cloudSync.signInWithGoogle();
document.getElementById('cloudSyncNowBtn').onclick = () => cloudSync.syncNow({ forcePull: true });
document.getElementById('cloudSignOutBtn').onclick = () => cloudSync.signOutUser();
document.getElementById('cloudDeleteBtn').onclick = () => {
  const ok = confirm(
    'Delete your cloud sync data and Firebase account?\n\n'
    + 'Your local progress on this device will stay safe, and you can continue studying offline.'
  );
  if (ok) cloudSync.deleteCloudAccount();
};

/* ---------- init ---------- */
initSpeech();
bindInteractiveFoxes();
pwaCtrl = setupPwaController({
  getMeaningLang: () => prefs.state.meaningLang,
  appBuild: APP_BUILD,
});
prefs.loadAll();
loadStats();
loadSrs();
loadActivity();
loadExtraLearningData();
loadChapterProgress();
activeTags = new Set(['HSK1']); // default to HSK1 so Play is 1-tap ready like AI Studio
loadSession(); // may override score/total/activeTags/roundSize/roundKeys with a resumed session
migrateRenamedKeys();
loadWords();
cloudSync.init();
// resume straight into an unfinished round/flashcard session on reload instead of always
// landing on Home; newQuestion()/showScreen already handle re-rolling an invalid quiz round,
// jumping to Results if it was already complete, or falling back to Home if the pool's too
// small now. If both a quiz round and a flashcard session are pending, prefer whichever one
// was actually active most recently (see LAST_STUDY_MODE_KEY in showScreen).
const launchMode = (() => {
  try { return new URLSearchParams(window.location.search).get('mode'); } catch (e) { return null; }
})();
const flashcardResumed = flashcardsCtrl.loadSession();
const lastStudyMode = localStorage.getItem(LAST_STUDY_MODE_KEY);
if (launchMode === 'learning') {
  showScreen('learningHome');
} else if (launchMode === 'quiz') {
  showScreen('home');
} else if (flashcardResumed && (lastStudyMode === 'flashcards' || !roundKeys)) {
  showScreen('flashcards');
} else if (roundKeys) {
  showScreen('quiz');
} else {
  showScreen('home');
}

// offline support: cache name is tied to APP_BUILD (see sw.js), so bumping the usual ?v= is
// all that's needed to invalidate stale cached assets
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`sw.js?v=${APP_BUILD}`).catch(() => {});
  });
}
