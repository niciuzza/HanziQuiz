import { detone, spacedPinyin } from './js/pinyin.js';
import { SRS_LEVELS, srsBadgeHTML, computeNextSrs, isSrsDue, formatSrsDue } from './js/srs.js';
import {
  escapeHTML, statKey, pickRandom, rollRoundKeys, clusterSenses,
  pickDistractors as selectDistractors, weightedPick,
  RENAMED_STAT_KEYS, migrateStatsAndSrs,
} from './js/quiz-logic.js';
import {
  isPlainObject, buildBackupPayload as createBackupPayload,
  validateBackupPayload, normalizeImportedWords,
} from './js/backup.js';
import { formatDateKey, computeCheckinStats, buildHeatmapWeeks } from './js/activity.js';
import {
  renderStrokeAnimation, setStrokeAnimSpeed,
  startInlineWriteQuiz, teardownInlineWrite, getInlineWriteKey,
} from './js/writing.js';
import {
  charPieces, componentGloss, componentPinyin, charsWithComponent,
  hasComponentFamily, wordsWithComponent,
  buildCharBreakdownElement, buildComponentUsageElement,
} from './js/composition.js';
import { createPrefsController } from './js/prefs.js';
import {
  initSpeech, speak, stopSpeech, getSpeechStatus, onSpeechIssue, onVoicesUpdated,
} from './js/speech.js';
import { setupPwaController } from './js/pwa.js';
import {
  playCorrectSfx, playComboSfx, playSoftMissSfx, playFlipSfx, playCompleteSfx,
} from './js/sfx.js';
import {
  deriveWordStatus, computeKnownComponentSet, knownPartsForWord,
  getDeckUnits, computeDeckCoverage,
} from './js/learning.js';
import { createCharGridController } from './js/char-grid-ui.js';
import { createReaderController } from './js/reader-ui.js';
import { getDisplayMeaning, getThaiMeaning } from './js/i18n-th.js';
import {
  replayAnim, spawnConfettiBurst, spawnFloatingScore, bindInteractiveFoxes,
} from './js/motion.js';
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

