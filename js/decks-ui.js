// Vocabulary Decks (search, filters, List/Grid), Add Word, and Word Detail UI controller.
// Extracted from script.js following the createXxxController(deps) pattern used by
// js/quiz-ui.js, js/flashcards-ui.js, js/progress-ui.js, js/reader-ui.js, and js/char-grid-ui.js.

import { detone, spacedPinyin } from './pinyin.js';
import { srsBadgeHTML, formatSrsDue } from './srs.js';
import { escapeHTML, statKey } from './quiz-logic.js';
import { renderStrokeAnimation, setStrokeAnimSpeed } from './writing.js';
import { speak } from './speech.js';
import { deriveWordStatus } from './learning.js';
import { getThaiMeaning } from './i18n-th.js';
import { renderExampleCards } from './examples.js';

const BUILTIN_ADD_LISTS = ['HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6', 'ES1', 'ES2'];

export function createDecksController(deps){
  const pageSize = deps.pageSize || 100;
  let listSearch = '';
  const listFilterTags = new Set();
  const listFilterTopics = new Set();
  let overlapOnly = false;
  let chapterTaggedOnly = false;
  let notesOnly = false;
  let learningOnly = false;
  let wordListRenderLimit = pageSize;
  let searchDebounceTimer = null;
  let newWordTopic = '';
  let newWordPos = '';

  function isOverlap(w){
    const builtinLists = deps.getBuiltinLists();
    const selected = [...listFilterTags].filter((t) => builtinLists[t]);
    if (selected.length >= 2) return selected.every((t) => w.tags.includes(t));
    return Object.keys(builtinLists).filter((t) => w.tags.includes(t)).length >= 2;
  }

  function countOverlaps(){
    return deps.getBasePool().filter(isOverlap).length;
  }

  function countChapterTagged(){
    return deps.getBasePool().filter((w) => Object.keys(w.chapters).length > 0).length;
  }

  function renderDeckTopicFilter(){
    deps.renderTopicChipFilter('deckTopicChips', 'deckTopicSelect', listFilterTopics, () => {
      wordListRenderLimit = pageSize;
      renderDeckTopicFilter();
      renderList();
    });
  }

  function renderListFilterOptions(){
    const tags = deps.sortListTags(new Set(deps.getBasePool().flatMap((w) => w.tags)));
    const filterRow = document.getElementById('listFilterRow');
    filterRow.innerHTML = '';
    listFilterTags.forEach((t) => { if (!tags.includes(t)) listFilterTags.delete(t); });
    tags.forEach((t) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = t;
      const cls = deps.tagClass(t);
      if (cls === 'custom-tag') btn.style.setProperty('--tag-hue', deps.tagHue(t));
      const refresh = () => {
        btn.className = listFilterTags.has(t) ? `active ${cls}` : '';
      };
      btn.onclick = () => {
        if (listFilterTags.has(t)) listFilterTags.delete(t);
        else listFilterTags.add(t);
        wordListRenderLimit = pageSize;
        refresh();
        renderList();
      };
      refresh();
      filterRow.appendChild(btn);
    });
  }

  function renderWordListRows(box, filtered, emptyState, limit, onShowMore){
    box.innerHTML = '';
    if (emptyState) { box.innerHTML = emptyState; return; }
    const words = deps.getCustomWords();
    const statusMap = deps.getStatusMap();
    const notesMap = deps.getNotesMap();
    const customIdxByKey = new Map(words.map((w2, i) => [statKey(w2.c, w2.m), i]));
    const visible = limit && filtered.length > limit ? filtered.slice(0, limit) : filtered;
    const frag = document.createDocumentFragment();
    visible.forEach((w) => {
      const idx = customIdxByKey.has(statKey(w.c, w.m)) ? customIdxByKey.get(statKey(w.c, w.m)) : -1;
      const badges = w.tags.map(deps.badgeHTML).join('');
      const seen = w.correct + w.wrong;
      const acc = seen > 0 ? Math.round(100 * w.correct / seen) : null;
      const pTag = deps.primaryTag(w.tags);
      const pCls = pTag ? deps.tagClass(pTag) : 'other';
      const tileStyle = pCls === 'custom-tag' ? ` style="--tag-hue:${deps.tagHue(pTag)}"` : '';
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
          <div class="word-card-line">${escapeHTML(spacedPinyin(w.p))} · <span class="wc-meaning">${escapeHTML(deps.displayMeaning(w))}</span></div>
          <div class="word-card-tags">${badges}${statusChip}<span class="wc-acc">${acc !== null ? acc + '%' : 'new'}</span></div>
          ${noteLine}
        </div>
        <div class="word-card-actions">
          <button type="button" class="row-mini-btn row-stroke-btn" aria-label="View stroke order and details">🖌️</button>
          <button type="button" class="row-mini-btn row-speak-btn" aria-label="Play audio">🔊</button>
          ${idx !== -1 ? `<button type="button" class="del-btn" data-idx="${idx}" aria-label="Delete">✕</button>` : ''}
        </div>
      `;
      row.querySelector('.row-stroke-btn').onclick = (e) => { e.stopPropagation(); deps.showWordDetail(w); };
      row.querySelector('.row-speak-btn').onclick = (e) => { e.stopPropagation(); speak(w.c); };
      deps.bindRowActivation(row, () => deps.showWordDetail(w));
      frag.appendChild(row);
    });
    if (limit && filtered.length > limit && onShowMore) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'outline-btn show-more-btn';
      moreBtn.textContent = `Show more (${visible.length} of ${filtered.length})`;
      moreBtn.onclick = onShowMore;
      frag.appendChild(moreBtn);
    }
    box.appendChild(frag);
    box.querySelectorAll('.del-btn').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        deps.deleteCustomWordAt(parseInt(b.dataset.idx, 10));
        renderList();
        renderListFilterOptions();
        deps.onCustomWordsChanged();
      };
    });
  }

  function renderList(){
    const allCombined = deps.getCombinedPool();
    const words = deps.getCustomWords();
    const statusMap = deps.getStatusMap();
    const notesMap = deps.getNotesMap();
    document.getElementById('overlapCount').textContent = `(${countOverlaps()})`;
    document.getElementById('chapterTaggedCount').textContent = `(${countChapterTagged()})`;
    document.getElementById('notesCount').textContent = `(${Object.keys(notesMap).length})`;
    document.getElementById('learningFilterCount').textContent = `(${allCombined.filter((w) => deriveWordStatus(w, statusMap) === 'learning').length})`;

    const query = listSearch.trim();
    const hasQuery = query.length > 0;
    const hasFilter = listFilterTags.size > 0 || listFilterTopics.size > 0;
    const expanded = hasQuery || hasFilter || overlapOnly || chapterTaggedOnly || notesOnly || learningOnly;
    const q = detone(query);
    const source = expanded
      ? allCombined
      : words.map((w) => {
        const s = deps.getStats(w.c, w.m);
        return {
          c: w.c, p: w.p, m: w.m, tags: w.tags, topic: w.topic, pos: w.pos,
          pDetoned: detone(w.p), mLower: w.m.toLowerCase(),
          correct: s.correct, wrong: s.wrong, dontknow: s.dontknow,
          writeCorrect: s.writeCorrect, writeWrong: s.writeWrong,
          srs: deps.getSrs(w.c, w.m),
        };
      });

    const filtered = source.filter((w) => {
      const k = statKey(w.c, w.m);
      if (overlapOnly && !isOverlap(w)) return false;
      if (chapterTaggedOnly && Object.keys(w.chapters || {}).length === 0) return false;
      if (notesOnly && !notesMap[k]) return false;
      if (learningOnly && deriveWordStatus(w, statusMap) !== 'learning') return false;
      if (listFilterTags.size && !w.tags.some((t) => listFilterTags.has(t))) return false;
      if (listFilterTopics.size && !(w.topic && listFilterTopics.has(w.topic))) return false;
      if (!hasQuery) return true;
      const noteText = (notesMap[k] || '').toLowerCase();
      const thText = (getThaiMeaning(w) || '').toLowerCase();
      return w.c.includes(query)
        || (w.pDetoned || detone(w.p)).includes(q)
        || (w.mLower || w.m.toLowerCase()).includes(q)
        || thText.includes(query.toLowerCase())
        || noteText.includes(query.toLowerCase());
    });

    document.getElementById('countLabel').textContent = expanded
      ? `${filtered.length} match${filtered.length === 1 ? '' : 'es'} across all lists`
      : `${filtered.length} of ${words.length} ${words.length === 1 ? 'word' : 'words'} shown`;

    const box = document.getElementById('wordList');
    const grid = document.getElementById('wordGrid');
    const view = deps.getPrefsState().wordListView;
    box.classList.toggle('hidden', view !== 'list');
    grid.classList.toggle('hidden', view !== 'grid');
    document.getElementById('wordViewListBtn').classList.toggle('active', view === 'list');
    document.getElementById('wordViewGridBtn').classList.toggle('active', view === 'grid');

    const emptyState = !expanded && words.length === 0
      ? '<div class="empty-fox-state"><img src="icons/fox/fox-think.png" alt="" aria-hidden="true"><p>No custom words yet — tap <b>+ Add word</b> above, or pick a filter to browse built-in lists.</p></div>'
      : filtered.length === 0
      ? '<div class="empty-fox-state"><img src="icons/fox/fox-think.png" alt="" aria-hidden="true"><p>No words match your search or filter.</p></div>'
      : null;

    const orderedFiltered = deps.sortWordsByPinyin(filtered);
    if (view === 'grid') {
      deps.renderWordGrid(grid, orderedFiltered, emptyState, undefined, wordListRenderLimit, () => {
        wordListRenderLimit += pageSize;
        renderList();
      });
    } else {
      renderWordListRows(box, orderedFiltered, emptyState, wordListRenderLimit, () => {
        wordListRenderLimit += pageSize;
        renderList();
      });
    }
  }

  function resetListRenderLimit(){
    wordListRenderLimit = pageSize;
  }

  /* ---------- Add Word screen ---------- */
  function renderAddWordLevelOptions(){
    const row = document.getElementById('addWordLevelRow');
    row.innerHTML = '';
    const current = document.getElementById('inTag').value.trim();
    let prevTag = null;
    BUILTIN_ADD_LISTS.forEach((t) => {
      deps.appendTagRowBreak(row, t, prevTag);
      prevTag = t;
      const btn = document.createElement('button');
      btn.textContent = t;
      const cls = deps.tagClass(t);
      btn.className = current === t ? `active ${cls}` : '';
      btn.onclick = () => {
        document.getElementById('inTag').value = t;
        renderAddWordLevelOptions();
      };
      row.appendChild(btn);
    });
  }

  function renderAddWordTopicOptions(){
    const row = document.getElementById('addWordTopicRow');
    row.innerHTML = '';
    deps.topics.forEach((t) => {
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
    deps.posList.forEach((p) => {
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

  function renderAddWord(){
    renderAddWordLevelOptions();
    renderAddWordTopicOptions();
    renderAddWordPosOptions();
  }

  function resetAddWordForm(){
    document.getElementById('inChar').value = '';
    document.getElementById('inPinyin').value = '';
    document.getElementById('inMeaning').value = '';
    document.getElementById('inTag').value = '';
    document.getElementById('addMsg').textContent = '';
    newWordTopic = '';
    newWordPos = '';
    renderAddWord();
  }

  /* ---------- Word Detail screen ---------- */
  function renderWordDetail(){
    const w = deps.getDetailWord();
    if (!w) { deps.showScreen('wordDecks'); return; }
    document.getElementById('detailChar').textContent = w.c;
    document.getElementById('detailPinyin').textContent = spacedPinyin(w.p);
    document.getElementById('detailMeaning').textContent = deps.displayMeaning(w);
    document.getElementById('detailListTags').innerHTML = w.tags.map(deps.badgeHTML).join('');
    document.getElementById('detailSpeakBtn').onclick = () => speak(w.c);
    const tv = deps.tintOf(deps.primaryTag(w.tags));
    document.getElementById('detailCard').style.background = `var(${tv.bg})`;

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
    }, { large: true, meaningText: deps.displayMeaning(w) });

    deps.renderCharBreakdown(
      document.getElementById('detailBreakdownSection'),
      document.getElementById('detailBreakdown'),
      w.c
    );

    const detailKey = statKey(w.c, w.m);
    const syncDetailStatus = () => {
      const cur = deriveWordStatus(w, deps.getStatusMap());
      document.querySelectorAll('#detailStatusRow [data-dstatus]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.dstatus === cur);
        btn.onclick = () => {
          deps.setWordStatus(detailKey, btn.dataset.dstatus);
          syncDetailStatus();
          deps.renderCharBreakdown(
            document.getElementById('detailBreakdownSection'),
            document.getElementById('detailBreakdown'),
            w.c
          );
        };
      });
    };
    syncDetailStatus();

    const noteInput = document.getElementById('detailNoteInput');
    const noteSave = document.getElementById('detailNoteSaveBtn');
    const noteClear = document.getElementById('detailNoteClearBtn');
    const noteStatus = document.getElementById('detailNoteStatus');
    const syncDetailNote = (justSaved = false) => {
      const saved = deps.getNotesMap()[detailKey] || '';
      noteInput.value = saved;
      noteClear.classList.toggle('hidden', !saved);
      noteStatus.textContent = justSaved ? 'Saved ✓' : (saved ? 'Shown in Quiz, Flashcards & Reader' : 'Thai or English');
    };
    syncDetailNote(false);
    noteSave.onclick = () => {
      deps.setWordNote(detailKey, noteInput.value);
      syncDetailNote(true);
    };
    noteClear.onclick = () => {
      deps.setWordNote(detailKey, '');
      syncDetailNote(false);
    };

    const exSection = document.getElementById('detailExamplesSection');
    const exList = document.getElementById('detailExamplesList');
    if (exSection && exList && deps.getExamplesForWord) {
      const examples = deps.getExamplesForWord(w, { limit: 2 });
      const shown = renderExampleCards(exList, examples, {
        wordChar: w.c,
        meaningLang: deps.getPrefsState().meaningLang,
        compact: false,
        onSpeak: (text) => speak(text),
      });
      exSection.classList.toggle('hidden', !shown);
    }

    deps.renderComponentUsage(
      document.getElementById('detailUsageSection'),
      document.getElementById('detailUsage'),
      w.c
    );

    document.getElementById('detailAttributes').innerHTML =
      [w.topic, w.pos].filter(Boolean).map((a) => `<span class="detail-attribute">${escapeHTML(a)}</span>`).join('');

    const s = deps.getStats(w.c, w.m);
    const tally = (ok, bad) => {
      const pct = Math.round(100 * ok / (ok + bad));
      return `<span class="stat-ok">${ok} ✓</span><span class="stat-bad">${bad} ✗</span><span class="stat-pct">${pct}%</span>`;
    };
    const setRow = (rowId, valueId, show, html) => {
      document.getElementById(rowId).classList.toggle('hidden', !show);
      if (show) document.getElementById(valueId).innerHTML = html;
      return show;
    };

    const srs = deps.getSrs(w.c, w.m);
    const anyQuiz = setRow('detailQuizRow', 'detailQuizValue',
      s.correct + s.wrong > 0, tally(s.correct, s.wrong));
    const anyWriting = setRow('detailWriteRow', 'detailWriteValue',
      s.writeCorrect + s.writeWrong > 0, tally(s.writeCorrect, s.writeWrong));
    const anyMemory = setRow('detailMemoryRow', 'detailMemoryValue',
      !!srs, srs ? `${srsBadgeHTML(srs.intervalIndex)}<span class="stat-due">${formatSrsDue(srs.nextReviewAt)}</span>` : '');
    document.getElementById('detailStats').classList.toggle('hidden', !anyQuiz && !anyWriting && !anyMemory);
  }

  // Bind DOM listeners once on controller creation
  document.getElementById('deckTopicSelect').onchange = (e) => {
    const t = e.target.value;
    if (!t) return;
    listFilterTopics.add(t);
    wordListRenderLimit = pageSize;
    renderDeckTopicFilter();
    renderList();
  };
  document.getElementById('searchWord').oninput = (e) => {
    listSearch = e.target.value;
    wordListRenderLimit = pageSize;
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(renderList, 150);
  };
  document.getElementById('overlapOnly').onchange = (e) => {
    overlapOnly = e.target.checked;
    wordListRenderLimit = pageSize;
    renderList();
  };
  document.getElementById('chapterTaggedOnly').onchange = (e) => {
    chapterTaggedOnly = e.target.checked;
    wordListRenderLimit = pageSize;
    renderList();
  };
  document.getElementById('notesOnly').onchange = (e) => {
    notesOnly = e.target.checked;
    wordListRenderLimit = pageSize;
    renderList();
  };
  document.getElementById('learningOnly').onchange = (e) => {
    learningOnly = e.target.checked;
    wordListRenderLimit = pageSize;
    renderList();
  };
  document.getElementById('inTag').addEventListener('input', renderAddWordLevelOptions);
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
    deps.upsertCustomWord({ c, p, m, tag, topic: newWordTopic || undefined, pos: newWordPos || undefined });
    resetAddWordForm();
    renderList();
    renderListFilterOptions();
    deps.onCustomWordsChanged();
    deps.showScreen('wordDecks');
  };
  document.getElementById('cancelAddWordBtn').onclick = () => {
    resetAddWordForm();
    deps.showScreen('wordDecks');
  };
  document.getElementById('detailStrokeReplayBtn').onclick = () => {
    const c = document.getElementById('detailStrokeAnim');
    if (c._word) renderStrokeAnimation(c, c._word, undefined, c._animOpts);
  };
  document.getElementById('detailSpeed1xBtn').onclick = () => setStrokeAnimSpeed(1);
  document.getElementById('detailSpeed2xBtn').onclick = () => setStrokeAnimSpeed(2);

  return {
    renderList,
    renderListFilterOptions,
    renderDeckTopicFilter,
    resetListRenderLimit,
    renderAddWord,
    renderWordDetail,
  };
}
