// Quiz & Results screen UI controller (Reading Quiz + Listening Quiz Option D).
// Extracted from script.js following the createXxxController(deps) pattern used by
// js/reader-ui.js and js/char-grid-ui.js.

import { spacedPinyin } from './pinyin.js';
import {
  escapeHTML, statKey, clusterSenses,
  pickDistractors as selectDistractors, weightedPick,
} from './quiz-logic.js';
import { charPieces, charsWithComponent } from './composition.js';
import { speak } from './speech.js';
import { playCorrectSfx, playComboSfx, playSoftMissSfx, playCompleteSfx } from './sfx.js';
import { knownPartsForWord } from './learning.js';
import { replayAnim, spawnConfettiBurst, spawnFloatingScore } from './motion.js';
import { renderExampleCards } from './examples.js';

const HSK_LEVEL_ORDER = ['HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6'];

export function createQuizController(deps){
  let lastWord = null;
  let currentQuizWord = null;
  let currentQuizChoiceWords = [];
  let currentQuizRequiredWords = [];
  let quizCombo = 0;
  let quizBestCombo = 0;
  let quizAutoAdvanceTimer = null;

  function cancelAutoAdvance(){
    clearTimeout(quizAutoAdvanceTimer);
    quizAutoAdvanceTimer = null;
  }

  function resetCombo(){
    quizCombo = 0;
    quizBestCombo = 0;
  }

  // Hard mode looks for a character's other senses beyond just the current round's pool:
  // HSK1..highest selected HSK level cumulatively, plus any active ES* lists.
  function senseLookupPool(roundPool){
    const activeTags = deps.getActiveTags();
    const builtinLists = deps.getBuiltinLists();
    let maxIdx = -1;
    activeTags.forEach((t) => {
      const idx = HSK_LEVEL_ORDER.indexOf(t);
      if (idx > maxIdx) maxIdx = idx;
    });
    if (maxIdx === -1) return roundPool;
    const levels = new Set(HSK_LEVEL_ORDER.slice(0, maxIdx + 1));
    Object.keys(builtinLists).forEach((t) => {
      if (t.startsWith('ES') && activeTags.has(t)) levels.add(t);
    });
    return deps.getCombinedPool().filter((w) => w.tags.some((t) => levels.has(t)));
  }

  // Returns every required sense for `word`'s character when Hard Mode is enabled and
  // the character genuinely has multiple senses in the lookup pool.
  function requiredSensesFor(word, pool){
    if (!deps.getPrefsState().hardMode) return [word];
    const lookupPool = senseLookupPool(pool);
    let sameChar = lookupPool.filter((w) => w.c === word.c);
    if (!sameChar.includes(word)) sameChar = [...sameChar, word];
    if (sameChar.length < 2) return [word];
    const clusters = clusterSenses(sameChar);
    if (clusters.length < 2) return [word];
    return clusters.map((cl) => (cl.includes(word) ? word : cl[0]));
  }

  // Every component of `word`, each character counting as a component of itself so 妈 and 马
  // register as related even though 马's own decomposition shares nothing with 妈's.
  function wordComponents(word){
    const pieces = new Map();
    Array.from(word.c).forEach((ch) => {
      [ch, ...charPieces(ch)].forEach((p) => pieces.set(p, charsWithComponent(p).size || 1));
    });
    return pieces;
  }

  function pickDistractors(pool, word, n, extra = {}){
    return selectDistractors(pool, word, n, {
      lookAlikeChoices: deps.getPrefsState().lookAlikeChoices,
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

  function newQuestion(){
    const taggedPool = deps.getFilteredPool();
    if (taggedPool.length < 6) {
      // Shouldn't normally reach the quiz screen in this state (Home disables Start), but bail out safely
      deps.showScreen('home');
      return;
    }
    const pool = deps.resolveRoundPool(taggedPool);
    const done = deps.doneCount(pool);
    document.getElementById('quizPositionText').textContent = `${done} / ${pool.length}`;
    document.getElementById('quizProgressFill').style.width = pool.length ? `${(done / pool.length) * 100}%` : '0%';
    document.getElementById('scoreOut').textContent = deps.getScore();
    syncQuizComboUI();

    // Once a word is answered correctly it's "done" and stops appearing as a question this round;
    // wrong/don't-know words keep coming back until they're answered correctly.
    if (done === pool.length) {
      deps.showScreen('results');
      return;
    }

    cancelAutoAdvance();
    const questionBox = document.getElementById('questionBox');
    questionBox.querySelectorAll('.hzq-score-float, .hzq-confetti-host').forEach((n) => n.remove());
    questionBox.classList.remove('revealed', 'correct', 'wrong', 'anim-correct-pulse', 'anim-shake');
    replayAnim(questionBox, 'anim-card-slide', 260);
    questionBox.onclick = null;
    const feedback = document.getElementById('feedback');
    feedback.textContent = '';
    feedback.className = 'feedback';
    const quizExBox = document.getElementById('quizExampleBox');
    if (quizExBox) { quizExBox.innerHTML = ''; quizExBox.classList.add('hidden'); }
    const quizExBtn = document.getElementById('quizExampleBtn');
    if (quizExBtn) {
      quizExBtn.classList.add('hidden');
      quizExBtn.classList.remove('is-active');
      quizExBtn.setAttribute('aria-expanded', 'false');
      quizExBtn.onclick = null;
    }
    document.getElementById('quizRevealActions').classList.add('hidden');
    document.getElementById('quizMetaList').classList.add('hidden');
    const quizNextBtn = document.getElementById('quizNextBtn');
    quizNextBtn.classList.add('hidden');
    quizNextBtn.onclick = null;
    const dontKnowWrap = document.getElementById('dontKnowWrap');
    const dontKnowBtn = document.getElementById('dontKnowBtn');
    dontKnowBtn.disabled = false;
    dontKnowWrap.classList.remove('hidden');

    const roundDoneKeys = deps.getRoundDoneKeys();
    const roundMissedKeys = deps.getRoundMissedKeys();
    const candidates = pool.filter((w) => !roundDoneKeys.has(statKey(w.c, w.m)));
    const word = weightedPick(candidates, lastWord);
    currentQuizWord = word;
    lastWord = statKey(word.c, word.m);

    const isListening = deps.getQuizMode() === 'listening';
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

    document.getElementById('qTags').innerHTML = word.tags.map(deps.badgeHTML).join('');

    // Hard mode: polyphonic characters require selecting every sense (disabled in Listening mode)
    const requiredWords = isListening ? [word] : requiredSensesFor(word, pool);
    currentQuizRequiredWords = requiredWords;
    const isMultiSense = requiredWords.length > 1;
    const selected = new Set();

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
    const notesMap = deps.getNotesMap();
    const hasHint = requiredWords.some((w) => w.topic || w.pos)
      || !!notesMap[wordNoteKey]
      || (!isListening && knownPartsForWord(word.c, deps.getKnownComponentSet()).length > 0);
    hintBtn.classList.toggle('hidden', !hasHint);
    hintBtn.onclick = (e) => {
      e.stopPropagation();
      const hintParts = requiredWords.map((w) => {
        const parts = [w.topic, w.pos].filter(Boolean).join(' · ');
        return isMultiSense ? `${spacedPinyin(w.p)}: ${parts}` : parts;
      }).filter(Boolean).join(' | ');
      if (hintParts) {
        hintText.textContent = hintParts;
        hintText.classList.remove('hidden');
      }
      if (!isListening) deps.renderKnownPartsStrip('quizKnownParts', word.c);
      const liveNotes = deps.getNotesMap();
      if (liveNotes[wordNoteKey]) {
        quizNoteDisplay.textContent = `📝 ${liveNotes[wordNoteKey]}`;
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
      const requiredKeys = new Set(requiredWords.map((w) => statKey(w.c, w.m)));
      const distractorPool = distractorSource.filter((w) => !requiredKeys.has(statKey(w.c, w.m)));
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
      deps.onIncrementTotal();
      if (isMultiSense) {
        if (outcome === 'correct') {
          deps.onIncrementScore();
          requiredWords.forEach((w) => { deps.bumpStat(w.c, w.m, 'correct'); roundDoneKeys.add(statKey(w.c, w.m)); });
        } else if (outcome === 'dontknow') {
          requiredWords.forEach((w) => { deps.bumpStat(w.c, w.m, 'dontknow'); roundMissedKeys.add(statKey(w.c, w.m)); });
        } else {
          roundMissedKeys.add(statKey(word.c, word.m));
          requiredWords.forEach((w) => {
            const k = statKey(w.c, w.m);
            if (selected.has(k)) { deps.bumpStat(w.c, w.m, 'correct'); }
            else { deps.bumpStat(w.c, w.m, 'wrong'); roundMissedKeys.add(k); }
          });
        }
      } else if (outcome === 'correct') {
        deps.onIncrementScore();
        deps.bumpStat(word.c, word.m, 'correct');
        roundDoneKeys.add(statKey(word.c, word.m));
      } else {
        deps.bumpStat(word.c, word.m, outcome);
        roundMissedKeys.add(statKey(word.c, word.m));
      }

      const prefsState = deps.getPrefsState();
      if (outcome === 'correct') {
        quizCombo++;
        if (quizCombo > quizBestCombo) quizBestCombo = quizCombo;
        if (quizCombo >= 3) playComboSfx(prefsState.sfxEnabled);
        else playCorrectSfx(prefsState.sfxEnabled);
      } else {
        quizCombo = 0;
        playSoftMissSfx(prefsState.sfxEnabled);
      }
      syncQuizComboUI();
      deps.recordActivity();
      opts.classList.add('hidden');
      listenPrompt.classList.add('hidden');
      listenPlayBtn.classList.remove('is-playing');
      qMain.classList.remove('hidden');
      dontKnowWrap.classList.add('hidden');
      hintBtn.classList.add('hidden');
      hintText.classList.add('hidden');
      multiSelectHint.classList.add('hidden');
      submitBtn.classList.add('hidden');
      feedback.innerHTML = requiredWords.map((w) => `
        <div class="feedback-sense">
          ${isMultiSense ? `<span class="feedback-tags">${w.tags.map(deps.badgeHTML).join('')}</span>` : ''}
          <span class="feedback-pinyin">${escapeHTML(spacedPinyin(w.p))}</span>
          <span class="feedback-meaning">${escapeHTML(deps.displayMeaning(w))}</span>
        </div>
      `).join('');
      feedback.className = 'feedback revealed';
      const quizExBtn = document.getElementById('quizExampleBtn');
      const quizExBox = document.getElementById('quizExampleBox');
      if (quizExBtn && quizExBox && deps.getExamplesForWord) {
        const examples = deps.getExamplesForWord(word, { limit: 2 });
        quizExBox.innerHTML = '';
        quizExBox.classList.add('hidden');
        quizExBtn.classList.toggle('hidden', examples.length === 0);
        quizExBtn.classList.remove('is-active');
        quizExBtn.setAttribute('aria-expanded', 'false');
        quizExBtn.onclick = (e) => {
          e.stopPropagation();
          cancelAutoAdvance();
          const opening = quizExBox.classList.contains('hidden');
          if (opening) {
            renderExampleCards(quizExBox, examples, {
              wordChar: word.c,
              meaningLang: deps.getPrefsState().meaningLang,
              compact: true,
              onSpeak: (text) => { cancelAutoAdvance(); speak(text); },
            });
          } else {
            quizExBox.classList.add('hidden');
          }
          quizExBtn.classList.toggle('is-active', opening);
          quizExBtn.setAttribute('aria-expanded', String(opening));
        };
      }
      document.getElementById('quizMetaList').innerHTML = requiredWords.map((w) => `
        <div class="detail-meta-row"><span class="detail-meta-label">${isMultiSense ? escapeHTML(spacedPinyin(w.p)) + ' — Topic' : 'Topic'}</span><span class="detail-meta-value">${escapeHTML(w.topic) || '—'}</span></div>
        <div class="detail-meta-row"><span class="detail-meta-label">${isMultiSense ? escapeHTML(spacedPinyin(w.p)) + ' — Part of speech' : 'Part of speech'}</span><span class="detail-meta-value">${escapeHTML(w.pos) || '—'}</span></div>
      `).join('');
      document.getElementById('quizMetaList').classList.remove('hidden');
      document.getElementById('scoreOut').textContent = deps.getScore();
      deps.saveSession();
      if (prefsState.autoPlaySound) speak(word.c);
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
        cancelAutoAdvance();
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
      deps.renderKnownPartsStrip('quizKnownParts', word.c);
      const refreshQuizNote = () => {
        const n = deps.getNotesMap()[wordNoteKey] || '';
        quizNoteDisplay.classList.toggle('hidden', !n);
        if (n) quizNoteDisplay.textContent = `📝 ${n}`;
        noteBtn.textContent = n ? '📝 Edit note' : '📝 + Note';
      };
      refreshQuizNote();
      noteBtn.onclick = (e) => {
        e.stopPropagation();
        cancelAutoAdvance();
        noteIn.value = deps.getNotesMap()[wordNoteKey] || '';
        quizNoteEditor.classList.toggle('hidden');
        if (!quizNoteEditor.classList.contains('hidden')) noteIn.focus();
      };
      quizNoteEditor.onclick = (e) => e.stopPropagation();
      const saveQuizNote = () => {
        deps.setWordNote(wordNoteKey, noteIn.value);
        quizNoteEditor.classList.add('hidden');
        refreshQuizNote();
      };
      noteSaveBtn.onclick = (e) => { e.stopPropagation(); saveQuizNote(); };
      noteIn.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); saveQuizNote(); } };

      detailBtn.onclick = (e) => {
        e.stopPropagation();
        cancelAutoAdvance();
        deps.openWordDetailFromQuiz(word);
      };
      revealActions.classList.remove('hidden');

      const isRoundFinisher = outcome === 'correct' && pool.every((w) => roundDoneKeys.has(statKey(w.c, w.m)));
      document.getElementById('quizRevealTip').textContent = isRoundFinisher
        ? 'Tap Next or press Enter to see results'
        : 'Tap Next or press Enter for next';
      quizNextBtn.textContent = isRoundFinisher ? 'See results →' : 'Next word →';
      quizNextBtn.classList.remove('hidden');
      quizNextBtn.onclick = advance;
      if (!isRoundFinisher) {
        quizAutoAdvanceTimer = setTimeout(() => { if (deps.getScreen() === 'quiz') advance(); }, 2500);
      }
    }

    function scoreMultiSelect(){
      const requiredKeys = new Set(requiredWords.map((w) => statKey(w.c, w.m)));
      if (selected.size !== requiredKeys.size) return 'wrong';
      for (const k of selected) if (!requiredKeys.has(k)) return 'wrong';
      return 'correct';
    }

    currentQuizChoiceWords = choiceWords;
    function renderActiveQuizChoices(){
      opts.innerHTML = '';
      const listenStyle = deps.getPrefsState().listeningChoiceStyle;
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
              <span class="option-meaning">${escapeHTML(deps.displayMeaning(cw))}</span>
            `;
          } else {
            cell.innerHTML = `
              <span class="option-key" aria-hidden="true">${idx + 1}</span>
              <span class="option-hanzi">${escapeHTML(cw.c)}</span>
              <span class="option-meaning">${escapeHTML(deps.displayMeaning(cw))}</span>
            `;
          }
        } else {
          cell.innerHTML = `
            <span class="option-key" aria-hidden="true">${idx + 1}</span>
            <span class="option-top">
              <span class="option-pinyin">${escapeHTML(spacedPinyin(cw.p))}</span>
              <button class="speak-btn" type="button" aria-label="play audio">🔊</button>
            </span>
            <span class="option-meaning">${escapeHTML(deps.displayMeaning(cw))}</span>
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
    const prefsState = deps.getPrefsState();
    const score = deps.getScore();
    const total = deps.getTotal();
    playCompleteSfx(prefsState.sfxEnabled);
    const resultsHero = document.querySelector('#resultsScreen .results-hero');
    if (resultsHero) {
      replayAnim(resultsHero.querySelector('.done-fox'), 'anim-fox-hop', 560);
      if (total > 0 && (score / total) >= 0.7) spawnConfettiBurst(resultsHero);
    }
    const taggedPool = deps.getFilteredPool();
    const pool = deps.resolveRoundPool(taggedPool);
    const roundMissedKeys = deps.getRoundMissedKeys();
    const missed = pool.filter((w) => roundMissedKeys.has(statKey(w.c, w.m)));

    const bestComboEl = document.getElementById('resultsBestCombo');
    if (bestComboEl) {
      const showCombo = quizBestCombo >= 2;
      bestComboEl.classList.toggle('hidden', !showCombo);
      if (showCombo) bestComboEl.textContent = `Best combo: 🔥 x${quizBestCombo}`;
    }

    const tv = deps.tintOf(deps.primaryTag([...deps.getActiveTags()]));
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
      missed.forEach((w) => box.appendChild(deps.buildWordRow(w, null, null, 'results')));
    }
  }

  function refreshChoices(){
    const opts = document.getElementById('options');
    if (deps.getScreen() === 'quiz' && opts && typeof opts._rerenderChoices === 'function' && !opts.classList.contains('hidden')) {
      opts._rerenderChoices();
    }
  }

  function refreshForLanguage(){
    const opts = document.getElementById('options');
    if (opts && typeof opts._rerenderChoices === 'function' && !opts.classList.contains('hidden')) {
      opts._rerenderChoices();
    } else {
      document.querySelectorAll('#options .option-meaning').forEach((el, idx) => {
        if (currentQuizChoiceWords[idx]) el.textContent = deps.displayMeaning(currentQuizChoiceWords[idx]);
      });
    }
    document.querySelectorAll('#feedback .feedback-meaning').forEach((el, idx) => {
      if (currentQuizRequiredWords[idx]) el.textContent = deps.displayMeaning(currentQuizRequiredWords[idx]);
    });
    const quizExBox = document.getElementById('quizExampleBox');
    if (quizExBox && !quizExBox.classList.contains('hidden') && currentQuizWord && deps.getExamplesForWord) {
      const examples = deps.getExamplesForWord(currentQuizWord, { limit: 2 });
      renderExampleCards(quizExBox, examples, {
        wordChar: currentQuizWord.c,
        meaningLang: deps.getPrefsState().meaningLang,
        compact: true,
        onSpeak: (text) => { cancelAutoAdvance(); speak(text); },
      });
    }
  }

  function handleKeydown(e){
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
    } else if (e.key.toLowerCase() === 'r' && deps.getQuizMode() === 'listening' && currentQuizWord) {
      e.preventDefault();
      playListeningAudio(currentQuizWord.c, 0.9);
    } else if (e.key.toLowerCase() === 'h') {
      const hintBtn = document.getElementById('hintBtn');
      if (!hintBtn.classList.contains('hidden')) {
        e.preventDefault();
        hintBtn.click();
      }
    }
  }

  return {
    newQuestion,
    renderResults,
    cancelAutoAdvance,
    resetCombo,
    refreshChoices,
    refreshForLanguage,
    handleKeydown,
  };
}