/* ---------- writing input mode & typing check (HanziWriter helpers live in js/writing.js) ---------- */
function setWritingInputMode(mode){
  prefs.setWritingInputMode(mode);
  teardownInlineWrite();
  if (screen === 'flashcards') renderFlashcard();
}
let flashcardTypeChecked = false;
function resetFlashcardTyping(){
  flashcardTypeChecked = false;
  const input = document.getElementById('flashcardTypeInput');
  const msg = document.getElementById('flashcardTypeMsg');
  if (input) input.value = '';
  if (msg) msg.textContent = '';
}
function submitTypedCharacters(e){
  if (e) e.preventDefault();
  const w = flashcardPool[flashcardIndex];
  if (!w || flashcardRevealed) return;
  const input = document.getElementById('flashcardTypeInput');
  const msg = document.getElementById('flashcardTypeMsg');
  const typed = input.value.replace(/\s+/g, '');
  if (!typed) { msg.textContent = 'Type the characters first.'; return; }
  const correct = typed === w.c.replace(/\s+/g, '');
  bumpStat(w.c, w.m, correct ? 'writeCorrect' : 'writeWrong');
  recordActivity();
  if (correct) playCorrectSfx(prefs.state.sfxEnabled);
  else {
    playSoftMissSfx(prefs.state.sfxEnabled);
    replayAnim(document.getElementById('writeStage'), 'anim-shake', 340);
  }
  msg.textContent = correct ? '' : `Not quite — you wrote ${input.value.trim()}`;
  msg.classList.toggle('ok', correct);
  flashcardTypeChecked = true;
  revealFlashcard();
}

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
let score = 0, total = 0, lastWord = null, currentQuizWord = null;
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
let quizCombo = 0;
let quizBestCombo = 0;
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
let screenBeforeFlashcards = 'learningHome';
let quizAutoAdvanceTimer = null;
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
let flashcardPool = [];
let flashcardIndex = 0;
let flashcardRevealed = false;
// 'char' (default): card shows the hanzi first, reveals pinyin+meaning — for recognizing a
// character you already know. 'writing': card shows meaning+pinyin first (with audio), reveals
// the hanzi as the answer — for writing-practice, where you write the character on paper before
// checking. Session-only, like learningChapters/learningCumulative — not persisted to localStorage.
let flashcardMode = 'char';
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
  quizCombo = 0; quizBestCombo = 0;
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
      dueBtn.onclick = () => {
        screenBeforeFlashcards = 'home';
        flashcardMode = 'char';
        startFlashcards(dueWords);
      };
    } else if (covAll.learningWords.length > 0) {
      dueBtn.textContent = `🌱 Study ${covAll.learningWords.length} learning`;
      dueBtn.onclick = () => {
        screenBeforeFlashcards = 'home';
        flashcardMode = 'char';
        startFlashcards(covAll.learningWords.slice(0, 20));
      };
    } else {
      dueBtn.textContent = '🗂️ Quick 10 Flashcards';
      dueBtn.onclick = () => {
        screenBeforeFlashcards = 'home';
        flashcardMode = 'char';
        startFlashcards(pickHomeLauncherPool(10));
      };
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
document.getElementById('learningStartBtn').onclick = () => { screenBeforeFlashcards = 'learningHome'; flashcardMode = 'char'; startFlashcards(); };
document.getElementById('learningListenBtn').onclick = () => startPracticeRound(learningPool(), 'listening');
document.getElementById('learningQuizBtn').onclick = () => startPracticeRound(learningPool(), 'reading');
document.getElementById('learningReviewDueBtn').onclick = () => { screenBeforeFlashcards = 'learningHome'; flashcardMode = 'char'; startFlashcards(studiedPoolForList(learningList).filter(isDue)); };
document.getElementById('learningWritingBtn').onclick = () => { screenBeforeFlashcards = 'learningHome'; flashcardMode = 'writing'; startFlashcards(); };

/* ---------- Learning Mode: flashcards ---------- */
// unlike the quiz round (whose progress is derivable from statsMap + roundKeys alone),
// flashcard position/reveal state has nowhere else to live, so it needs its own explicit
// session snapshot to survive a reload — stores statKeys rather than full word objects so it
// stays valid even if word data changes between saves
function saveFlashcardSession(){
  try {
    localStorage.setItem(FLASHCARD_SESSION_KEY, JSON.stringify({
      poolKeys: flashcardPool.map(w => statKey(w.c, w.m)),
      index: flashcardIndex,
      revealed: flashcardRevealed,
      learningList,
      mode: flashcardMode,
    }));
  } catch (e) {}
}
function loadFlashcardSession(){
  try {
    const raw = localStorage.getItem(FLASHCARD_SESSION_KEY);
    if (!raw) return false;
    const s = JSON.parse(raw);
    if (!Array.isArray(s.poolKeys) || s.poolKeys.length === 0) return false;
    if (!(s.index < s.poolKeys.length)) return false; // already finished this session
    const byKey = new Map(combinedPool().map(w => [statKey(w.c, w.m), w]));
    const pool = s.poolKeys.map(k => byKey.get(k)).filter(Boolean);
    if (pool.length === 0) return false;
    flashcardPool = pool;
    flashcardIndex = Math.min(s.index || 0, pool.length - 1);
    flashcardRevealed = !!s.revealed;
    if (s.learningList) learningList = s.learningList;
    if (s.mode === 'char' || s.mode === 'writing') flashcardMode = s.mode;
    return true;
  } catch (e) {
    return false;
  }
}
function startFlashcards(pool = learningPool()){
  if (pool.length === 0) return;
  cancelFlashcardExit();
  flashcardPool = pickRandom(pool, pool.length, null);
  flashcardIndex = 0;
  flashcardRevealed = false;
  resetFlashcardTyping();
  saveFlashcardSession();
  showScreen('flashcards');
}
function renderFlashcard(){
  const card = document.getElementById('flashcardCard');
  const writeStage = document.getElementById('writeStage');
  const doneBox = document.getElementById('flashcardDone');
  const rateSection = document.getElementById('flashcardRateSection');
  const writingRateRow = document.getElementById('flashcardWritingRateRow');
  const hint = document.getElementById('flashcardRevealHint');
  const revealBtn = document.getElementById('flashcardRevealBtn');
  const nextBtn = document.getElementById('flashcardNextBtn');
  const progressFill = document.getElementById('flashcardProgressFill');

  if (flashcardIndex >= flashcardPool.length) {
    teardownInlineWrite();
    card.classList.add('hidden');
    writeStage.classList.add('hidden');
    hint.classList.add('hidden');
    rateSection.classList.add('hidden');
    writingRateRow.classList.add('hidden');
    revealBtn.classList.add('hidden');
    nextBtn.classList.add('hidden');
    doneBox.classList.remove('hidden');
    playCompleteSfx(prefs.state.sfxEnabled);
    replayAnim(doneBox.querySelector('.done-fox'), 'anim-fox-hop', 560);
    spawnConfettiBurst(doneBox);
    if (progressFill) progressFill.style.width = '100%';
    document.getElementById('flashcardDoneText').textContent =
      `You've reviewed all ${flashcardPool.length} word${flashcardPool.length === 1 ? '' : 's'} in this selection.`;
    document.getElementById('flashcardPositionText').textContent = '';
    document.getElementById('flashcardTags').innerHTML = '';
    // offer to advance the "studied through" marker (Settings > Chapter progress) only if this
    // session actually reached further than it — never offered to move it backward, and never
    // shown at all for a session with no chapter context (e.g. reviewing a mixed word list)
    const markBtn = document.getElementById('flashcardMarkLearnedBtn');
    const maxChapter = learningList
      ? Math.max(0, ...flashcardPool.map(w => (w.tags.includes(learningList) && w.chapters[learningList]) || 0))
      : 0;
    const currentProgress = learningList ? (chapterProgress[learningList] || 0) : 0;
    if (learningList && maxChapter > currentProgress) {
      markBtn.textContent = `Mark ${learningList} chapter ${maxChapter} as learned`;
      markBtn.classList.remove('hidden');
      markBtn.onclick = () => {
        setChapterProgress(learningList, maxChapter);
        markBtn.classList.add('hidden');
      };
    } else {
      markBtn.classList.add('hidden');
    }
    return;
  }

  doneBox.classList.add('hidden');
  const w = flashcardPool[flashcardIndex];
  const pct = flashcardPool.length ? Math.round((flashcardIndex / flashcardPool.length) * 100) : 0;
  if (progressFill) progressFill.style.width = `${pct}%`;
  document.getElementById('flashcardPositionText').textContent = `${flashcardIndex + 1} / ${flashcardPool.length}`;

  const wordChapter = w.chapters[learningList];
  const chapterBadge = wordChapter ? `<span class="badge other">Ch ${wordChapter}</span>` : '';
  document.getElementById('flashcardTags').innerHTML = w.tags.map(badgeHTML).join('') + chapterBadge;

  const writing = flashcardMode === 'writing';
  const typing = writing && prefs.state.writingInputMode === 'type';
  const example = findDisambiguationExample(w);
  const strokeAnim = document.getElementById('flashcardStrokeAnim');
  const strokeControls = document.getElementById('flashcardStrokeControls');

  if (!writing) {
    teardownInlineWrite();
    strokeAnim._demoFor = null;
    strokeAnim.innerHTML = '';
    strokeAnim._hwToken = (strokeAnim._hwToken || 0) + 1;

    card.classList.remove('hidden');
    writeStage.classList.add('hidden');
    document.getElementById('flashcardChar').textContent = w.c;
    document.getElementById('flashcardPinyin').textContent = spacedPinyin(w.p);
    document.getElementById('flashcardMeaning').textContent = displayMeaning(w);
    document.getElementById('flashcardSpeakBtn').onclick = (e) => { e.stopPropagation(); speak(w.c); };
    const disambigEl = document.getElementById('flashcardDisambig');
    disambigEl.classList.toggle('hidden', !example);
    if (example) disambigEl.innerHTML = `as in <b>${escapeHTML(example.c)}</b>`;

    document.getElementById('flashcardRevealInfo').classList.toggle('hidden', !flashcardRevealed);
    document.getElementById('flashcardFlipCta').classList.toggle('hidden', flashcardRevealed);
    if (flashcardRevealed) {
      renderKnownPartsStrip('flashcardKnownParts', w.c);
      const fcKey = statKey(w.c, w.m);
      const curNote = notesMap[fcKey] || '';
      const noteBtn = document.getElementById('flashcardNoteBtn');
      const noteEd = document.getElementById('flashcardNoteEditor');
      const noteIn = document.getElementById('flashcardNoteInput');
      const noteSave = document.getElementById('flashcardNoteSaveBtn');
      noteEd.classList.add('hidden');
      noteBtn.textContent = curNote ? `📝 ${curNote}` : '📝 + Add memory note';
      noteBtn.classList.toggle('has-note', !!curNote);
      noteBtn.onclick = (e) => {
        e.stopPropagation();
        noteIn.value = notesMap[fcKey] || '';
        noteEd.classList.toggle('hidden');
        if (!noteEd.classList.contains('hidden')) noteIn.focus();
      };
      noteEd.onclick = (e) => e.stopPropagation();
      const saveFcNote = () => {
        setWordNote(fcKey, noteIn.value);
        noteEd.classList.add('hidden');
        const nextNote = notesMap[fcKey] || '';
        noteBtn.textContent = nextNote ? `📝 ${nextNote}` : '📝 + Add memory note';
        noteBtn.classList.toggle('has-note', !!nextNote);
      };
      noteSave.onclick = (e) => { e.stopPropagation(); saveFcNote(); };
      noteIn.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); saveFcNote(); } };
    }
    rateSection.classList.toggle('hidden', !flashcardRevealed);
    writingRateRow.classList.add('hidden');
    revealBtn.classList.add('hidden');
    nextBtn.classList.add('hidden');
    hint.classList.add('hidden');
    return;
  }

  // Inline Write Mode
  card.classList.add('hidden');
  writeStage.classList.remove('hidden');
  rateSection.classList.add('hidden');

  document.getElementById('writePromptPinyin').textContent = spacedPinyin(w.p);
  document.getElementById('writePromptMeaning').textContent = displayMeaning(w);
  const writeDisambig = document.getElementById('writePromptDisambig');
  writeDisambig.classList.toggle('hidden', !example || !flashcardRevealed);
  if (example) writeDisambig.innerHTML = `as in <b>${escapeHTML(example.c)}</b>`;
  document.getElementById('writeSpeakBtn').onclick = () => speak(w.c);

  const modeBtn = document.getElementById('flashcardInputModeBtn');
  modeBtn.classList.toggle('hidden', flashcardRevealed);
  modeBtn.textContent = typing ? '✍️' : '⌨️';
  modeBtn.setAttribute('aria-label', typing ? 'Switch to drawing the character' : 'Switch to typing characters');

  const canvasCard = document.getElementById('writeCanvasCard');
  const slotsEl = document.getElementById('writeCharSlots');
  const typeForm = document.getElementById('flashcardTypeForm');
  const revealCard = document.getElementById('writeRevealCard');
  const fallbackEl = document.getElementById('writeOfflineFallback');

  if (!flashcardRevealed) {
    strokeAnim._demoFor = null;
    strokeAnim.innerHTML = '';
    strokeAnim._hwToken = (strokeAnim._hwToken || 0) + 1;
    strokeControls.classList.add('hidden');
    revealCard.classList.add('hidden');
    writingRateRow.classList.add('hidden');
    nextBtn.classList.add('hidden');
    revealBtn.classList.remove('hidden');

    if (typing) {
      teardownInlineWrite();
      canvasCard.classList.add('hidden');
      slotsEl.classList.add('hidden');
      typeForm.classList.remove('hidden');
      hint.textContent = 'Type the characters — needs a Chinese keyboard on this device';
      hint.classList.remove('hidden');
    } else {
      typeForm.classList.add('hidden');
      hint.classList.add('hidden');
      canvasCard.classList.remove('hidden');
      const key = statKey(w.c, w.m);
      if (getInlineWriteKey() !== key) {
        const idxAtStart = flashcardIndex;
        startInlineWriteQuiz(w, {
          isActive: () => flashcardIndex === idxAtStart && !flashcardRevealed,
          onWordComplete: (clean) => rateWritingAndAdvance(clean),
        });
      }
    }
  } else {
    teardownInlineWrite();
    canvasCard.classList.add('hidden');
    slotsEl.classList.add('hidden');
    typeForm.classList.add('hidden');
    revealBtn.classList.add('hidden');
    hint.classList.add('hidden');
    revealCard.classList.remove('hidden');

    writingRateRow.classList.toggle('hidden', flashcardTypeChecked);
    nextBtn.classList.toggle('hidden', !flashcardTypeChecked);

    document.getElementById('writeFallbackChar').textContent = w.c;
    document.getElementById('writeFallbackPinyin').textContent = spacedPinyin(w.p);
    document.getElementById('writeFallbackMeaning').textContent = displayMeaning(w);
    const writeNoteEl = document.getElementById('writeNoteDisplay');
    const writeNote = notesMap[statKey(w.c, w.m)] || '';
    writeNoteEl.classList.toggle('hidden', !writeNote);
    if (writeNote) writeNoteEl.textContent = `📝 ${writeNote}`;

    const key = statKey(w.c, w.m);
    if (strokeAnim._demoFor !== key) {
      strokeAnim._demoFor = key;
      fallbackEl.classList.add('hidden');
      strokeAnim.classList.remove('hidden');
      renderStrokeAnimation(strokeAnim, w, (ok) => {
        strokeControls.classList.toggle('hidden', !ok);
        fallbackEl.classList.toggle('hidden', ok);
      }, { large: true, hideMeaning: true });
    }
  }
}
function revealFlashcard(){
  if (flashcardRevealed || flashcardIndex >= flashcardPool.length) return;
  flashcardRevealed = true;
  saveFlashcardSession();
  if (flashcardMode !== 'writing') playFlipSfx(prefs.state.sfxEnabled);
  renderFlashcard();
  if (flashcardMode !== 'writing') {
    replayAnim(document.getElementById('flashcardCard'), 'anim-card-flip', 340);
    replayAnim(document.getElementById('flashcardRevealInfo'), 'anim-reveal-up', 220);
    replayAnim(document.getElementById('flashcardRateSection'), 'anim-reveal-up', 220);
  } else {
    replayAnim(document.getElementById('writeRevealCard'), 'anim-reveal-up', 220);
  }
  if (prefs.state.autoPlaySound) speak(flashcardPool[flashcardIndex].c);
}
let flashcardExiting = false;
let flashcardExitTimer = null;
function cancelFlashcardExit(){
  clearTimeout(flashcardExitTimer);
  flashcardExitTimer = null;
  flashcardExiting = false;
  const card = document.getElementById('flashcardCard');
  if (card) card.classList.remove('card-exit-left', 'card-exit-up', 'card-exit-right');
}
function nextFlashcard(){
  flashcardIndex++;
  flashcardRevealed = false;
  resetFlashcardTyping();
  saveFlashcardSession();
  renderFlashcard();
  if (flashcardIndex < flashcardPool.length) {
    const target = flashcardMode === 'writing'
      ? document.getElementById('writeStage')
      : document.getElementById('flashcardCard');
    replayAnim(target, 'anim-card-slide', 260);
  }
}
// a rating button both records the self-assessment (which reschedules the word's next
// review per the Ebbinghaus-style day intervals) and advances to the next card in one tap
function rateAndAdvance(rating){
  if (flashcardExiting || flashcardIndex >= flashcardPool.length) return;
  const w = flashcardPool[flashcardIndex];
  rateFlashcard(w, rating);
  if (rating === 'unknown') playSoftMissSfx(prefs.state.sfxEnabled);
  else playCorrectSfx(prefs.state.sfxEnabled);
  const card = document.getElementById('flashcardCard');
  const exitCls = rating === 'unknown' ? 'card-exit-left' : rating === 'hesitant' ? 'card-exit-up' : 'card-exit-right';
  flashcardExiting = true;
  card.classList.add(exitCls);
  flashcardExitTimer = setTimeout(() => {
    flashcardExitTimer = null;
    card.classList.remove('card-exit-left', 'card-exit-up', 'card-exit-right');
    flashcardExiting = false;
    nextFlashcard();
  }, 170);
}
// writing mode uses a plain correct/wrong mark instead of the char mode's SRS rating, tracked
// in its own writeCorrect/writeWrong fields (see getStats) rather than the quiz correct/wrong
// fields — recognizing a word in quiz and actually being able to write it are different skills,
// and conflating them would make a word look "Mastered" from quiz alone even if unwritable
function rateWritingAndAdvance(correct){
  const w = flashcardPool[flashcardIndex];
  bumpStat(w.c, w.m, correct ? 'writeCorrect' : 'writeWrong');
  recordActivity();
  if (correct) playCorrectSfx(prefs.state.sfxEnabled);
  else playSoftMissSfx(prefs.state.sfxEnabled);
  nextFlashcard();
}
// In writing mode the card is full of things to tap — the boxes that open the writing panel,
// the pinyin input — so a tap on the card cannot also mean "give up and show me". That mode
// gets an explicit button instead; character mode keeps the tap it has always had.
const fcCardEl = document.getElementById('flashcardCard');
fcCardEl.onclick = () => { if (flashcardMode !== 'writing') revealFlashcard(); };
let fcTouchStartX = null;
fcCardEl.addEventListener('touchstart', (e) => {
  if (flashcardMode !== 'writing' && flashcardRevealed && e.touches && e.touches[0]) {
    fcTouchStartX = e.touches[0].clientX;
  }
}, { passive: true });
fcCardEl.addEventListener('touchend', (e) => {
  if (fcTouchStartX === null || !flashcardRevealed || flashcardMode === 'writing') {
    fcTouchStartX = null;
    return;
  }
  const endX = (e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0].clientX : fcTouchStartX;
  const dx = endX - fcTouchStartX;
  fcTouchStartX = null;
  if (dx > 75) rateAndAdvance('instant');
  else if (dx < -75) rateAndAdvance('unknown');
}, { passive: true });
document.getElementById('flashcardRevealBtn').onclick = revealFlashcard;
document.getElementById('flashcardRateUnknownBtn').onclick = () => rateAndAdvance('unknown');
document.getElementById('flashcardRateHesitantBtn').onclick = () => rateAndAdvance('hesitant');
document.getElementById('flashcardRateInstantBtn').onclick = () => rateAndAdvance('instant');
document.getElementById('flashcardWritingWrongBtn').onclick = () => rateWritingAndAdvance(false);
document.getElementById('flashcardWritingCorrectBtn').onclick = () => rateWritingAndAdvance(true);
document.getElementById('flashcardRestartBtn').onclick = () => startFlashcards(flashcardPool);
document.getElementById('flashcardBackBtn').onclick = () => showScreen(screenBeforeFlashcards);
document.getElementById('flashcardBackToPickerBtn').onclick = () => showScreen(screenBeforeFlashcards);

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
  quizCombo = 0; quizBestCombo = 0;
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
    onPractice = () => { screenBeforeFlashcards = 'myProgress'; flashcardMode = 'char'; startFlashcards(items.slice(0, 30)); };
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
    onPractice = () => { screenBeforeFlashcards = 'myProgress'; flashcardMode = 'char'; startFlashcards(items); };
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
    onPractice = () => { screenBeforeFlashcards = 'myProgress'; flashcardMode = 'writing'; startFlashcards(items); };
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

