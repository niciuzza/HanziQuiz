// Interactive Reader UI controller (100% static / offline-first):
// Saved & Starter articles + Paste Chinese text + Live Chinese Wikipedia (CORS origin=*),
// full-page reader, ruby pinyin modes, live Reading Coverage %, and hover/tap Word Popover.

import { escapeHTML, statKey } from './quiz-logic.js';
import {
  buildCharBreakdownList,
  buildVocabIndex,
  computeArticleCoverage,
  countCjkChars,
  extractWikiTopics,
  fetchWikipediaArticles,
  tokenizeChineseParagraph,
} from './reader.js';
import { GRADED_OFFLINE_ARTICLES, CURATED_WIKI_TOPICS } from './reader-articles.js';
import { deriveWordStatus, getDeckUnits } from './learning.js';
import { speak, speakSegments, splitSpeechSentences, stopSpeech } from './speech.js';
import { getDisplayMeaning, getReaderArticleLocale } from './i18n-th.js';
import { replayAnim } from './motion.js';

const READER_DECK_ORDER = ['ES1', 'ES2', 'HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6'];

export function createReaderController(deps){
  let sourceTab = 'saved'; // 'saved' | 'wiki'
  let levelFilter = 'all'; // 'all' | 'ES1' | 'ES2' | 'HSK1' | 'HSK2' | 'HSK3' | 'saved'
  let targetDeck = 'ES1';
  let targetChapter = 1;
  let includeUpTo = false;

  let wikiQuery = '';
  let wikiArticles = [];
  let wikiLoading = false;
  let wikiError = null;

  let activeArticle = null;
  let pinyinMode = 'hover'; // 'hover' | 'unknown' | 'all'
  let showHighlights = true;
  let showTranslation = false;
  let fontSize = 'md'; // 'sm' | 'md' | 'lg'
  let slowAudio = true;
  let isSpeakingAll = false;
  let lastScrolledBlock = null;
  let currentReadingSpan = null;

  let popoverState = null; // { token, x, y, placeBelow, pinned }
  let hideTimer = null;

  function clearReadingHighlight(){
    lastScrolledBlock = null;
    currentReadingSpan = null;
    const view = document.getElementById('readerArticleView');
    if (!view) return;
    view.querySelectorAll('.is-speaking-now, .is-spoken-past, .is-reading-para').forEach((el) => {
      el.classList.remove('is-speaking-now', 'is-spoken-past', 'is-reading-para');
    });
  }

  function updateReadingHighlight(blockId, absCharStart, absCharEnd, { scroll = true } = {}){
    currentReadingSpan = { blockId, start: absCharStart, end: absCharEnd };
    const view = document.getElementById('readerArticleView');
    if (!view) return;

    // Highlight active paragraph row & gently keep it in view
    view.querySelectorAll('.reader-para-row.is-reading-para').forEach((r) => {
      if (r.dataset.blockId !== blockId) r.classList.remove('is-reading-para');
    });
    const activeRow = view.querySelector(`.reader-para-row[data-block-id="${blockId}"]`);
    if (activeRow) {
      activeRow.classList.add('is-reading-para');
      if (scroll && lastScrolledBlock !== blockId) {
        lastScrolledBlock = blockId;
        try { activeRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {}
      }
    }

    // Clear reading highlights on other blocks, change text color for the active sentence
    view.querySelectorAll('[data-block-id]').forEach((el) => {
      if (!el.dataset.charStart) return;
      if (el.dataset.blockId !== blockId) {
        el.classList.remove('is-speaking-now');
        return;
      }
      const s = Number(el.dataset.charStart);
      const e = Number(el.dataset.charEnd);
      const isNow = s < absCharEnd && e > absCharStart;
      el.classList.toggle('is-speaking-now', isNow);
    });
  }

  function playReaderBlocks(blocks, { markAllButton = false } = {}){
    const segments = [];
    blocks.forEach(({ blockId, text }) => {
      splitSpeechSentences(text, 60).forEach((seg) => {
        segments.push({
          text: seg.text,
          meta: { blockId, start: seg.start, end: seg.end },
        });
      });
    });
    if (segments.length === 0) return;

    clearReadingHighlight();
    isSpeakingAll = markAllButton;
    const allBtn = document.getElementById('readerSpeakAllBtn');
    if (allBtn) allBtn.textContent = isSpeakingAll ? '⏹ Stop' : '🔊 Listen';

    // Immediately highlight the first sentence as soon as playback starts
    if (segments[0] && segments[0].meta) {
      updateReadingHighlight(segments[0].meta.blockId, segments[0].meta.start, segments[0].meta.end);
    }

    speakSegments(segments, {
      rate: slowAudio ? 0.78 : 0.96,
      onSegmentStart: (_i, seg) => {
        if (seg && seg.meta) {
          updateReadingHighlight(seg.meta.blockId, seg.meta.start, seg.meta.end);
        }
      },
      onEnd: () => {
        clearReadingHighlight();
        isSpeakingAll = false;
        const btn = document.getElementById('readerSpeakAllBtn');
        if (btn) btn.textContent = '🔊 Listen';
      },
    });
  }

  function stopAudio(){
    stopSpeech();
    clearReadingHighlight();
    isSpeakingAll = false;
    const btn = document.getElementById('readerSpeakAllBtn');
    if (btn) btn.textContent = '🔊 Listen';
  }

  function closePopover(){
    clearTimeout(hideTimer);
    hideTimer = null;
    popoverState = null;
    const pop = document.getElementById('readerPopover');
    if (pop) pop.classList.add('hidden');
  }

  function getContextData(){
    const pool = deps.getCombinedPool();
    const statusMap = deps.getStatusMap();
    const index = buildVocabIndex(pool);
    const units = getDeckUnits(pool, targetDeck);
    if (!units.some((u) => u.chapter === targetChapter) && units.length > 0) {
      targetChapter = units[0].chapter;
    }
    const chapterWords = [];
    units.forEach((u) => {
      if (includeUpTo ? u.chapter <= targetChapter : u.chapter === targetChapter) {
        chapterWords.push(...u.words);
      }
    });
    const chapterWordSet = new Set(chapterWords.map((w) => w.c));
    const getStatusFn = (w) => deriveWordStatus(w, statusMap);
    const hasTextbook = units.length > 0 && units[0].hasTextbookChapters;
    const label = includeUpTo && targetChapter > 1
      ? `${targetDeck} ${hasTextbook ? 'Ch.' : 'Unit'} 1–${targetChapter}`
      : `${targetDeck} ${hasTextbook ? 'Ch.' : 'Unit'} ${targetChapter}`;
    return { pool, statusMap, index, units, chapterWords, chapterWordSet, getStatusFn, label };
  }

  function getVisibleArticles(){
    if (sourceTab === 'wiki') return wikiArticles;
    const saved = deps.getSavedArticles();
    const seen = new Set(saved.map((a) => a.id));
    const merged = [...saved, ...GRADED_OFFLINE_ARTICLES.filter((a) => !seen.has(a.id))];
    const filtered = merged.filter((art) => {
      if (levelFilter === 'all') return true;
      if (levelFilter === 'saved') return art.source !== 'starter';
      if (levelFilter === 'HSK3') return art.deckGroup === 'HSK3' || art.deckGroup === 'HSK4';
      return art.deckGroup === levelFilter;
    });
    // Rank articles by chapter-word matches & deck match so relevant passages appear first
    const { index, chapterWordSet, getStatusFn } = getContextData();
    return [...filtered].sort((a, b) => {
      const aSaved = a.source !== 'starter' ? 1 : 0;
      const bSaved = b.source !== 'starter' ? 1 : 0;
      if (aSaved !== bSaved) return bSaved - aSaved;
      const aDeck = a.deckGroup === targetDeck ? 2 : 0;
      const bDeck = b.deckGroup === targetDeck ? 2 : 0;
      const aCov = computeArticleCoverage(a.paragraphs, index, chapterWordSet, getStatusFn).chapterMatches.length;
      const bCov = computeArticleCoverage(b.paragraphs, index, chapterWordSet, getStatusFn).chapterMatches.length;
      return (bDeck + bCov) - (aDeck + aCov);
    });
  }

  function openArticle(article){
    stopAudio();
    closePopover();
    activeArticle = article;
    showTranslation = false;
    render();
    replayAnim(document.getElementById('readerArticleView'), 'anim-page-enter', 250);
    const shell = document.getElementById('appShell');
    if (shell) shell.scrollTop = 0;
    window.scrollTo(0, 0);
  }

  function closeArticle(){
    stopAudio();
    closePopover();
    activeArticle = null;
    render();
  }

  function setTarget(deck, chapter, upTo = false){
    targetDeck = deck || 'ES1';
    targetChapter = chapter || 1;
    includeUpTo = !!upTo;
    activeArticle = null;
    wikiArticles = [];
  }

  function renderPopover(){
    const pop = document.getElementById('readerPopover');
    if (!pop) return;
    if (!popoverState) {
      pop.classList.add('hidden');
      return;
    }
    const { token, x, y, placeBelow } = popoverState;
    const { index, statusMap, label } = getContextData();
    const notesMap = deps.getNotesMap();
    const knownSet = deps.getKnownComponents();
    const freshVocab = index.byChar.get(token.text) || token.vocabWord;
    const mLang = deps.getMeaningLang ? deps.getMeaningLang() : 'en';
    const popMeaning = freshVocab ? getDisplayMeaning(freshVocab, mLang) : token.meaning;
    const liveStatus = freshVocab ? deriveWordStatus(freshVocab, statusMap) : token.status;
    const noteText = freshVocab ? (notesMap[statKey(freshVocab.c, freshVocab.m)] || '') : '';
    const breakdowns = buildCharBreakdownList(token.text, index.byChar);

    const metaHTML = freshVocab
      ? `<p class="rpop-meta">${escapeHTML(freshVocab.tags.join(' · '))}${freshVocab.pos ? ` · ${escapeHTML(freshVocab.pos)}` : ''}${token.isChapterWord ? ` · In ${escapeHTML(label)}` : ''}</p>`
      : '';
    const noteHTML = noteText ? `<div class="rpop-note">📝 ${escapeHTML(noteText)}</div>` : '';
    const breakdownHTML = breakdowns.length > 0
      ? `<div class="rpop-breakdown">${breakdowns.slice(0, 4).map((cb) => {
          const parts = cb.components.slice(0, 4).map((p) => {
            const k = knownSet.has(p.symbol);
            return `<span class="rpop-cb-part${k ? ' is-known' : ''}">${escapeHTML(p.symbol)}${p.gloss ? ` (${escapeHTML(p.gloss)})` : ''}${k ? ' ✓' : ''}</span>`;
          }).join('');
          return `<div class="rpop-cb-row"><span class="rpop-cb-char">${escapeHTML(cb.char)}</span><div>`
            + `<b>${escapeHTML(cb.pinyin)}</b>${cb.gloss ? ` · ${escapeHTML(cb.gloss)}` : ''}`
            + (parts ? `<div class="rpop-cb-parts">${parts}</div>` : '')
            + `</div></div>`;
        }).join('')}</div>`
      : '';

    const footHTML = freshVocab
      ? `<div class="rpop-status-row">`
        + ['new', 'learning', 'known'].map((st) => {
          const active = liveStatus === st;
          const lbl = st === 'new' ? 'New' : st === 'learning' ? 'Learn' : 'Known';
          const cls = st === 'known' ? ' is-known' : st === 'learning' ? ' is-learning' : '';
          return `<button type="button" class="rpop-status-btn${active ? ` active${cls}` : ''}" data-rpop-st="${st}">${lbl}</button>`;
        }).join('')
        + `</div><button type="button" class="rpop-link-btn" id="rpopInspectBtn">Strokes &amp; Note →</button>`
      : `<span class="rpop-meta" style="margin:0;">Outside current decks</span>`
        + `<button type="button" class="rpop-link-btn" id="rpopAddBtn">+ Add to Decks</button>`;

    pop.innerHTML = `
      <div class="rpop-head">
        <div>
          <div class="rpop-zh-line">
            <span class="rpop-zh">${escapeHTML(token.text)}</span>
            <span class="rpop-py">${escapeHTML(token.pinyin || '—')}</span>
          </div>
          <p class="rpop-meaning">${escapeHTML(popMeaning)}</p>
          ${metaHTML}
        </div>
        <div class="rpop-head-btns">
          <button type="button" class="icon-btn" id="rpopSpeakBtn" aria-label="Speak word" style="width:34px;height:34px;">🔊</button>
          <button type="button" class="icon-btn" id="rpopCloseBtn" aria-label="Close" style="width:34px;height:34px;">✕</button>
        </div>
      </div>
      ${noteHTML}
      ${breakdownHTML}
      <div class="rpop-foot">${footHTML}</div>
    `;

    if (typeof window !== 'undefined' && window.innerWidth >= 640) {
      pop.style.left = `${x}px`;
      pop.style.top = `${y}px`;
      pop.style.transform = placeBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)';
    }
    pop.classList.remove('hidden');

    pop.onmouseenter = () => clearTimeout(hideTimer);
    pop.onmouseleave = () => {
      if (popoverState && !popoverState.pinned && window.innerWidth >= 640) {
        hideTimer = setTimeout(() => { if (popoverState && !popoverState.pinned) closePopover(); }, 180);
      }
    };
    pop.onclick = (e) => e.stopPropagation();

    const speakBtn = pop.querySelector('#rpopSpeakBtn');
    if (speakBtn) speakBtn.onclick = () => speak(token.text);
    const closeBtn = pop.querySelector('#rpopCloseBtn');
    if (closeBtn) closeBtn.onclick = closePopover;

    pop.querySelectorAll('[data-rpop-st]').forEach((btn) => {
      btn.onclick = () => {
        if (!freshVocab) return;
        deps.setWordStatus(statKey(freshVocab.c, freshVocab.m), btn.dataset.rpopSt);
        renderArticleView();
        renderPopover();
      };
    });
    const inspectBtn = pop.querySelector('#rpopInspectBtn');
    if (inspectBtn && freshVocab) {
      inspectBtn.onclick = () => {
        closePopover();
        deps.openWordDetail(freshVocab, 'reader');
      };
    }
    const addBtn = pop.querySelector('#rpopAddBtn');
    if (addBtn) {
      addBtn.onclick = () => {
        deps.addCustomWord({
          c: token.text,
          p: token.pinyin || '—',
          m: token.meaning && token.meaning !== 'Character outside current decks' ? token.meaning : 'Added from Reader',
          tags: [targetDeck],
        });
        addBtn.textContent = '✓ Added!';
        renderArticleView();
      };
    }
  }

  function openPopoverForEl(token, el, pin){
    clearTimeout(hideTimer);
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const clampedX = Math.max(172, Math.min(vw - 172, rect.left + rect.width / 2));
    const placeBelow = rect.top < 250;
    const y = placeBelow ? rect.bottom + 8 : rect.top - 8;
    popoverState = { token, x: clampedX, y, placeBelow, pinned: pin };
    renderPopover();
  }

  function createTokenElement(tok, sizeClass){
    if (tok.type === 'plain') {
      const span = document.createElement('span');
      span.className = `reader-plain-tok ${sizeClass}`;
      span.textContent = tok.text;
      return span;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    let hl = '';
    if (showHighlights) {
      if (tok.isChapterWord) hl = ' hl-chapter';
      else if (tok.status === 'learning') hl = ' hl-learning';
      else if (tok.status === 'new') hl = ' hl-new';
    }
    const isActive = popoverState && popoverState.token.id === tok.id;
    btn.className = `reader-token-btn${hl}${isActive ? ' is-active' : ''}`;
    const showRuby = pinyinMode === 'all' || (pinyinMode === 'unknown' && tok.status !== 'known');
    btn.innerHTML = (showRuby && tok.pinyin ? `<span class="reader-ruby">${escapeHTML(tok.pinyin)}</span>` : '')
      + `<span class="${sizeClass}">${escapeHTML(tok.text)}</span>`;
    btn.onmouseenter = () => {
      if (window.innerWidth >= 640 && (!popoverState || !popoverState.pinned)) {
        openPopoverForEl(tok, btn, false);
      }
    };
    btn.onmouseleave = () => {
      if (window.innerWidth >= 640 && popoverState && !popoverState.pinned) {
        hideTimer = setTimeout(() => { if (popoverState && !popoverState.pinned) closePopover(); }, 180);
      }
    };
    btn.onclick = (e) => {
      e.stopPropagation();
      if (popoverState && popoverState.pinned && popoverState.token.id === tok.id) {
        closePopover();
      } else {
        openPopoverForEl(tok, btn, true);
      }
    };
    return btn;
  }

  async function runWikiSearch(query){
    const clean = String(query || '').trim();
    if (!clean) return;
    wikiQuery = clean;
    const input = document.getElementById('readerWikiInput');
    if (input) input.value = clean;
    wikiLoading = true;
    wikiError = null;
    renderLibraryView();
    try {
      wikiArticles = await fetchWikipediaArticles(clean);
    } catch (err) {
      wikiError = 'Could not reach Chinese Wikipedia right now (check your internet connection).';
      wikiArticles = [];
    } finally {
      wikiLoading = false;
      renderLibraryView();
    }
  }

  function renderLibraryView(){
    const { index, units, chapterWords, chapterWordSet, getStatusFn, label } = getContextData();

    // Source switcher
    document.querySelectorAll('#readerSourceTabs [data-rsource]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.rsource === sourceTab);
      btn.onclick = () => {
        sourceTab = btn.dataset.rsource;
        if (sourceTab === 'wiki' && wikiArticles.length === 0 && !wikiLoading) {
          const topics = extractWikiTopics(chapterWords);
          runWikiSearch(wikiQuery || topics[0] || '北京');
        } else {
          renderLibraryView();
        }
      };
    });

    // Deck & Chapter selectors
    const deckSel = document.getElementById('readerDeckSelect');
    deckSel.innerHTML = READER_DECK_ORDER.map((d) => `<option value="${d}">${d}</option>`).join('');
    deckSel.value = targetDeck;
    deckSel.onchange = (e) => {
      targetDeck = e.target.value;
      targetChapter = 1;
      renderLibraryView();
    };

    const chSel = document.getElementById('readerChapterSelect');
    chSel.innerHTML = units.map((u) => `<option value="${u.chapter}">${escapeHTML(u.label)} (${u.words.length}w)</option>`).join('');
    chSel.value = String(targetChapter);
    chSel.onchange = (e) => {
      targetChapter = Number(e.target.value);
      renderLibraryView();
    };

    const upToEl = document.getElementById('readerUpToToggle');
    upToEl.checked = includeUpTo;
    upToEl.onchange = (e) => {
      includeUpTo = e.target.checked;
      renderLibraryView();
    };

    // Toggle Paste vs Wiki panels & Level Filter row
    document.getElementById('readerPasteCard').classList.toggle('hidden', sourceTab !== 'saved');
    document.getElementById('readerWikiCard').classList.toggle('hidden', sourceTab !== 'wiki');
    const lvlRow = document.getElementById('readerLevelFilterRow');
    lvlRow.classList.toggle('hidden', sourceTab !== 'saved');
    lvlRow.querySelectorAll('[data-rlevel]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.rlevel === levelFilter);
      btn.onclick = () => {
        levelFilter = btn.dataset.rlevel;
        renderLibraryView();
      };
    });

    if (sourceTab === 'wiki') {
      const topics = [...new Set([...extractWikiTopics(chapterWords), ...CURATED_WIKI_TOPICS])].slice(0, 10);
      const topicsBox = document.getElementById('readerWikiTopics');
      topicsBox.innerHTML = topics.length
        ? '<span class="reader-control-label">Topics:</span>'
          + topics.map((t) => `<button type="button" class="reader-topic-chip" data-wtopic="${escapeHTML(t)}">${escapeHTML(t)}</button>`).join('')
        : '';
      topicsBox.querySelectorAll('[data-wtopic]').forEach((btn) => {
        btn.onclick = () => runWikiSearch(btn.dataset.wtopic);
      });
    }

    const list = getVisibleArticles();
    document.getElementById('readerLibraryHint').textContent = sourceTab === 'wiki'
      ? `Chinese Wikipedia results · highlighting ${label} words`
      : `${list.length} offline graded & saved articles · ranked for ${label}`;

    const statusBox = document.getElementById('readerStatusBox');
    const grid = document.getElementById('readerArticleGrid');
    grid.innerHTML = '';

    if (sourceTab === 'wiki' && wikiLoading) {
      statusBox.textContent = `Loading Chinese Wikipedia articles for “${wikiQuery}”…`;
      statusBox.classList.remove('hidden');
      return;
    }
    if (sourceTab === 'wiki' && wikiError) {
      statusBox.textContent = wikiError;
      statusBox.classList.remove('hidden');
      return;
    }

    if (list.length === 0) {
      statusBox.textContent = sourceTab === 'wiki'
        ? 'No Chinese Wikipedia articles found — try searching another topic above.'
        : 'No saved articles yet — paste your own Chinese text above!';
      statusBox.classList.remove('hidden');
      return;
    }
    statusBox.classList.add('hidden');

    const mLang = deps.getMeaningLang ? deps.getMeaningLang() : 'en';
    const frag = document.createDocumentFragment();
    list.forEach((art) => {
      const cov = computeArticleCoverage(art.paragraphs, index, chapterWordSet, getStatusFn);
      const loc = getReaderArticleLocale(art, mLang);
      const card = document.createElement('div');
      card.className = 'reader-article-card-item';
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      const isUserSaved = art.source !== 'starter' && sourceTab === 'saved';
      card.innerHTML = `
        <div>
          <div class="reader-card-top">
            <span>${escapeHTML(art.levelLabel)} · ${art.charCount} chars${cov.chapterMatches.length ? ` · ${cov.chapterMatches.length} ch.` : ''}</span>
            ${isUserSaved ? '<button type="button" class="reader-card-del" aria-label="Delete saved article">✕</button>' : '<span>›</span>'}
          </div>
          <p class="reader-card-zh">${escapeHTML(art.chineseTitle)}</p>
          <p class="reader-card-en">${escapeHTML(loc.title)}</p>
          <p class="reader-card-snippet">${escapeHTML(art.paragraphs[0] || '')}</p>
        </div>
        <div class="reader-card-cov">
          <div class="coverage-bar-track">
            <div class="coverage-bar-known" style="width:${cov.knownPct}%"></div>
            <div class="coverage-bar-learning" style="width:${cov.learningPct}%"></div>
          </div>
          <span class="reader-card-cov-pct">${cov.knownPct}% known</span>
        </div>
      `;
      const delBtn = card.querySelector('.reader-card-del');
      if (delBtn) {
        delBtn.onclick = (e) => {
          e.stopPropagation();
          deps.deleteSavedArticle(art.id);
          renderLibraryView();
        };
      }
      card.onclick = () => openArticle(art);
      card.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openArticle(art); } };
      frag.appendChild(card);
    });
    grid.appendChild(frag);
  }

  function renderArticleView(){
    if (!activeArticle) return;
    const { index, chapterWordSet, getStatusFn, statusMap, label } = getContextData();
    const list = getVisibleArticles();
    const idx = list.findIndex((a) => a.id === activeArticle.id);

    const pager = document.getElementById('readerPager');
    pager.classList.toggle('hidden', idx === -1 || list.length <= 1);
    if (idx !== -1) {
      document.getElementById('readerPositionText').textContent = `${idx + 1} / ${list.length}`;
      const prevBtn = document.getElementById('readerPrevBtn');
      const nextBtn = document.getElementById('readerNextBtn');
      prevBtn.disabled = idx <= 0;
      nextBtn.disabled = idx >= list.length - 1;
      prevBtn.onclick = () => { if (idx > 0) openArticle(list[idx - 1]); };
      nextBtn.onclick = () => { if (idx < list.length - 1) openArticle(list[idx + 1]); };
    }

    // Attribution
    const srcLink = activeArticle.sourceUrl && activeArticle.sourceUrl.startsWith('https://')
      ? ` · <a href="${escapeHTML(activeArticle.sourceUrl)}" target="_blank" rel="noopener noreferrer">Source ↗</a>`
      : '';
    document.getElementById('readerSourceMeta').innerHTML =
      `${escapeHTML(activeArticle.sourceName)} · ${escapeHTML(activeArticle.levelLabel)} · ${activeArticle.charCount} chars${srcLink}`;

    // Audio & Save controls
    const speakAllBtn = document.getElementById('readerSpeakAllBtn');
    speakAllBtn.textContent = isSpeakingAll ? '⏹ Stop' : '🔊 Listen';
    speakAllBtn.onclick = () => {
      if (isSpeakingAll) { stopAudio(); return; }
      const blocks = [
        { blockId: 'title', text: activeArticle.chineseTitle },
        ...activeArticle.paragraphs.map((p, i) => ({ blockId: `p-${i}`, text: p })),
      ];
      playReaderBlocks(blocks, { markAllButton: true });
    };

    const speedBtn = document.getElementById('readerSpeedBtn');
    speedBtn.textContent = slowAudio ? '0.75×' : '1.0×';
    speedBtn.onclick = () => {
      if (isSpeakingAll || currentReadingSpan) stopAudio();
      slowAudio = !slowAudio;
      renderArticleView();
    };

    const isSaved = deps.getSavedArticles().some((a) => a.id === activeArticle.id);
    const saveBtn = document.getElementById('readerSaveBtn');
    saveBtn.classList.toggle('hidden', activeArticle.source === 'starter');
    saveBtn.textContent = isSaved ? '✓ Saved' : '🔖 Save offline';
    saveBtn.classList.toggle('active', isSaved);
    saveBtn.onclick = () => {
      deps.toggleSaveArticle(activeArticle);
      renderArticleView();
    };

    // Interactive Title
    const mLang = deps.getMeaningLang ? deps.getMeaningLang() : 'en';
    const loc = getReaderArticleLocale(activeArticle, mLang);
    const titleBox = document.getElementById('readerTitleTokens');
    titleBox.innerHTML = '';
    let titleCursor = 0;
    tokenizeChineseParagraph(activeArticle.chineseTitle, index, chapterWordSet, getStatusFn, 'title').forEach((t) => {
      const el = createTokenElement(t, 'reader-tok-title');
      el.dataset.blockId = 'title';
      el.dataset.charStart = String(titleCursor);
      titleCursor += t.text.length;
      el.dataset.charEnd = String(titleCursor);
      titleBox.appendChild(el);
    });
    document.getElementById('readerEnglishTitle').textContent = loc.title || '';
    const introEl = document.getElementById('readerArticleIntro');
    introEl.classList.toggle('hidden', !loc.intro);
    introEl.textContent = loc.intro || '';

    // Coverage Bar + Actions
    const cov = computeArticleCoverage(activeArticle.paragraphs, index, chapterWordSet, getStatusFn);
    document.getElementById('readerCoverageStats').textContent =
      `${cov.knownPct}% Known (${cov.knownWords}) · ${cov.learningPct}% Learning (${cov.learningWords}) · ${cov.newPct}% New`;
    document.getElementById('readerCoverageChapter').textContent =
      cov.chapterMatches.length ? `${cov.chapterMatches.length} words from ${label}` : '';
    document.getElementById('readerCovKnownFill').style.width = `${cov.knownPct}%`;
    document.getElementById('readerCovLearningFill').style.width = `${cov.learningPct}%`;

    const quizBtn = document.getElementById('readerQuizWordsBtn');
    quizBtn.classList.toggle('hidden', cov.articleVocab.length < 2);
    quizBtn.textContent = `▶ Quiz ${cov.articleVocab.length} words`;
    quizBtn.onclick = () => deps.startPracticeRound(cov.articleVocab);

    const fcBtn = document.getElementById('readerFlashcardWordsBtn');
    fcBtn.classList.toggle('hidden', cov.articleVocab.length === 0);
    fcBtn.onclick = () => deps.startFlashcards(cov.articleVocab, 'reader', 'char');

    const newInArticle = cov.articleVocab.filter((w) => deriveWordStatus(w, statusMap) === 'new');
    const markBtn = document.getElementById('readerMarkNewLearningBtn');
    markBtn.classList.toggle('hidden', newInArticle.length === 0);
    markBtn.textContent = `Mark ${newInArticle.length} new → Learning`;
    markBtn.onclick = () => {
      deps.batchSetWordStatus(newInArticle.map((w) => statKey(w.c, w.m)), 'learning');
      renderArticleView();
    };

    // Reader Display Toolbar
    document.querySelectorAll('#readerPinyinModeRow [data-rpinyin]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.rpinyin === pinyinMode);
      btn.onclick = () => { pinyinMode = btn.dataset.rpinyin; renderArticleView(); };
    });
    const hlBtn = document.getElementById('readerHighlightsBtn');
    hlBtn.classList.toggle('active', showHighlights);
    hlBtn.onclick = () => { showHighlights = !showHighlights; renderArticleView(); };

    const transBtn = document.getElementById('readerTranslationBtn');
    const hasTrans = Array.isArray(activeArticle.translations) && activeArticle.translations.length > 0;
    transBtn.classList.toggle('hidden', !hasTrans);
    transBtn.classList.toggle('active', showTranslation);
    transBtn.textContent = showTranslation ? 'Hide translation' : 'Translation';
    transBtn.onclick = () => { showTranslation = !showTranslation; renderArticleView(); };

    document.querySelectorAll('#readerFontSizeRow [data-rsize]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.rsize === fontSize);
      btn.onclick = () => { fontSize = btn.dataset.rsize; renderArticleView(); };
    });

    // Paragraphs
    const paraBox = document.getElementById('readerParagraphs');
    paraBox.innerHTML = '';
    const sizeCls = fontSize === 'sm' ? 'reader-tok-sm' : fontSize === 'lg' ? 'reader-tok-lg' : 'reader-tok-md';
    activeArticle.paragraphs.forEach((rawPara, pIdx) => {
      const blockId = `p-${pIdx}`;
      const row = document.createElement('div');
      row.className = 'reader-para-row';
      row.dataset.blockId = blockId;
      const line = document.createElement('div');
      line.className = 'reader-para-line';
      const tokensWrap = document.createElement('div');
      tokensWrap.className = 'reader-para-tokens';
      let cursor = 0;
      tokenizeChineseParagraph(rawPara, index, chapterWordSet, getStatusFn, blockId).forEach((tok) => {
        const el = createTokenElement(tok, sizeCls);
        el.dataset.blockId = blockId;
        el.dataset.charStart = String(cursor);
        cursor += tok.text.length;
        el.dataset.charEnd = String(cursor);
        tokensWrap.appendChild(el);
      });
      const speakBtn = document.createElement('button');
      speakBtn.type = 'button';
      speakBtn.className = 'reader-para-speak';
      speakBtn.setAttribute('aria-label', `Speak paragraph ${pIdx + 1}`);
      speakBtn.textContent = '🔊';
      speakBtn.onclick = (e) => {
        e.stopPropagation();
        playReaderBlocks([{ blockId, text: rawPara }], { markAllButton: false });
      };
      line.appendChild(tokensWrap);
      line.appendChild(speakBtn);
      row.appendChild(line);

      if (showTranslation && loc.translations && loc.translations[pIdx]) {
        const trans = document.createElement('p');
        trans.className = 'reader-para-trans';
        trans.textContent = loc.translations[pIdx];
        row.appendChild(trans);
      }
      paraBox.appendChild(row);
    });

    document.getElementById('readerLegend').classList.toggle('hidden', !showHighlights);
    if (currentReadingSpan) {
      updateReadingHighlight(
        currentReadingSpan.blockId,
        currentReadingSpan.start,
        currentReadingSpan.end,
        { scroll: false },
      );
    }
  }

  function render(){
    const isReading = !!activeArticle;
    document.getElementById('readerLibraryView').classList.toggle('hidden', isReading);
    document.getElementById('readerArticleView').classList.toggle('hidden', !isReading);
    if (isReading) renderArticleView();
    else renderLibraryView();
  }

  function bindStaticEvents(){
    document.getElementById('readerBackBtn').onclick = closeArticle;
    document.getElementById('readerPasteToggleBtn').onclick = () => {
      document.getElementById('readerPasteForm').classList.toggle('hidden');
    };
    document.getElementById('readerPasteForm').onsubmit = (e) => {
      e.preventDefault();
      const titleInput = document.getElementById('readerPasteTitle');
      const bodyInput = document.getElementById('readerPasteBody');
      const body = bodyInput.value.trim();
      if (!body) return;
      const paragraphs = body.split(/\n+/).map((l) => l.trim()).filter(Boolean);
      if (!paragraphs.length) return;
      const art = {
        id: `custom-${Date.now()}`,
        source: 'custom',
        sourceName: 'My Pasted Text',
        levelLabel: 'Custom Reading',
        chineseTitle: titleInput.value.trim() || paragraphs[0].slice(0, 16),
        englishTitle: 'Personal Chinese passage',
        intro: '',
        paragraphs,
        translations: [],
        charCount: countCjkChars(body),
        savedAt: Date.now(),
      };
      deps.toggleSaveArticle(art, true);
      titleInput.value = '';
      bodyInput.value = '';
      document.getElementById('readerPasteForm').classList.add('hidden');
      openArticle(art);
    };
    document.getElementById('readerWikiForm').onsubmit = (e) => {
      e.preventDefault();
      runWikiSearch(document.getElementById('readerWikiInput').value);
    };
    document.addEventListener('click', () => {
      if (popoverState && popoverState.pinned) closePopover();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && popoverState) closePopover();
    });
  }

  bindStaticEvents();

  return { render, setTarget, closePopover, stopAudio };
}
