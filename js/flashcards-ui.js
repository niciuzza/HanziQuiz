// Flashcards & Inline Write Mode UI controller (Read cards + Draw/Type writing practice).
// Extracted from script.js following the createXxxController(deps) pattern used by
// js/quiz-ui.js, js/reader-ui.js, and js/char-grid-ui.js.

import { spacedPinyin } from './pinyin.js';
import { escapeHTML, statKey, pickRandom, clusterSenses } from './quiz-logic.js';
import {
  renderStrokeAnimation, setStrokeAnimSpeed,
  startInlineWriteQuiz, teardownInlineWrite, getInlineWriteKey,
} from './writing.js';
import { speak } from './speech.js';
import { playCorrectSfx, playSoftMissSfx, playFlipSfx, playCompleteSfx } from './sfx.js';
import { replayAnim, spawnConfettiBurst } from './motion.js';
import { renderExampleCards } from './examples.js';

export function createFlashcardsController(deps){
  let flashcardPool = [];
  let flashcardIndex = 0;
  let flashcardRevealed = false;
  // 'char' (default): card shows hanzi first, reveals pinyin+meaning.
  // 'writing': card shows meaning+pinyin first (with audio), reveals hanzi & stroke order.
  let flashcardMode = 'char';
  let screenBeforeFlashcards = 'learningHome';
  let flashcardTypeChecked = false;
  let flashcardExiting = false;
  let flashcardExitTimer = null;
  let fcTouchStartX = null;

  // For a genuinely polyphonic single character (per clusterSenses), find a compound word
  // elsewhere in the pool that uses this exact reading (e.g. 乐/yuè -> "as in 音乐").
  function findDisambiguationExample(w){
    const chars = [...w.c];
    if (chars.length !== 1) return null;
    const pool = deps.getBasePool();
    const siblings = pool.filter((x) => x.c === w.c);
    if (clusterSenses(siblings).length < 2) return null;
    const candidates = pool.filter((x) => x.c.length > 1 && x.c.includes(w.c));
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

  function resetTyping(){
    flashcardTypeChecked = false;
    const input = document.getElementById('flashcardTypeInput');
    const msg = document.getElementById('flashcardTypeMsg');
    if (input) input.value = '';
    if (msg) msg.textContent = '';
  }

  function setWritingInputMode(mode){
    deps.getPrefs().setWritingInputMode(mode);
    teardownInlineWrite();
    if (deps.getScreen() === 'flashcards') render();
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
    deps.bumpStat(w.c, w.m, correct ? 'writeCorrect' : 'writeWrong');
    deps.recordActivity();
    const sfxOn = deps.getPrefs().state.sfxEnabled;
    if (correct) playCorrectSfx(sfxOn);
    else {
      playSoftMissSfx(sfxOn);
      replayAnim(document.getElementById('writeStage'), 'anim-shake', 340);
    }
    msg.textContent = correct ? '' : `Not quite — you wrote ${input.value.trim()}`;
    msg.classList.toggle('ok', correct);
    flashcardTypeChecked = true;
    reveal();
  }

  // Stores statKeys rather than full word objects so saved sessions stay valid if data updates.
  function saveSession(){
    try {
      localStorage.setItem(deps.sessionKey, JSON.stringify({
        poolKeys: flashcardPool.map((w) => statKey(w.c, w.m)),
        index: flashcardIndex,
        revealed: flashcardRevealed,
        learningList: deps.getLearningList(),
        mode: flashcardMode,
      }));
    } catch (e) {}
  }

  function loadSession(){
    try {
      const raw = localStorage.getItem(deps.sessionKey);
      if (!raw) return false;
      const s = JSON.parse(raw);
      if (!Array.isArray(s.poolKeys) || s.poolKeys.length === 0) return false;
      if (!(s.index < s.poolKeys.length)) return false;
      const byKey = new Map(deps.getCombinedPool().map((w) => [statKey(w.c, w.m), w]));
      const pool = s.poolKeys.map((k) => byKey.get(k)).filter(Boolean);
      if (pool.length === 0) return false;
      flashcardPool = pool;
      flashcardIndex = Math.min(s.index || 0, pool.length - 1);
      flashcardRevealed = !!s.revealed;
      if (s.learningList) deps.setLearningList(s.learningList);
      if (s.mode === 'char' || s.mode === 'writing') flashcardMode = s.mode;
      return true;
    } catch (e) {
      return false;
    }
  }

  function cancelExit(){
    clearTimeout(flashcardExitTimer);
    flashcardExitTimer = null;
    flashcardExiting = false;
    const card = document.getElementById('flashcardCard');
    if (card) card.classList.remove('card-exit-left', 'card-exit-up', 'card-exit-right');
  }

  function teardown(){
    cancelExit();
    teardownInlineWrite();
  }

  function start(pool, opts = {}){
    const list = Array.isArray(pool) ? pool : deps.getLearningPool();
    if (list.length === 0) return;
    if (opts.from) screenBeforeFlashcards = opts.from;
    if (opts.mode === 'char' || opts.mode === 'writing') flashcardMode = opts.mode;
    cancelExit();
    flashcardPool = pickRandom(list, list.length, null);
    flashcardIndex = 0;
    flashcardRevealed = false;
    resetTyping();
    saveSession();
    deps.showScreen('flashcards');
  }

  function render(){
    const card = document.getElementById('flashcardCard');
    const writeStage = document.getElementById('writeStage');
    const doneBox = document.getElementById('flashcardDone');
    const rateSection = document.getElementById('flashcardRateSection');
    const writingRateRow = document.getElementById('flashcardWritingRateRow');
    const hint = document.getElementById('flashcardRevealHint');
    const revealBtn = document.getElementById('flashcardRevealBtn');
    const nextBtn = document.getElementById('flashcardNextBtn');
    const progressFill = document.getElementById('flashcardProgressFill');
    const prefsState = deps.getPrefs().state;
    const learningList = deps.getLearningList();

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
      playCompleteSfx(prefsState.sfxEnabled);
      replayAnim(doneBox.querySelector('.done-fox'), 'anim-fox-hop', 560);
      spawnConfettiBurst(doneBox);
      if (progressFill) progressFill.style.width = '100%';
      document.getElementById('flashcardDoneText').textContent =
        `You've reviewed all ${flashcardPool.length} word${flashcardPool.length === 1 ? '' : 's'} in this selection.`;
      document.getElementById('flashcardPositionText').textContent = '';
      document.getElementById('flashcardTags').innerHTML = '';

      const markBtn = document.getElementById('flashcardMarkLearnedBtn');
      const maxChapter = learningList
        ? Math.max(0, ...flashcardPool.map((w) => (w.tags.includes(learningList) && w.chapters[learningList]) || 0))
        : 0;
      const chapterProgress = deps.getChapterProgress();
      const currentProgress = learningList ? (chapterProgress[learningList] || 0) : 0;
      if (learningList && maxChapter > currentProgress) {
        markBtn.textContent = `Mark ${learningList} chapter ${maxChapter} as learned`;
        markBtn.classList.remove('hidden');
        markBtn.onclick = () => {
          deps.setChapterProgress(learningList, maxChapter);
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
    document.getElementById('flashcardTags').innerHTML = w.tags.map(deps.badgeHTML).join('') + chapterBadge;

    const writing = flashcardMode === 'writing';
    const typing = writing && prefsState.writingInputMode === 'type';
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
      document.getElementById('flashcardMeaning').textContent = deps.displayMeaning(w);
      document.getElementById('flashcardSpeakBtn').onclick = (e) => { e.stopPropagation(); speak(w.c); };
      const disambigEl = document.getElementById('flashcardDisambig');
      disambigEl.classList.toggle('hidden', !example);
      if (example) disambigEl.innerHTML = `as in <b>${escapeHTML(example.c)}</b>`;

      document.getElementById('flashcardRevealInfo').classList.toggle('hidden', !flashcardRevealed);
      document.getElementById('flashcardFlipCta').classList.toggle('hidden', flashcardRevealed);
      if (flashcardRevealed) {
        const fcExBtn = document.getElementById('flashcardExampleBtn');
        const fcExBox = document.getElementById('flashcardExampleBox');
        if (fcExBtn && fcExBox && deps.getExamplesForWord) {
          const examples = deps.getExamplesForWord(w, { limit: 2 });
          fcExBox.innerHTML = '';
          fcExBox.classList.add('hidden');
          fcExBtn.classList.toggle('hidden', examples.length === 0);
          fcExBtn.classList.remove('is-active');
          fcExBtn.setAttribute('aria-expanded', 'false');
          fcExBtn.onclick = (e) => {
            e.stopPropagation();
            const opening = fcExBox.classList.contains('hidden');
            if (opening) {
              renderExampleCards(fcExBox, examples, {
                wordChar: w.c,
                meaningLang: deps.getPrefs().state.meaningLang,
                compact: true,
                onSpeak: (text) => speak(text),
              });
            } else {
              fcExBox.classList.add('hidden');
            }
            fcExBtn.classList.toggle('is-active', opening);
            fcExBtn.setAttribute('aria-expanded', String(opening));
          };
        }
        deps.renderKnownPartsStrip('flashcardKnownParts', w.c);
        const fcKey = statKey(w.c, w.m);
        const notesMap = deps.getNotesMap();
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
          noteIn.value = deps.getNotesMap()[fcKey] || '';
          noteEd.classList.toggle('hidden');
          if (!noteEd.classList.contains('hidden')) noteIn.focus();
        };
        noteEd.onclick = (e) => e.stopPropagation();
        const saveFcNote = () => {
          deps.setWordNote(fcKey, noteIn.value);
          noteEd.classList.add('hidden');
          const nextNote = deps.getNotesMap()[fcKey] || '';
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
    document.getElementById('writePromptMeaning').textContent = deps.displayMeaning(w);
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
      document.getElementById('writeFallbackMeaning').textContent = deps.displayMeaning(w);
      const writeNoteEl = document.getElementById('writeNoteDisplay');
      const writeNote = deps.getNotesMap()[statKey(w.c, w.m)] || '';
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

  function reveal(){
    if (flashcardRevealed || flashcardIndex >= flashcardPool.length) return;
    flashcardRevealed = true;
    saveSession();
    const prefsState = deps.getPrefs().state;
    if (flashcardMode !== 'writing') playFlipSfx(prefsState.sfxEnabled);
    render();
    if (flashcardMode !== 'writing') {
      replayAnim(document.getElementById('flashcardCard'), 'anim-card-flip', 340);
      replayAnim(document.getElementById('flashcardRevealInfo'), 'anim-reveal-up', 220);
      replayAnim(document.getElementById('flashcardRateSection'), 'anim-reveal-up', 220);
    } else {
      replayAnim(document.getElementById('writeRevealCard'), 'anim-reveal-up', 220);
    }
    if (prefsState.autoPlaySound) speak(flashcardPool[flashcardIndex].c);
  }

  function next(){
    flashcardIndex++;
    flashcardRevealed = false;
    resetTyping();
    saveSession();
    render();
    if (flashcardIndex < flashcardPool.length) {
      const target = flashcardMode === 'writing'
        ? document.getElementById('writeStage')
        : document.getElementById('flashcardCard');
      replayAnim(target, 'anim-card-slide', 260);
    }
  }

  function rateAndAdvance(rating){
    if (flashcardExiting || flashcardIndex >= flashcardPool.length) return;
    const w = flashcardPool[flashcardIndex];
    deps.rateFlashcard(w, rating);
    const sfxOn = deps.getPrefs().state.sfxEnabled;
    if (rating === 'unknown') playSoftMissSfx(sfxOn);
    else playCorrectSfx(sfxOn);
    const card = document.getElementById('flashcardCard');
    const exitCls = rating === 'unknown' ? 'card-exit-left' : rating === 'hesitant' ? 'card-exit-up' : 'card-exit-right';
    flashcardExiting = true;
    card.classList.add(exitCls);
    flashcardExitTimer = setTimeout(() => {
      flashcardExitTimer = null;
      card.classList.remove('card-exit-left', 'card-exit-up', 'card-exit-right');
      flashcardExiting = false;
      next();
    }, 170);
  }

  function rateWritingAndAdvance(correct){
    const w = flashcardPool[flashcardIndex];
    if (!w) return;
    deps.bumpStat(w.c, w.m, correct ? 'writeCorrect' : 'writeWrong');
    deps.recordActivity();
    const sfxOn = deps.getPrefs().state.sfxEnabled;
    if (correct) playCorrectSfx(sfxOn);
    else playSoftMissSfx(sfxOn);
    next();
  }

  function handleKeydown(e){
    if (flashcardIndex >= flashcardPool.length) return;
    const w = flashcardPool[flashcardIndex];
    const writing = flashcardMode === 'writing';
    if (e.key.toLowerCase() === 'r' && w) {
      e.preventDefault();
      speak(w.c);
    } else if (e.key === ' ' || e.key === 'Enter') {
      if (!flashcardRevealed && !writing) {
        e.preventDefault();
        reveal();
      } else if (flashcardRevealed && !document.getElementById('flashcardNextBtn').classList.contains('hidden')) {
        e.preventDefault();
        next();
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

  // Bind DOM listeners once on controller creation
  const fcCardEl = document.getElementById('flashcardCard');
  if (fcCardEl) {
    fcCardEl.onclick = () => { if (flashcardMode !== 'writing') reveal(); };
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
  }
  document.getElementById('flashcardRevealBtn').onclick = reveal;
  document.getElementById('flashcardRateUnknownBtn').onclick = () => rateAndAdvance('unknown');
  document.getElementById('flashcardRateHesitantBtn').onclick = () => rateAndAdvance('hesitant');
  document.getElementById('flashcardRateInstantBtn').onclick = () => rateAndAdvance('instant');
  document.getElementById('flashcardWritingWrongBtn').onclick = () => rateWritingAndAdvance(false);
  document.getElementById('flashcardWritingCorrectBtn').onclick = () => rateWritingAndAdvance(true);
  document.getElementById('flashcardRestartBtn').onclick = () => start(flashcardPool);
  document.getElementById('flashcardBackBtn').onclick = () => deps.showScreen(screenBeforeFlashcards);
  document.getElementById('flashcardBackToPickerBtn').onclick = () => deps.showScreen(screenBeforeFlashcards);
  document.getElementById('flashcardTypeForm').onsubmit = submitTypedCharacters;
  document.getElementById('flashcardNextBtn').onclick = next;
  document.getElementById('flashcardInputModeBtn').onclick = (e) => {
    e.stopPropagation();
    setWritingInputMode(deps.getPrefs().state.writingInputMode === 'type' ? 'draw' : 'type');
  };
  document.getElementById('flashcardStrokeReplayBtn').onclick = (e) => {
    e.stopPropagation();
    const c = document.getElementById('flashcardStrokeAnim');
    if (c._word) renderStrokeAnimation(c, c._word, undefined, c._animOpts);
  };
  document.getElementById('flashcardSpeed1xBtn').onclick = (e) => { e.stopPropagation(); setStrokeAnimSpeed(1); };
  document.getElementById('flashcardSpeed2xBtn').onclick = (e) => { e.stopPropagation(); setStrokeAnimSpeed(2); };

  return {
    start,
    render,
    loadSession,
    teardown,
    handleKeydown,
  };
}
