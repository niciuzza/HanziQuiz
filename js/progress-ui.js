// My Progress (Character Grid toggle, 52-week Check-in Heatmap, Weekly Activity chart,
// 6-tab Word Explorer) & Component Family screen controller.
// Extracted from script.js following the createXxxController(deps) pattern used by
// js/quiz-ui.js, js/flashcards-ui.js, js/reader-ui.js, and js/char-grid-ui.js.

import { spacedPinyin } from './pinyin.js';
import { SRS_LEVELS, srsBadgeHTML } from './srs.js';
import { escapeHTML, statKey } from './quiz-logic.js';
import { computeCheckinStats, buildHeatmapWeeks } from './activity.js';
import { componentGloss, componentPinyin, wordsWithComponent } from './composition.js';
import { speak } from './speech.js';
import { deriveWordStatus } from './learning.js';
import { replayAnim } from './motion.js';

const LIST_SORT_ORDER = ['HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6', 'ES1', 'ES2'];

export function createProgressController(deps){
  const pageSize = deps.pageSize || 100;
  let activeProgressView = 'grid'; // 'grid' | 'overview'
  let activeProgressTab = 'learning'; // 'learning' | 'mastered' | 'flashcard' | 'writing' | 'wrong' | 'dontknow'
  let progressTabRenderLimit = pageSize;
  let progressSortMode = 'list'; // 'list' | 'percent'
  const progressTags = new Set();
  const progressSrsLevels = new Set();
  const familyTags = new Set();

  function progressPool(){
    return deps.getCombinedPool().filter((w) => progressTags.size === 0 || w.tags.some((t) => progressTags.has(t)));
  }

  function renderProgressFilterRow(containerId, onChange, tagsOverride){
    deps.renderTagFilterRow(containerId, progressTags, onChange, tagsOverride);
  }

  function listSortIndex(tags){
    const idx = LIST_SORT_ORDER.indexOf(deps.primaryTag(tags));
    return idx === -1 ? LIST_SORT_ORDER.length : idx;
  }

  function sortProgressWords(words, field, percentFields){
    const [okField, badField] = percentFields || ['correct', 'wrong'];
    const sorted = [...words];
    if (progressSortMode === 'percent') {
      sorted.sort((a, b) => {
        const seenA = a[okField] + a[badField];
        const seenB = b[okField] + b[badField];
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

  function renderSrsLevelFilterRow(containerId, onChange){
    const row = document.getElementById(containerId);
    row.innerHTML = '';
    SRS_LEVELS.forEach((lvl, i) => {
      const btn = document.createElement('button');
      btn.className = 'srs-filter-btn';
      btn.innerHTML = `${lvl.icon}<span>${lvl.label}</span>`;
      const refresh = () => { btn.classList.toggle('active', progressSrsLevels.has(i)); };
      btn.onclick = () => {
        if (progressSrsLevels.has(i)) progressSrsLevels.delete(i);
        else progressSrsLevels.add(i);
        refresh();
        onChange();
      };
      refresh();
      row.appendChild(btn);
    });
  }

  function writingPracticePool(){
    return progressPool().filter((w) => w.writeCorrect > 0 || w.writeWrong > 0);
  }

  function flashcardStudiedPool(){
    return deps.getCombinedPool().filter((w) => w.srs
      && (progressSrsLevels.size === 0 || progressSrsLevels.has(w.srs.intervalIndex))
      && (progressTags.size === 0 || w.tags.some((t) => progressTags.has(t))));
  }

  function buildWritingProgressRow(w, onCleared){
    const badges = w.tags.map(deps.badgeHTML).join(' ');
    const seen = w.writeCorrect + w.writeWrong;
    const acc = seen > 0 ? Math.round(100 * w.writeCorrect / seen) : null;
    const row = document.createElement('div');
    row.className = 'word-row clickable';
    row.innerHTML = `
      <span class="char">${escapeHTML(w.c)}</span>
      <span class="pinyin">${escapeHTML(spacedPinyin(w.p))}</span>
      <span class="meaning">${escapeHTML(deps.displayMeaning(w))}</span>
      <span class="row-meta">
        <span class="tags">${badges}</span>
        <span class="acc">${acc !== null ? acc + '%' : 'new'}</span>
        <button class="del-btn" aria-label="Clear">✕</button>
      </span>
    `;
    row.querySelector('.del-btn').onclick = (e) => {
      e.stopPropagation();
      deps.clearWordWriting(w.c, w.m);
      if (onCleared) onCleared();
    };
    deps.bindRowActivation(row, () => deps.showWordDetail(w, 'myProgress'));
    return row;
  }

  function buildFlashcardProgressRow(w, onCleared){
    const badges = w.tags.map(deps.badgeHTML).join(' ');
    const row = document.createElement('div');
    row.className = 'word-row clickable';
    row.innerHTML = `
      <span class="char">${escapeHTML(w.c)}</span>
      <span class="pinyin">${escapeHTML(spacedPinyin(w.p))}</span>
      <span class="meaning">${escapeHTML(deps.displayMeaning(w))}</span>
      <span class="row-meta">
        <span class="tags">${badges}</span>
        ${srsBadgeHTML(w.srs.intervalIndex)}
      </span>
      <button class="del-btn" aria-label="Clear">✕</button>
    `;
    row.querySelector('.del-btn').onclick = () => {
      deps.clearWordSrs(w.c, w.m);
      if (onCleared) onCleared();
    };
    deps.bindRowActivation(row, () => deps.showWordDetail(w, 'myProgress'));
    return row;
  }

  function resetProgressField(field, label, onDone){
    const scopeLabel = progressTags.size === 0 ? 'all lists' : [...progressTags].join(', ');
    const ok = confirm(`Clear "${label}" history for ${scopeLabel}? This can't be undone.`);
    if (!ok) return;
    progressPool().forEach((w) => deps.clearWordStat(w.c, w.m, field));
    onDone();
  }

  function renderCheckinHeatmap(){
    const grid = document.getElementById('checkinHeatmapGrid');
    const monthRow = document.getElementById('checkinMonthRow');
    const detailEl = document.getElementById('checkinDetailText');
    if (!grid || !monthRow) return;

    const activityMap = deps.getActivityMap();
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
    const DAILY_GOAL = deps.getPrefsState().dailyGoal;
    const MAX_BAR_PX = 62;
    const activityMap = deps.getActivityMap();
    const now = new Date();
    const days = [];
    let weekSum = 0;
    for (let offset = 6; offset >= 0; offset--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
      const key = deps.todayDateKey(d);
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

  function renderProgressTab(){
    document.querySelectorAll('#progressTabsRow [data-ptab]').forEach((btn) => {
      const active = btn.dataset.ptab === activeProgressTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    const isFc = activeProgressTab === 'flashcard';
    renderProgressFilterRow('progressTabListFilterRow', () => {
      progressTabRenderLimit = pageSize;
      renderProgress();
    }, isFc ? deps.chapterTaggedListTags() : undefined);

    const srsRow = document.getElementById('progressTabSrsFilterRow');
    const sortRow = document.getElementById('progressTabSortRow');
    srsRow.classList.toggle('hidden', !isFc);
    sortRow.classList.toggle('hidden', isFc);
    if (isFc) {
      renderSrsLevelFilterRow('progressTabSrsFilterRow', () => {
        progressTabRenderLimit = pageSize;
        renderProgress();
      });
    } else {
      renderProgressSortRow('progressTabSortRow', () => {
        progressTabRenderLimit = pageSize;
        renderProgressTab();
      });
    }

    const statusMap = deps.getStatusMap();
    let items = [];
    let emptyMsg = 'Nothing here yet.';
    let buildRow = null;
    let practiceLabel = '';
    let onPractice = null;
    let onReset = null;

    if (activeProgressTab === 'learning') {
      items = sortProgressWords(progressPool().filter((w) => deriveWordStatus(w, statusMap) === 'learning'), 'wrong');
      emptyMsg = 'No words in Learning yet — mark words in Character Grid or start a chapter!';
      buildRow = (w) => deps.buildWordRow(w, null, renderProgress, 'myProgress');
      practiceLabel = `🗂️ Study learning (${items.length})`;
      onPractice = () => deps.startFlashcards(items.slice(0, 30), { from: 'myProgress', mode: 'char' });
      onReset = () => {
        if (!confirm('Clear explicit "Learning" marks in the filtered lists?')) return;
        items.forEach((w) => {
          const k = statKey(w.c, w.m);
          if (statusMap[k] === 'learning') delete statusMap[k];
        });
        deps.saveStatusMap();
        renderProgress();
      };
    } else if (activeProgressTab === 'mastered') {
      items = sortProgressWords(progressPool().filter((w) => deriveWordStatus(w, statusMap) === 'known'), 'correct');
      emptyMsg = 'No known words yet — answer quiz questions or mark Known in Character Grid.';
      buildRow = (w) => deps.buildWordRow(w, 'correct', renderProgress, 'myProgress');
      practiceLabel = `▶ Practice known (${items.length})`;
      onPractice = () => deps.startPracticeRound(items);
      onReset = () => resetProgressField('correct', 'mastered', renderProgress);
    } else if (activeProgressTab === 'flashcard') {
      items = flashcardStudiedPool().sort((a, b) => a.srs.intervalIndex - b.srs.intervalIndex);
      emptyMsg = 'No words studied in Flashcard mode yet.';
      buildRow = (w) => buildFlashcardProgressRow(w, renderProgress);
      practiceLabel = `▶ Review flashcards (${items.length})`;
      onPractice = () => deps.startFlashcards(items, { from: 'myProgress', mode: 'char' });
      onReset = () => {
        const levelLabel = progressSrsLevels.size === 0 ? 'all levels' : [...progressSrsLevels].map((i) => SRS_LEVELS[i].label).join(', ');
        const listLabel = progressTags.size === 0 ? 'all lists' : [...progressTags].join(', ');
        if (!confirm(`Clear flashcard study progress for ${levelLabel} (${listLabel})? This can't be undone.`)) return;
        flashcardStudiedPool().forEach((w) => deps.clearWordSrs(w.c, w.m));
        renderProgress();
      };
    } else if (activeProgressTab === 'writing') {
      items = sortProgressWords(writingPracticePool(), 'writeCorrect', ['writeCorrect', 'writeWrong']);
      emptyMsg = 'No words practiced with Write mode yet.';
      buildRow = (w) => buildWritingProgressRow(w, renderProgress);
      practiceLabel = `▶ Practice writing (${items.length})`;
      onPractice = () => deps.startFlashcards(items, { from: 'myProgress', mode: 'writing' });
      onReset = () => {
        const scopeLabel = progressTags.size === 0 ? 'all lists' : [...progressTags].join(', ');
        if (!confirm(`Clear writing-practice progress for ${scopeLabel}? This can't be undone.`)) return;
        writingPracticePool().forEach((w) => deps.clearWordWriting(w.c, w.m));
        renderProgress();
      };
    } else if (activeProgressTab === 'wrong') {
      items = sortProgressWords(progressPool().filter((w) => w.wrong > 0), 'wrong');
      emptyMsg = 'No wrong answers yet — nice!';
      buildRow = (w) => deps.buildWordRow(w, 'wrong', renderProgress, 'myProgress');
      practiceLabel = `▶ Practice wrong words (${items.length})`;
      onPractice = () => deps.startPracticeRound(items);
      onReset = () => resetProgressField('wrong', 'gotten wrong', renderProgress);
    } else {
      items = sortProgressWords(progressPool().filter((w) => w.dontknow > 0), 'dontknow');
      emptyMsg = 'Nothing marked "I don\'t know" yet.';
      buildRow = (w) => deps.buildWordRow(w, 'dontknow', renderProgress, 'myProgress');
      practiceLabel = `▶ Practice these words (${items.length})`;
      onPractice = () => deps.startPracticeRound(items);
      onReset = () => resetProgressField('dontknow', "marked I don't know", renderProgress);
    }

    deps.applyWordListView('progressTabList', 'progressTabGrid', 'progressTabViewListBtn', 'progressTabViewGridBtn');
    const emptyState = items.length === 0
      ? `<div class="empty-fox-state"><img src="icons/fox/fox-sleep.png" alt="" aria-hidden="true"><p>${escapeHTML(emptyMsg)}</p></div>`
      : null;
    deps.renderListOrGrid(items, emptyState, 'progressTabList', 'progressTabGrid', 'myProgress', buildRow, progressTabRenderLimit, () => {
      progressTabRenderLimit += pageSize;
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

  function renderProgress(){
    const pool = progressPool();
    const statusMap = deps.getStatusMap();
    const knownCount = pool.filter((w) => deriveWordStatus(w, statusMap) === 'known').length;
    const learningCount = pool.filter((w) => deriveWordStatus(w, statusMap) === 'learning').length;
    document.getElementById('progressLearningCount').textContent = learningCount;
    document.getElementById('progressWrongCount').textContent = pool.filter((w) => w.wrong > 0).length;
    document.getElementById('progressDontKnowCount').textContent = pool.filter((w) => w.dontknow > 0).length;
    document.getElementById('progressMasteredCount').textContent = knownCount;
    document.getElementById('progressFlashcardCount').textContent = flashcardStudiedPool().length;
    document.getElementById('progressWritingCount').textContent = writingPracticePool().length;
    document.getElementById('resetProgressBtn').textContent = progressTags.size === 0
      ? 'Reset quiz & writing'
      : `Reset (${[...progressTags].join(', ')})`;

    const todayCount = Number(deps.getActivityMap()[deps.todayDateKey()]) || 0;
    document.getElementById('progressBannerStat').textContent = `🏆 ${knownCount} Known · 🌱 ${learningCount} Learning`;
    document.getElementById('progressBannerTitle').textContent = todayCount > 0 ? 'Keep going! ✨' : 'Ready to study?';

    document.querySelectorAll('#progressViewSwitch [data-pview]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.pview === activeProgressView);
    });
    document.getElementById('progressGridView').classList.toggle('hidden', activeProgressView !== 'grid');
    document.getElementById('progressOverviewView').classList.toggle('hidden', activeProgressView !== 'overview');

    if (activeProgressView === 'grid') {
      deps.renderCharGrid();
    } else {
      renderCheckinHeatmap();
      renderWeeklyActivityChart();
      renderProgressTab();
    }
  }

  function renderComponentFamily(){
    const piece = deps.getFamilyComponent();
    if (!piece) { deps.charNavBack(); return; }
    const gloss = componentGloss(piece);
    const reading = componentPinyin(piece);
    document.getElementById('componentChar').textContent = piece;
    document.getElementById('componentPinyin').textContent = reading ? spacedPinyin(reading) : '';
    document.getElementById('componentGloss').textContent = gloss || '—';
    document.getElementById('componentSpeakBtn').onclick = () => speak(piece);
    const compKnownBtn = document.getElementById('componentKnownBtn');
    if (compKnownBtn) {
      const knownSet = deps.getKnownComponentSet();
      const isManual = deps.getManualKnownComponents().includes(piece);
      const isKnown = knownSet.has(piece);
      compKnownBtn.classList.toggle('is-known', isKnown);
      compKnownBtn.textContent = isManual
        ? `✓ “${piece}” marked known`
        : isKnown
        ? `✓ “${piece}” known via words`
        : `Mark “${piece}” known`;
      compKnownBtn.onclick = () => {
        deps.toggleKnownComponent(piece);
        renderComponentFamily();
      };
    }

    const usage = document.getElementById('familyUsage');
    usage.innerHTML = '';
    const usageCard = deps.buildComponentUsage(piece);
    if (usageCard) usage.appendChild(usageCard);

    deps.renderTagFilterRow('familyFilterRow', familyTags, renderComponentFamily);
    const pool = deps.getCombinedPool().filter((w) => familyTags.size === 0 || w.tags.some((t) => familyTags.has(t)));
    const family = deps.sortWordsByPinyin(wordsWithComponent(piece, pool));
    deps.applyWordListView('familyList', 'familyGrid', 'familyViewListBtn', 'familyViewGridBtn');
    const label = document.getElementById('familyCount');
    label.textContent = family.length
      ? `${family.length} word${family.length === 1 ? '' : 's'} using ${piece}`
      : '';
    const emptyState = family.length === 0
      ? `<div class="empty-fox-state"><img src="icons/fox/fox-think.png" alt="" aria-hidden="true"><p>No words with ${escapeHTML(piece)} in the selected lists.</p></div>`
      : null;
    deps.renderListOrGrid(family, emptyState, 'familyList', 'familyGrid', 'componentFamily',
      (w) => deps.buildWordRow(w, null, null, 'componentFamily'));
  }

  function resetTabRenderLimit(){
    progressTabRenderLimit = pageSize;
  }

  // Bind DOM listeners once on controller creation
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
    btn.onclick = () => {
      activeProgressTab = btn.dataset.ptab;
      progressTabRenderLimit = pageSize;
      renderProgressTab();
    };
  });
  document.getElementById('resetProgressBtn').onclick = () => {
    const scopeLabel = progressTags.size === 0 ? 'all lists' : [...progressTags].join(', ');
    const ok = confirm(`Reset quiz progress for ${scopeLabel}? This clears correct/wrong/"don't know" history and writing-practice stats for those words. This can't be undone.`);
    if (!ok) return;
    const statsMap = deps.getStatsMap();
    progressPool().forEach((w) => { delete statsMap[statKey(w.c, w.m)]; });
    deps.saveStats();
    renderProgress();
  };

  return {
    renderProgress,
    renderProgressTab,
    renderWeeklyActivityChart,
    renderComponentFamily,
    resetTabRenderLimit,
  };
}
