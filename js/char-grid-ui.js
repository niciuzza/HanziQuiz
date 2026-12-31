// Character Grid & Reading Coverage % controller for My Progress.

import { escapeHTML, statKey } from './quiz-logic.js';
import { spacedPinyin } from './pinyin.js';
import { getDisplayMeaning } from './i18n-th.js';
import { replayAnim } from './motion.js';
import {
  NEXT_LEARNING_STATUS,
  computeDeckCoverage,
  deriveWordStatus,
  getDeckUnits,
} from './learning.js';

const PREFERRED_DECK_ORDER = ['ES1', 'ES2', 'HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6'];

export function createCharGridController(deps){
  let activeDeck = 'ES1';
  let selectedChapter = 'ALL'; // 'ALL' | number
  let statusFilter = 'all'; // 'all' | 'learning' | 'new' | 'known'
  let quickMarkMode = false;

  function render(){
    const pool = deps.getCombinedPool();
    const statusMap = deps.getStatusMap();
    const allTags = new Set(pool.flatMap((w) => w.tags));
    const orderedDecks = [
      ...PREFERRED_DECK_ORDER.filter((t) => allTags.has(t)),
      ...[...allTags].filter((t) => !PREFERRED_DECK_ORDER.includes(t)).sort(),
    ];
    if (!allTags.has(activeDeck)) activeDeck = orderedDecks[0] || 'ES1';

    // 1. Deck selector pills
    const deckRow = document.getElementById('charGridDeckRow');
    deckRow.innerHTML = '';
    orderedDecks.forEach((tag) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `chapter-deck-pill${activeDeck === tag ? ' active' : ''}`;
      btn.innerHTML = `${deps.deckIconHTML(tag, '')}<span>${escapeHTML(tag)}</span>`;
      btn.onclick = () => {
        activeDeck = tag;
        selectedChapter = 'ALL';
        render();
      };
      deckRow.appendChild(btn);
    });

    // 2. Chapter/Unit selector
    const units = getDeckUnits(pool, activeDeck);
    const hasTextbook = units.length > 0 && units[0].hasTextbookChapters;
    const chSelect = document.getElementById('charGridChapterSelect');
    if (selectedChapter !== 'ALL' && !units.some((u) => u.chapter === selectedChapter)) {
      selectedChapter = 'ALL';
    }
    chSelect.innerHTML = `<option value="ALL">All ${hasTextbook ? 'chapters' : 'units'}</option>`
      + units.map((u) => `<option value="${u.chapter}">${escapeHTML(u.label)} (${u.words.length})</option>`).join('');
    chSelect.value = String(selectedChapter);
    chSelect.onchange = (e) => {
      selectedChapter = e.target.value === 'ALL' ? 'ALL' : Number(e.target.value);
      render();
    };

    const scopedWords = selectedChapter === 'ALL'
      ? pool.filter((w) => w.tags.includes(activeDeck))
      : (units.find((u) => u.chapter === selectedChapter)?.words || []);

    const cov = computeDeckCoverage(scopedWords, statusMap);
    const scopeLabel = selectedChapter === 'ALL'
      ? activeDeck
      : `${activeDeck} · ${hasTextbook ? 'Ch.' : 'Unit'} ${selectedChapter}`;

    // 3. Reading Coverage card
    document.getElementById('charGridScope').textContent = `Reading coverage · ${scopeLabel}`;
    document.getElementById('charGridPct').textContent = `${cov.knownPct}%`;
    document.getElementById('charGridCounts').textContent =
      `${cov.known} known · ${cov.learning} learning · ${cov.fresh} new (${cov.total} total)`;
    document.getElementById('charGridKnownFill').style.width = `${cov.knownPct}%`;
    document.getElementById('charGridLearningFill').style.width = `${cov.learningPct}%`;

    const studyBtn = document.getElementById('charGridStudyLearningBtn');
    const quizBtn = document.getElementById('charGridQuizLearningBtn');
    const startChBtn = document.getElementById('charGridStartChapterBtn');

    studyBtn.classList.toggle('hidden', cov.learningWords.length === 0);
    studyBtn.textContent = `🗂️ Study ${cov.learningWords.length} learning`;
    studyBtn.onclick = () => deps.startFlashcards(cov.learningWords.slice(0, 30), 'myProgress', 'char');

    quizBtn.classList.toggle('hidden', cov.learningWords.length === 0);
    quizBtn.textContent = `▶ Quiz learning`;
    quizBtn.onclick = () => deps.startPracticeRound(cov.learningWords.slice(0, 20));

    const showStartCh = selectedChapter !== 'ALL' && cov.newWords.length > 0;
    startChBtn.classList.toggle('hidden', !showStartCh);
    startChBtn.textContent = `✨ Start ${hasTextbook ? 'chapter' : 'unit'} (${cov.newWords.length} new → learning)`;
    startChBtn.onclick = () => {
      deps.batchSetWordStatus(cov.newWords.map((w) => statKey(w.c, w.m)), 'learning');
      render();
    };

    // 4. Status filter & Quick-mark mode controls
    document.querySelectorAll('#charGridStatusRow [data-gstatus]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.gstatus === statusFilter);
      btn.onclick = () => {
        statusFilter = btn.dataset.gstatus;
        render();
      };
    });
    document.querySelectorAll('#charGridModeRow [data-gmode]').forEach((btn) => {
      btn.classList.toggle('active', (btn.dataset.gmode === 'quick') === quickMarkMode);
      btn.onclick = () => {
        quickMarkMode = btn.dataset.gmode === 'quick';
        render();
      };
    });
    document.getElementById('charGridQuickHint').classList.toggle('hidden', !quickMarkMode);

    // 5. Character tile matrix
    const visible = statusFilter === 'all'
      ? scopedWords
      : scopedWords.filter((w) => deriveWordStatus(w, statusMap) === statusFilter);
    const matrix = document.getElementById('charGridMatrix');
    matrix.innerHTML = '';
    if (visible.length === 0) {
      matrix.innerHTML = '<div class="empty-fox-state" style="grid-column:1/-1;"><img src="icons/fox/fox-sleep.png" alt="" aria-hidden="true"><p>No words match this status filter yet.</p></div>';
      return;
    }

    const frag = document.createDocumentFragment();
    visible.forEach((w) => {
      const st = deriveWordStatus(w, statusMap);
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = `char-tile${st === 'known' ? ' is-known' : st === 'learning' ? ' is-learning' : ''}`;
      const mLang = deps.getMeaningLang ? deps.getMeaningLang() : 'en';
      tile.title = `${w.c} (${spacedPinyin(w.p)}) — ${getDisplayMeaning(w, mLang)} [${st}]`;
      const badge = st === 'known' ? '<span class="char-tile-badge" aria-hidden="true">✓</span>'
        : st === 'learning' ? '<span class="char-tile-badge" aria-hidden="true">●</span>' : '';
      tile.innerHTML = `${badge}`
        + `<span class="char-tile-hanzi${Array.from(w.c).length >= 3 ? ' is-long' : ''}">${escapeHTML(w.c)}</span>`
        + `<span class="char-tile-pinyin">${escapeHTML(spacedPinyin(w.p))}</span>`;
      const wKey = statKey(w.c, w.m);
      tile.dataset.wkey = wKey;
      tile.onclick = () => {
        if (quickMarkMode) {
          deps.setWordStatus(wKey, NEXT_LEARNING_STATUS[st]);
          render();
          const safeKey = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
            ? CSS.escape(wKey)
            : wKey.replace(/["\\]/g, '\\$&');
          const refreshed = document.querySelector(`#charGridMatrix .char-tile[data-wkey="${safeKey}"]`);
          if (refreshed) replayAnim(refreshed, 'anim-pop-fast', 180);
        } else {
          deps.openWordDetail(w, 'myProgress');
        }
      };
      frag.appendChild(tile);
    });
    matrix.appendChild(frag);
  }

  return { render };
}