/* ---------- quiz logic (pure helpers imported from js/quiz-logic.js) ---------- */
const HSK_LEVEL_ORDER = ['HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6'];

// for a genuinely polyphonic single character (per clusterSenses, same definition hard mode
// uses), find a compound word elsewhere in the pool that uses this exact reading, so a
// flashcard for e.g. 乐/yuè "music" can show "as in 音乐" instead of looking like an unexplained
// duplicate of the 乐/lè "happy" card. spacedPinyin already splits a compound's merged pinyin
// into one syllable per character (see README's pinyin splitter notes), which is what lets this
// line the found word's syllable up against this specific reading.
function findDisambiguationExample(w){
  const chars = [...w.c];
  if (chars.length !== 1) return null;
  const pool = basePool();
  const siblings = pool.filter(x => x.c === w.c);
  if (clusterSenses(siblings).length < 2) return null;
  const candidates = pool.filter(x => x.c.length > 1 && x.c.includes(w.c));
  for (const cand of candidates) {
    const candChars = [...cand.c];
    const idx = candChars.indexOf(w.c);
    const syllables = spacedPinyin(cand.p).split(' ');
    if (idx !== -1 && syllables[idx] && syllables[idx].toLowerCase() === w.p.toLowerCase()) {
      return cand;
    }
  }
  return null;
}

