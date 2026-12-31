// User preference persistence & DOM sync helpers (theme, palette, font, boolean toggles).

export const PREF_KEYS = {
  theme: 'hsk-vocab-theme',
  palette: 'hsk-vocab-palette',
  autoPlaySound: 'hsk-vocab-autoplay-sound',
  sfxEnabled: 'hsk-vocab-sfx-enabled',
  dailyGoal: 'hsk-vocab-daily-goal',
  hardMode: 'hsk-vocab-hard-mode',
  lookAlikeChoices: 'hsk-vocab-lookalike-choices',
  hanziFont: 'hsk-vocab-hanzi-font',
  meaningLang: 'hsk-vocab-meaning-lang',
  listeningChoiceStyle: 'hsk-vocab-listen-style',
  writingInputMode: 'hsk-vocab-writing-input',
  wordListView: 'hsk-vocab-word-list-view',
};

export const DAILY_GOAL_OPTIONS = [10, 20, 30, 50];
export const DAILY_GOAL_MIN = 1;
export const DAILY_GOAL_MAX = 500;

export function normalizeDailyGoal(value){
  if (value === null || value === undefined || value === '') return 20;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < DAILY_GOAL_MIN) return 20;
  return Math.min(DAILY_GOAL_MAX, n);
}

export function normalizeThemeMode(value){
  return (value === 'light' || value === 'dark') ? value : 'system';
}

export function normalizePalette(value){
  return (value === 'indigo' || value === 'sage') ? value : 'pastel';
}

export function normalizeHanziFont(value){
  return (value === 'sans' || value === 'hand') ? value : 'serif';
}

export function normalizeMeaningLang(value){
  return (value === 'th' || value === 'both') ? value : 'en';
}

export function normalizeListeningStyle(value){
  return (value === 'hanzi' || value === 'meaning') ? value : 'both';
}

export function readStorage(key, fallback = null){
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch (e) {
    return fallback;
  }
}

export function writeStorage(key, value){
  try { localStorage.setItem(key, String(value)); } catch (e) {}
}

export function readBoolPref(key, defaultValue = false){
  const saved = readStorage(key, null);
  return saved === null ? defaultValue : saved === 'true';
}

export function syncToggleEl(elOrId, on){
  const el = typeof elOrId === 'string' ? document.getElementById(elOrId) : elOrId;
  if (!el) return;
  el.classList.toggle('on', !!on);
  el.setAttribute('aria-checked', String(!!on));
}

export function syncMetaThemeColor(){
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  try {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    if (bg) meta.setAttribute('content', bg);
  } catch (e) {}
}