// hard mode looks for a character's other senses beyond just the current round's pool: pick
// HSK1..the highest HSK level currently selected on Home, cumulatively, regardless of which
// levels are actually toggled on (e.g. selecting only HSK3 still checks HSK1-3, since a learner
// at HSK3 already knows lower levels) — plus ES1 too, if it's currently active. There's no
// special ES1 exclusion: clusterSenses already merges genuine duplicates (identical pinyin or
// meaning) into a single sense regardless of source, so mixing HSK+ES1 doesn't double up
// near-identical entries — only real polyphones (different pinyin AND different meaning, from
// any source) end up as separate required senses. If no HSK level is selected at all (e.g.
// ES1-only or custom-only), falls back to the round's own pool, unchanged from before.
function senseLookupPool(roundPool){
  let maxIdx = -1;
  activeTags.forEach(t => {
    const idx = HSK_LEVEL_ORDER.indexOf(t);
    if (idx > maxIdx) maxIdx = idx;
  });
  if (maxIdx === -1) return roundPool;
  const levels = new Set(HSK_LEVEL_ORDER.slice(0, maxIdx + 1));
  Object.keys(BUILTIN_LISTS).forEach(t => {
    if (t.startsWith('ES') && activeTags.has(t)) levels.add(t);
  });
  return combinedPool().filter(w => w.tags.some(t => levels.has(t)));
}

// the set of pool entries a question must require selecting for `word`'s character — just
// [word] unless hard mode is on and its character genuinely has multiple senses in the lookup
// pool. Only ever expands the *quiz* behavior — normal (non-hard) mode always returns [word],
// so a word's meaning always matches exactly the level it was picked from, never substituted.
function requiredSensesFor(word, pool){
  if (!prefs.state.hardMode) return [word];
  const lookupPool = senseLookupPool(pool);
  let sameChar = lookupPool.filter(w => w.c === word.c);
  if (!sameChar.includes(word)) sameChar = [...sameChar, word];
  if (sameChar.length < 2) return [word];
  const clusters = clusterSenses(sameChar);
  if (clusters.length < 2) return [word];
  return clusters.map(cl => cl.includes(word) ? word : cl[0]);
}

// every component of `word`, each character counting as a component of itself so 妈 and 马
// register as related even though 马's own decomposition shares nothing with 妈's
function wordComponents(word){
  const pieces = new Map();
  Array.from(word.c).forEach(ch => {
    [ch, ...charPieces(ch)].forEach(p => pieces.set(p, charsWithComponent(p).size || 1));
  });
  return pieces;
}
function pickDistractors(pool, word, n, extra = {}){
  return selectDistractors(pool, word, n, {
    lookAlikeChoices: prefs.state.lookAlikeChoices,
    getWordComponents: wordComponents,
    avoidHomophones: !!extra.avoidHomophones,
  });
}

function playListeningAudio(text, rate = 0.9){
  const btn = document.getElementById('quizListenPlayBtn');
  if (btn) btn.classList.add('is-playing');
  speak(text, {
    rate,
    onStart: () => { if (btn) btn.classList.add('is-playing'); },
    onEnd: () => { if (btn) btn.classList.remove('is-playing'); },
    onError: () => { if (btn) btn.classList.remove('is-playing'); },
  });
}

function syncQuizComboUI(){
  const pill = document.getElementById('quizComboPill');
  const text = document.getElementById('quizComboText');
  if (!pill || !text) return;
  const show = quizCombo >= 2;
  pill.classList.toggle('hidden', !show);
  if (show) {
    text.textContent = `🔥 x${quizCombo}`;
    replayAnim(pill, 'anim-pop', 300);
  }
}

let currentQuizChoiceWords = [];
let currentQuizRequiredWords = [];

function newQuestion(){
  const taggedPool = filteredPool();
  if (taggedPool.length < 6) {
    // shouldn't normally reach the quiz screen in this state (Home disables Start), but bail out safely
    showScreen('home');
    return;
  }
  const pool = resolveRoundPool(taggedPool);
  const done = doneCount(pool);
  document.getElementById('quizPositionText').textContent = `${done} / ${pool.length}`;
  document.getElementById('quizProgressFill').style.width = pool.length ? `${(done / pool.length) * 100}%` : '0%';
  document.getElementById('scoreOut').textContent = score;
  syncQuizComboUI();

  // once a word is answered correctly it's "done" and stops appearing as a question this round;
  // wrong/don't-know words keep coming back until they're answered correctly
  if (done === pool.length) {
    showScreen('results');
    return;
  }

  clearTimeout(quizAutoAdvanceTimer);
  quizAutoAdvanceTimer = null;
  const questionBox = document.getElementById('questionBox');
  questionBox.querySelectorAll('.hzq-score-float, .hzq-confetti-host').forEach((n) => n.remove());
  questionBox.classList.remove('revealed', 'correct', 'wrong', 'anim-correct-pulse', 'anim-shake');
  replayAnim(questionBox, 'anim-card-slide', 260);
  questionBox.onclick = null;
  const feedback = document.getElementById('feedback');
  feedback.textContent = '';
  feedback.className = 'feedback';
  document.getElementById('quizRevealActions').classList.add('hidden');
  document.getElementById('quizMetaList').classList.add('hidden');
  const quizNextBtn = document.getElementById('quizNextBtn');
  quizNextBtn.classList.add('hidden');
  quizNextBtn.onclick = null;
  const dontKnowWrap = document.getElementById('dontKnowWrap');
  const dontKnowBtn = document.getElementById('dontKnowBtn');
  dontKnowBtn.disabled = false;
  dontKnowWrap.classList.remove('hidden');

  const candidates = pool.filter(w => !roundDoneKeys.has(statKey(w.c, w.m)));
  const word = weightedPick(candidates, lastWord);
  currentQuizWord = word;
  lastWord = statKey(word.c, word.m);

  const isListening = quizMode === 'listening';
  const listenBar = document.getElementById('quizListenBar');
  const listenPrompt = document.getElementById('quizListenPrompt');
  const listenPlayBtn = document.getElementById('quizListenPlayBtn');
  const listenSlowBtn = document.getElementById('quizListenSlowBtn');
  const qMain = document.getElementById('qMain');
  qMain.textContent = word.c;
  qMain.classList.toggle('hidden', isListening);
  listenBar.classList.toggle('hidden', !isListening);
  listenPrompt.classList.toggle('hidden', !isListening);
  questionBox.classList.toggle('is-listening', isListening);
  listenPlayBtn.classList.remove('is-playing');
  if (isListening) {
    listenPlayBtn.onclick = (e) => { e.stopPropagation(); playListeningAudio(word.c, 0.9); };
    listenSlowBtn.onclick = (e) => { e.stopPropagation(); playListeningAudio(word.c, 0.65); };
    playListeningAudio(word.c, 0.9);
  } else {
    listenPlayBtn.onclick = null;
    listenSlowBtn.onclick = null;
  }

  document.getElementById('qTags').innerHTML = word.tags.map(badgeHTML).join('');

  // hard mode: a genuinely polyphonic character (see clusterSenses) requires selecting every
  // one of its senses, not just `word` — degrades to [word] (today's single-answer behavior)
  // whenever hard mode is off, in Listening mode (single spoken pronunciation), or when the
  // character only has one sense in this pool
  const requiredWords = isListening ? [word] : requiredSensesFor(word, pool);
  currentQuizRequiredWords = requiredWords;
  const isMultiSense = requiredWords.length > 1;
  const selected = new Set(); // statKeys of currently-tapped cells, multi-sense mode only

  const multiSelectHint = document.getElementById('multiSelectHint');
  multiSelectHint.classList.toggle('hidden', !isMultiSense);
  if (isMultiSense) multiSelectHint.textContent = `This word has ${requiredWords.length} meanings — select all that apply`;

  const submitBtn = document.getElementById('submitAnswerBtn');
  submitBtn.classList.toggle('hidden', !isMultiSense);
  submitBtn.disabled = true;

  const hintBtn = document.getElementById('hintBtn');
  const hintText = document.getElementById('hintText');
  const quizKnownParts = document.getElementById('quizKnownParts');
  const quizNoteDisplay = document.getElementById('quizNoteDisplay');
  const quizNoteEditor = document.getElementById('quizNoteEditor');
  hintText.textContent = '';
  hintText.classList.add('hidden');
  quizKnownParts.innerHTML = '';
  quizKnownParts.classList.add('hidden');
  quizNoteDisplay.textContent = '';
  quizNoteDisplay.classList.add('hidden');
  quizNoteEditor.classList.add('hidden');
  const wordNoteKey = statKey(word.c, word.m);
  const hasHint = requiredWords.some(w => w.topic || w.pos)
    || !!notesMap[wordNoteKey]
    || (!isListening && knownPartsForWord(word.c, getKnownComponentSet()).length > 0);
  hintBtn.classList.toggle('hidden', !hasHint);
  hintBtn.onclick = (e) => {
    e.stopPropagation();
    const hintParts = requiredWords.map(w => {
      const parts = [w.topic, w.pos].filter(Boolean).join(' · ');
      return isMultiSense ? `${spacedPinyin(w.p)}: ${parts}` : parts;
    }).filter(Boolean).join(' | ');
    if (hintParts) {
      hintText.textContent = hintParts;
      hintText.classList.remove('hidden');
    }
    if (!isListening) renderKnownPartsStrip('quizKnownParts', word.c);
    if (notesMap[wordNoteKey]) {
      quizNoteDisplay.textContent = `📝 ${notesMap[wordNoteKey]}`;
      quizNoteDisplay.classList.remove('hidden');
    }
    hintBtn.classList.add('hidden');
  };

  const opts = document.getElementById('options');
  opts.innerHTML = '';
  opts.classList.remove('hidden');

  const distractorSource = pool.length >= 6 ? pool : taggedPool;
  const numChoices = Math.min(6, distractorSource.length);
  let choiceWords;
  if (isMultiSense) {
    const requiredKeys = new Set(requiredWords.map(w => statKey(w.c, w.m)));
    const distractorPool = distractorSource.filter(w => !requiredKeys.has(statKey(w.c, w.m)));
    const distractors = pickDistractors(distractorPool, word, Math.max(0, numChoices - requiredWords.length));
    choiceWords = [...requiredWords, ...distractors].sort(() => Math.random() - 0.5);
  } else {
    const distractors = pickDistractors(distractorSource, word, numChoices - 1, { avoidHomophones: isListening });
    choiceWords = [...distractors, word].sort(() => Math.random() - 0.5);
  }

  let answered = false;
  function finishQuestion(outcome){ // outcome: 'correct' | 'wrong' | 'dontknow'
    if (answered) return;
    answered = true;
    if (document.activeElement) document.activeElement.blur();
    total++;
    if (isMultiSense) {
      // credit/penalize each required sense individually based on whether it was actually
      // selected, regardless of the overall exact-match outcome — so per-word mastery stays
      // meaningful even when the question came out wrong because a sibling sense was missed
      if (outcome === 'correct') {
        score++;
        requiredWords.forEach(w => { bumpStat(w.c, w.m, 'correct'); roundDoneKeys.add(statKey(w.c, w.m)); });
      } else if (outcome === 'dontknow') {
        requiredWords.forEach(w => { bumpStat(w.c, w.m, 'dontknow'); roundMissedKeys.add(statKey(w.c, w.m)); });
      } else {
        roundMissedKeys.add(statKey(word.c, word.m));
        requiredWords.forEach(w => {
          const k = statKey(w.c, w.m);
          if (selected.has(k)) { bumpStat(w.c, w.m, 'correct'); }
          else { bumpStat(w.c, w.m, 'wrong'); roundMissedKeys.add(k); }
        });
      }
    } else if (outcome === 'correct') {
      score++; bumpStat(word.c, word.m, 'correct');
      roundDoneKeys.add(statKey(word.c, word.m));
    } else {
      bumpStat(word.c, word.m, outcome);
      roundMissedKeys.add(statKey(word.c, word.m));
    }
    // reveal a single flashcard-style answer, matching the Word Detail screen's layout
    // (character + pinyin + meaning + topic/POS per sense), tinted green/red for correct/wrong
    // instead of the list's own accent color; it auto-advances after a couple seconds, but
    // tapping/clicking the card or the thumb-zone Next button jumps ahead immediately.
    if (outcome === 'correct') {
      quizCombo++;
      if (quizCombo > quizBestCombo) quizBestCombo = quizCombo;
      if (quizCombo >= 3) playComboSfx(prefs.state.sfxEnabled);
      else playCorrectSfx(prefs.state.sfxEnabled);
    } else {
      quizCombo = 0;
      playSoftMissSfx(prefs.state.sfxEnabled);
    }
    syncQuizComboUI();
    recordActivity();
    opts.classList.add('hidden');
    listenPrompt.classList.add('hidden');
    listenPlayBtn.classList.remove('is-playing');
    qMain.classList.remove('hidden');
    dontKnowWrap.classList.add('hidden');
    hintBtn.classList.add('hidden');
    hintText.classList.add('hidden');
    multiSelectHint.classList.add('hidden');
    submitBtn.classList.add('hidden');
    feedback.innerHTML = requiredWords.map(w => `
      <div class="feedback-sense">
        ${isMultiSense ? `<span class="feedback-tags">${w.tags.map(badgeHTML).join('')}</span>` : ''}
        <span class="feedback-pinyin">${escapeHTML(spacedPinyin(w.p))}</span>
        <span class="feedback-meaning">${escapeHTML(displayMeaning(w))}</span>
      </div>
    `).join('');
    feedback.className = 'feedback revealed';
    document.getElementById('quizMetaList').innerHTML = requiredWords.map(w => `
      <div class="detail-meta-row"><span class="detail-meta-label">${isMultiSense ? escapeHTML(spacedPinyin(w.p)) + ' — Topic' : 'Topic'}</span><span class="detail-meta-value">${escapeHTML(w.topic) || '—'}</span></div>
      <div class="detail-meta-row"><span class="detail-meta-label">${isMultiSense ? escapeHTML(spacedPinyin(w.p)) + ' — Part of speech' : 'Part of speech'}</span><span class="detail-meta-value">${escapeHTML(w.pos) || '—'}</span></div>
    `).join('');
    document.getElementById('quizMetaList').classList.remove('hidden');
    document.getElementById('scoreOut').textContent = score;
    saveSession();
    if (prefs.state.autoPlaySound) speak(word.c);
    questionBox.classList.add('revealed', outcome === 'correct' ? 'correct' : 'wrong');
    if (outcome === 'correct') {
      replayAnim(questionBox, 'anim-correct-pulse', 280);
      spawnFloatingScore(questionBox, quizCombo >= 3 ? `+1 · ${quizCombo}x combo!` : '+1');
      if (quizCombo >= 2) spawnConfettiBurst(questionBox);
    } else {
      replayAnim(questionBox, 'anim-shake', 340);
    }
    replayAnim(feedback, 'anim-reveal-up', 220);
    replayAnim(document.getElementById('quizMetaList'), 'anim-reveal-up', 220);
    replayAnim(document.getElementById('quizRevealActions'), 'anim-reveal-up', 220);
    replayAnim(quizNextBtn, 'anim-reveal-up', 220);
    let advanced = false;
    const advance = () => {
      if (advanced) return;
      advanced = true;
      clearTimeout(quizAutoAdvanceTimer);
      quizAutoAdvanceTimer = null;
      questionBox.onclick = null;
      quizNextBtn.onclick = null;
      newQuestion();
    };
    questionBox.onclick = advance;
    const revealActions = document.getElementById('quizRevealActions');
    const detailBtn = document.getElementById('quizWordDetailBtn');
    const revealedSpeakBtn = document.getElementById('quizRevealedSpeakBtn');
    if (revealedSpeakBtn) {
      revealedSpeakBtn.onclick = (e) => { e.stopPropagation(); speak(word.c); };
    }
    const noteBtn = document.getElementById('quizNoteBtn');
    const noteIn = document.getElementById('quizNoteInput');
    const noteSaveBtn = document.getElementById('quizNoteSaveBtn');
    renderKnownPartsStrip('quizKnownParts', word.c);
    const refreshQuizNote = () => {
      const n = notesMap[wordNoteKey] || '';
      quizNoteDisplay.classList.toggle('hidden', !n);
      if (n) quizNoteDisplay.textContent = `📝 ${n}`;
      noteBtn.textContent = n ? '📝 Edit note' : '📝 + Note';
    };
    refreshQuizNote();
    noteBtn.onclick = (e) => {
      e.stopPropagation();
      clearTimeout(quizAutoAdvanceTimer);
      quizAutoAdvanceTimer = null;
      noteIn.value = notesMap[wordNoteKey] || '';
      quizNoteEditor.classList.toggle('hidden');
      if (!quizNoteEditor.classList.contains('hidden')) noteIn.focus();
    };
    quizNoteEditor.onclick = (e) => e.stopPropagation();
    const saveQuizNote = () => {
      setWordNote(wordNoteKey, noteIn.value);
      quizNoteEditor.classList.add('hidden');
      refreshQuizNote();
    };
    noteSaveBtn.onclick = (e) => { e.stopPropagation(); saveQuizNote(); };
    noteIn.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); saveQuizNote(); } };

    detailBtn.onclick = (e) => {
      e.stopPropagation();
      clearTimeout(quizAutoAdvanceTimer);
      quizAutoAdvanceTimer = null;
      charNavStack = [() => showScreen('quiz')];
      detailWord = word;
      showScreen('wordDetail');
    };
    revealActions.classList.remove('hidden');
    // the round's last word (this answer clears the pool) leads straight into the results
    // screen — leave that reveal on-screen until the player taps it instead of auto-advancing,
    // so they get a moment to see the round's final answer before "Round complete" appears.
    // Checked by re-reading live stats rather than predicting a delta, since a correct
    // multi-sense answer can mark 2+ pool entries done in one go, not just `word` alone.
    const isRoundFinisher = outcome === 'correct' && pool.every(w => roundDoneKeys.has(statKey(w.c, w.m)));
    document.getElementById('quizRevealTip').textContent = isRoundFinisher
      ? 'Tap Next or press Enter to see results'
      : 'Tap Next or press Enter for next';
    quizNextBtn.textContent = isRoundFinisher ? 'See results →' : 'Next word →';
    quizNextBtn.classList.remove('hidden');
    quizNextBtn.onclick = advance;
    if (!isRoundFinisher) {
      quizAutoAdvanceTimer = setTimeout(() => { if (screen === 'quiz') advance(); }, 2500);
    }
  }

  function scoreMultiSelect(){
    const requiredKeys = new Set(requiredWords.map(w => statKey(w.c, w.m)));
    if (selected.size !== requiredKeys.size) return 'wrong';
    for (const k of selected) if (!requiredKeys.has(k)) return 'wrong';
    return 'correct';
  }

  currentQuizChoiceWords = choiceWords;
  function renderActiveQuizChoices(){
    opts.innerHTML = '';
    const listenStyle = prefs.state.listeningChoiceStyle;
    choiceWords.forEach((cw, idx) => {
      const cell = document.createElement('div');
      cell.className = isListening ? `option-main is-listen-choice is-listen-${listenStyle}` : 'option-main';
      cell.setAttribute('role', 'button');
      cell.setAttribute('tabindex', '0');
      if (isListening) {
        if (listenStyle === 'hanzi') {
          cell.innerHTML = `
            <span class="option-key" aria-hidden="true">${idx + 1}</span>
            <span class="option-hanzi">${escapeHTML(cw.c)}</span>
          `;
        } else if (listenStyle === 'meaning') {
          cell.innerHTML = `
            <span class="option-key" aria-hidden="true">${idx + 1}</span>
            <span class="option-meaning">${escapeHTML(displayMeaning(cw))}</span>
          `;
        } else {
          cell.innerHTML = `
            <span class="option-key" aria-hidden="true">${idx + 1}</span>
            <span class="option-hanzi">${escapeHTML(cw.c)}</span>
            <span class="option-meaning">${escapeHTML(displayMeaning(cw))}</span>
          `;
        }
      } else {
        cell.innerHTML = `
          <span class="option-key" aria-hidden="true">${idx + 1}</span>
          <span class="option-top">
            <span class="option-pinyin">${escapeHTML(spacedPinyin(cw.p))}</span>
            <button class="speak-btn" type="button" aria-label="play audio">🔊</button>
          </span>
          <span class="option-meaning">${escapeHTML(displayMeaning(cw))}</span>
        `;
        cell.querySelector('.speak-btn').onclick = (e) => { e.stopPropagation(); speak(cw.c); };
      }
      if (isMultiSense) {
        const cwKey = statKey(cw.c, cw.m);
        if (selected.has(cwKey)) cell.classList.add('selected');
        cell.onclick = () => {
          if (answered) return;
          if (selected.has(cwKey)) { selected.delete(cwKey); cell.classList.remove('selected'); }
          else { selected.add(cwKey); cell.classList.add('selected'); }
          submitBtn.disabled = selected.size === 0;
        };
      } else {
        cell.onclick = () => finishQuestion(cw === word ? 'correct' : 'wrong');
      }
      cell.onkeydown = (e) => { if ((e.key === 'Enter' || e.key === ' ') && cell.onclick) { e.preventDefault(); cell.onclick(); } };
      opts.appendChild(cell);
    });
  }
  opts._rerenderChoices = renderActiveQuizChoices;
  renderActiveQuizChoices();

  submitBtn.onclick = () => finishQuestion(scoreMultiSelect());
  dontKnowBtn.onclick = () => finishQuestion('dontknow');
}