export function createPrefsController(options = {}){
  const onChange = typeof options.onChange === 'function' ? options.onChange : null;
  let suppressChange = false;
  function notifyChange(){
    if (!suppressChange && onChange) onChange();
  }
  const state = {
    themeMode: 'system',
    darkMode: false,
    palette: 'pastel',
    autoPlaySound: true,
    sfxEnabled: true,
    dailyGoal: 20,
    hardMode: false,
    lookAlikeChoices: false,
    hanziFont: 'serif',
    meaningLang: 'en',
    listeningChoiceStyle: 'both',
    writingInputMode: 'draw',
    wordListView: 'list',
  };

  let systemThemeMedia = null;
  function systemPrefersDark(){
    return !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }
  function applyTheme(){
    state.darkMode = state.themeMode === 'dark' || (state.themeMode === 'system' && systemPrefersDark());
    document.documentElement.dataset.theme = state.darkMode ? 'dark' : 'light';
    document.querySelectorAll('#themeModeRow [data-theme-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.themeMode === state.themeMode);
    });
    syncMetaThemeColor();
  }
  function applyPalette(){
    if (state.palette === 'pastel') delete document.documentElement.dataset.palette;
    else document.documentElement.dataset.palette = state.palette;
    document.querySelectorAll('#paletteRow [data-palette]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.palette === state.palette);
    });
    syncMetaThemeColor();
  }
  function applyDailyGoal(){
    document.querySelectorAll('#dailyGoalRow [data-goal]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.goal) === state.dailyGoal);
    });
    const customInput = document.getElementById('dailyGoalCustomInput');
    if (customInput) customInput.value = String(state.dailyGoal);
  }
  function applyHanziFont(){
    document.body.classList.remove('hanzi-font-serif', 'hanzi-font-sans', 'hanzi-font-hand');
    document.body.classList.add(`hanzi-font-${state.hanziFont}`);
    document.querySelectorAll('[data-font]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.font === state.hanziFont);
    });
  }
  function applyMeaningLang(){
    document.documentElement.dataset.meaningLang = state.meaningLang;
    document.querySelectorAll('#meaningLangRow [data-meaning-lang]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.meaningLang === state.meaningLang);
    });
  }
  function applyListeningStyle(){
    document.querySelectorAll('#listenStyleRow [data-listen-style]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.listenStyle === state.listeningChoiceStyle);
    });
  }

  return {
    state,
    loadAll(){
      state.themeMode = normalizeThemeMode(readStorage(PREF_KEYS.theme));
      if (!systemThemeMedia && typeof window !== 'undefined' && window.matchMedia) {
        systemThemeMedia = window.matchMedia('(prefers-color-scheme: dark)');
        const onSystemChange = () => { if (state.themeMode === 'system') applyTheme(); };
        if (systemThemeMedia && typeof systemThemeMedia.addEventListener === 'function') {
          systemThemeMedia.addEventListener('change', onSystemChange);
        } else if (systemThemeMedia && typeof systemThemeMedia.addListener === 'function') {
          systemThemeMedia.addListener(onSystemChange);
        }
      }
      state.palette = normalizePalette(readStorage(PREF_KEYS.palette));
      state.autoPlaySound = readBoolPref(PREF_KEYS.autoPlaySound, true);
      state.sfxEnabled = readBoolPref(PREF_KEYS.sfxEnabled, true);
      state.dailyGoal = normalizeDailyGoal(readStorage(PREF_KEYS.dailyGoal, 20));
      state.hardMode = readBoolPref(PREF_KEYS.hardMode, false);
      state.lookAlikeChoices = readBoolPref(PREF_KEYS.lookAlikeChoices, false);
      state.hanziFont = normalizeHanziFont(readStorage(PREF_KEYS.hanziFont));
      state.meaningLang = normalizeMeaningLang(readStorage(PREF_KEYS.meaningLang));
      state.listeningChoiceStyle = normalizeListeningStyle(readStorage(PREF_KEYS.listeningChoiceStyle));
      state.writingInputMode = readStorage(PREF_KEYS.writingInputMode) === 'type' ? 'type' : 'draw';
      state.wordListView = readStorage(PREF_KEYS.wordListView) === 'grid' ? 'grid' : 'list';

      applyTheme();
      applyPalette();
      syncToggleEl('autoPlaySoundToggle', state.autoPlaySound);
      syncToggleEl('sfxToggle', state.sfxEnabled);
      applyDailyGoal();
      syncToggleEl('hardModeToggle', state.hardMode);
      syncToggleEl('lookAlikeToggle', state.lookAlikeChoices);
      applyHanziFont();
      applyMeaningLang();
      applyListeningStyle();
    },
    setThemeMode(mode){
      state.themeMode = normalizeThemeMode(mode);
      writeStorage(PREF_KEYS.theme, state.themeMode);
      applyTheme();
      notifyChange();
    },
    setDarkMode(on){
      this.setThemeMode(on ? 'dark' : 'light');
    },
    toggleDarkMode(){ this.setDarkMode(!state.darkMode); },
    setPalette(next){
      state.palette = normalizePalette(next);
      writeStorage(PREF_KEYS.palette, state.palette);
      applyPalette();
      notifyChange();
    },
    setBoolPref(name, toggleId, value){
      state[name] = !!value;
      writeStorage(PREF_KEYS[name], state[name]);
      syncToggleEl(toggleId, state[name]);
      notifyChange();
    },
    toggleBoolPref(name, toggleId){
      this.setBoolPref(name, toggleId, !state[name]);
    },
    setHanziFont(font){
      state.hanziFont = normalizeHanziFont(font);
      writeStorage(PREF_KEYS.hanziFont, state.hanziFont);
      applyHanziFont();
      notifyChange();
    },
    setMeaningLang(lang){
      state.meaningLang = normalizeMeaningLang(lang);
      writeStorage(PREF_KEYS.meaningLang, state.meaningLang);
      applyMeaningLang();
      notifyChange();
    },
    setListeningChoiceStyle(style){
      state.listeningChoiceStyle = normalizeListeningStyle(style);
      writeStorage(PREF_KEYS.listeningChoiceStyle, state.listeningChoiceStyle);
      applyListeningStyle();
      notifyChange();
    },
    setDailyGoal(goal){
      state.dailyGoal = normalizeDailyGoal(goal);
      writeStorage(PREF_KEYS.dailyGoal, state.dailyGoal);
      applyDailyGoal();
      notifyChange();
    },
    setWritingInputMode(mode){
      state.writingInputMode = mode === 'type' ? 'type' : 'draw';
      writeStorage(PREF_KEYS.writingInputMode, state.writingInputMode);
      notifyChange();
    },
    setWordListView(mode){
      state.wordListView = mode === 'grid' ? 'grid' : 'list';
      writeStorage(PREF_KEYS.wordListView, state.wordListView);
      notifyChange();
    },
    setupHanziFontMenu(triggerId, menuId){
      const trigger = document.getElementById(triggerId);
      const menu = document.getElementById(menuId);
      trigger.onclick = (e) => {
        e.stopPropagation();
        menu.classList.toggle('hidden');
      };
      menu.querySelectorAll('[data-font]').forEach((btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          this.setHanziFont(btn.dataset.font);
          menu.classList.add('hidden');
        };
      });
      document.addEventListener('click', (e) => {
        if (!menu.classList.contains('hidden') && !menu.contains(e.target) && e.target !== trigger) {
          menu.classList.add('hidden');
        }
      });
    },
    toBackupSettings(){
      return {
        theme: state.themeMode,
        palette: state.palette,
        autoPlaySound: state.autoPlaySound,
        sfxEnabled: state.sfxEnabled,
        dailyGoal: state.dailyGoal,
        hardMode: state.hardMode,
        lookAlikeChoices: state.lookAlikeChoices,
        hanziFont: state.hanziFont,
        meaningLang: state.meaningLang,
        listeningChoiceStyle: state.listeningChoiceStyle,
        writingInputMode: state.writingInputMode,
        wordListView: state.wordListView,
      };
    },
    applyBackupSettings(s){
      if (!s || typeof s !== 'object') return;
      suppressChange = true;
      try {
        if (s.theme === 'system' || s.theme === 'dark' || s.theme === 'light') this.setThemeMode(s.theme);
        if (s.palette === 'pastel' || s.palette === 'paper' || s.palette === 'indigo' || s.palette === 'sage') {
          this.setPalette(s.palette);
        }
        if (typeof s.autoPlaySound === 'boolean') this.setBoolPref('autoPlaySound', 'autoPlaySoundToggle', s.autoPlaySound);
        if (typeof s.sfxEnabled === 'boolean') this.setBoolPref('sfxEnabled', 'sfxToggle', s.sfxEnabled);
        if (s.dailyGoal !== undefined) this.setDailyGoal(s.dailyGoal);
        if (typeof s.hardMode === 'boolean') this.setBoolPref('hardMode', 'hardModeToggle', s.hardMode);
        if (typeof s.lookAlikeChoices === 'boolean') this.setBoolPref('lookAlikeChoices', 'lookAlikeToggle', s.lookAlikeChoices);
        if (s.hanziFont === 'serif' || s.hanziFont === 'sans' || s.hanziFont === 'hand') this.setHanziFont(s.hanziFont);
        if (s.meaningLang === 'en' || s.meaningLang === 'th' || s.meaningLang === 'both') this.setMeaningLang(s.meaningLang);
        if (s.listeningChoiceStyle === 'both' || s.listeningChoiceStyle === 'hanzi' || s.listeningChoiceStyle === 'meaning') {
          this.setListeningChoiceStyle(s.listeningChoiceStyle);
        }
        if (s.writingInputMode === 'draw' || s.writingInputMode === 'type') this.setWritingInputMode(s.writingInputMode);
        if (s.wordListView === 'list' || s.wordListView === 'grid') this.setWordListView(s.wordListView);
      } finally {
        suppressChange = false;
      }
    },
  };
}