function renderResults(){
  playCompleteSfx(prefs.state.sfxEnabled);
  const resultsHero = document.querySelector('#resultsScreen .results-hero');
  if (resultsHero) {
    replayAnim(resultsHero.querySelector('.done-fox'), 'anim-fox-hop', 560);
    if (total > 0 && (score / total) >= 0.7) spawnConfettiBurst(resultsHero);
  }
  const taggedPool = filteredPool();
  const pool = resolveRoundPool(taggedPool);
  const missed = pool.filter(w => roundMissedKeys.has(statKey(w.c, w.m)));

  const bestComboEl = document.getElementById('resultsBestCombo');
  if (bestComboEl) {
    const showCombo = quizBestCombo >= 2;
    bestComboEl.classList.toggle('hidden', !showCombo);
    if (showCombo) bestComboEl.textContent = `Best combo: 🔥 x${quizBestCombo}`;
  }

  const tv = tintOf(primaryTag([...activeTags]));
  document.getElementById('scoreCircle').style.background = `var(${tv.bg})`;
  const resultScore = document.getElementById('resultScore');
  resultScore.style.color = `var(${tv.text})`;
  resultScore.textContent = score;
  document.getElementById('resultTotal').textContent = '/' + total;

  document.getElementById('missedTitle').textContent = `Missed this round (${missed.length})`;
  const box = document.getElementById('missedList');
  box.innerHTML = '';
  if (missed.length === 0) {
    box.innerHTML = '<div style="padding:16px;color:var(--text-muted);font-size:13px;text-align:center;">No missed words this round — nice!</div>';
  } else {
    missed.forEach(w => box.appendChild(buildWordRow(w, null, null, 'results')));
  }
}

document.getElementById('playAgainBtn').onclick = () => {
  // replay the exact same roundKeys without deleting lifetime statsMap (quiz + writing history)
  roundDoneKeys = new Set();
  roundMissedKeys = new Set();
  score = 0; total = 0;
  quizCombo = 0; quizBestCombo = 0;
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
  quizCombo = 0; quizBestCombo = 0;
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
  quizCombo = 0;
  quizBestCombo = 0;
  saveSession();
  showScreen('quiz');
};
document.getElementById('homeQuickFlashcardsBtn').onclick = () => {
  screenBeforeFlashcards = 'home';
  flashcardMode = 'char';
  startFlashcards(pickHomeLauncherPool(10));
};
document.getElementById('homeQuickWriteBtn').onclick = () => {
  screenBeforeFlashcards = 'home';
  flashcardMode = 'writing';
  startFlashcards(pickHomeLauncherPool(10));
};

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
    quizCombo = 0;
    quizBestCombo = 0;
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
  if (name !== 'quiz') {
    clearTimeout(quizAutoAdvanceTimer);
    quizAutoAdvanceTimer = null;
  }
  if (name !== 'flashcards') {
    cancelFlashcardExit();
    teardownInlineWrite();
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
  if (name === 'flashcards') renderFlashcard();
  if (name === 'quiz' && !options.preserveQuestion) newQuestion();
  if (name === 'results') renderResults();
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
document.getElementById('flashcardTypeForm').onsubmit = submitTypedCharacters;
document.getElementById('flashcardNextBtn').onclick = nextFlashcard;
document.getElementById('flashcardInputModeBtn').onclick = (e) => {
  e.stopPropagation();
  setWritingInputMode(prefs.state.writingInputMode === 'type' ? 'draw' : 'type');
};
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
    const questionBox = document.getElementById('questionBox');
    const revealed = questionBox.classList.contains('revealed');
    if (revealed) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (questionBox.onclick) questionBox.onclick();
      } else if (e.key.toLowerCase() === 'r' && currentQuizWord) {
        e.preventDefault();
        speak(currentQuizWord.c);
      }
      return;
    }
    if (e.key >= '1' && e.key <= '6') {
      const idx = Number(e.key) - 1;
      const cells = document.getElementById('options').children;
      if (cells[idx]) { e.preventDefault(); cells[idx].click(); }
    } else if (e.key === 'Enter') {
      const submitBtn = document.getElementById('submitAnswerBtn');
      if (!submitBtn.classList.contains('hidden') && !submitBtn.disabled) {
        e.preventDefault();
        submitBtn.click();
      }
    } else if (e.key.toLowerCase() === 'r' && quizMode === 'listening' && currentQuizWord) {
      e.preventDefault();
      playListeningAudio(currentQuizWord.c, 0.9);
    } else if (e.key.toLowerCase() === 'h') {
      const hintBtn = document.getElementById('hintBtn');
      if (!hintBtn.classList.contains('hidden')) {
        e.preventDefault();
        hintBtn.click();
      }
    }
  } else if (screen === 'flashcards') {
    if (flashcardIndex >= flashcardPool.length) return;
    const w = flashcardPool[flashcardIndex];
    const writing = flashcardMode === 'writing';
    if (e.key.toLowerCase() === 'r' && w) {
      e.preventDefault();
      speak(w.c);
    } else if (e.key === ' ' || e.key === 'Enter') {
      if (!flashcardRevealed && !writing) {
        e.preventDefault();
        revealFlashcard();
      } else if (flashcardRevealed && !document.getElementById('flashcardNextBtn').classList.contains('hidden')) {
        e.preventDefault();
        nextFlashcard();
      }
    } else if (flashcardRevealed && !writing) {
      if (e.key === '1') { e.preventDefault(); rateAndAdvance('unknown'); }
      else if (e.key === '2') { e.preventDefault(); rateAndAdvance('hesitant'); }
      else if (e.key === '3') { e.preventDefault(); rateAndAdvance('instant'); }
    } else if (flashcardRevealed && writing && !flashcardTypeChecked) {
      if (e.key === '1') { e.preventDefault(); rateWritingAndAdvance(false); }
      else if (e.key === '2') { e.preventDefault(); rateWritingAndAdvance(true); }
    }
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
document.getElementById('flashcardStrokeReplayBtn').onclick = (e) => {
  e.stopPropagation();
  const c = document.getElementById('flashcardStrokeAnim');
  if (c._word) renderStrokeAnimation(c, c._word, undefined, c._animOpts);
};
document.getElementById('flashcardSpeed1xBtn').onclick = (e) => { e.stopPropagation(); setStrokeAnimSpeed(1); };
document.getElementById('flashcardSpeed2xBtn').onclick = (e) => { e.stopPropagation(); setStrokeAnimSpeed(2); };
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
  else if (screen === 'flashcards') renderFlashcard();
  else if (screen === 'myProgress') renderProgress();
  else if (screen === 'reader' && readerCtrl) readerCtrl.render();
  else if (screen === 'results') renderResults();
  else if (screen === 'componentFamily') renderComponentFamily();
  else if (screen === 'quiz') {
    const opts = document.getElementById('options');
    if (opts && typeof opts._rerenderChoices === 'function' && !opts.classList.contains('hidden')) {
      opts._rerenderChoices();
    } else {
      document.querySelectorAll('#options .option-meaning').forEach((el, idx) => {
        if (currentQuizChoiceWords[idx]) el.textContent = displayMeaning(currentQuizChoiceWords[idx]);
      });
    }
    document.querySelectorAll('#feedback .feedback-meaning').forEach((el, idx) => {
      if (currentQuizRequiredWords[idx]) el.textContent = displayMeaning(currentQuizRequiredWords[idx]);
    });
  }
}
document.querySelectorAll('#listenStyleRow [data-listen-style]').forEach((btn) => {
  btn.onclick = () => {
    prefs.setListeningChoiceStyle(btn.dataset.listenStyle);
    const opts = document.getElementById('options');
    if (screen === 'quiz' && opts && typeof opts._rerenderChoices === 'function' && !opts.classList.contains('hidden')) {
      opts._rerenderChoices();
    }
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

/* ---------- Character Grid & Interactive Reader controllers ---------- */
const charGridCtrl = createCharGridController({
  getCombinedPool: combinedPool,
  getStatusMap: () => statusMap,
  getMeaningLang: () => prefs.state.meaningLang,
  deckIconHTML,
  setWordStatus,
  batchSetWordStatus,
  openWordDetail: (w, from) => showWordDetail(w, from),
  startFlashcards: (pool, from, mode) => { screenBeforeFlashcards = from; flashcardMode = mode; startFlashcards(pool); },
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
  startFlashcards: (pool, from, mode) => { screenBeforeFlashcards = from; flashcardMode = mode; startFlashcards(pool); },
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
const flashcardResumed = loadFlashcardSession();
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
