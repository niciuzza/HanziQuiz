// User preference persistence & DOM sync helpers (theme, palette, font, boolean toggles).

export const PREF_KEYS = {
  theme: 'hsk-vocab-theme',
  palette: 'hsk-vocab-palette',
  autoPlaySound: 'hsk-vocab-autoplay-sound',
  hardMode: 'hsk-vocab-hard-mode',
  lookAlikeChoices: 'hsk-vocab-lookalike-choices',
  hanziFont: 'hsk-vocab-hanzi-font',
  writingInputMode: 'hsk-vocab-writing-input',
  wordListView: 'hsk-vocab-word-list-view',
};

export function normalizePalette(value){
  return (value === 'indigo' || value === 'sage') ? value : 'pastel';
}

export function normalizeHanziFont(value){
  return (value === 'sans' || value === 'hand') ? value : 'serif';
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

export function createPrefsController(){
  const state = {
    darkMode: false,
    palette: 'pastel',
    autoPlaySound: true,
    hardMode: false,
    lookAlikeChoices: false,
    hanziFont: 'serif',
    writingInputMode: 'draw',
    wordListView: 'list',
  };

  function applyTheme(){
    document.documentElement.dataset.theme = state.darkMode ? 'dark' : 'light';
    syncToggleEl('darkModeToggle', state.darkMode);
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
  function applyHanziFont(){
    document.body.classList.remove('hanzi-font-serif', 'hanzi-font-sans', 'hanzi-font-hand');
    document.body.classList.add(`hanzi-font-${state.hanziFont}`);
    document.querySelectorAll('[data-font]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.font === state.hanziFont);
    });
  }

  return {
    state,
    loadAll(){
      const savedTheme = readStorage(PREF_KEYS.theme);
      state.darkMode = savedTheme
        ? savedTheme === 'dark'
        : !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
      state.palette = normalizePalette(readStorage(PREF_KEYS.palette));
      state.autoPlaySound = readBoolPref(PREF_KEYS.autoPlaySound, true);
      state.hardMode = readBoolPref(PREF_KEYS.hardMode, false);
      state.lookAlikeChoices = readBoolPref(PREF_KEYS.lookAlikeChoices, false);
      state.hanziFont = normalizeHanziFont(readStorage(PREF_KEYS.hanziFont));
      state.writingInputMode = readStorage(PREF_KEYS.writingInputMode) === 'type' ? 'type' : 'draw';
      state.wordListView = readStorage(PREF_KEYS.wordListView) === 'grid' ? 'grid' : 'list';

      applyTheme();
      applyPalette();
      syncToggleEl('autoPlaySoundToggle', state.autoPlaySound);
      syncToggleEl('hardModeToggle', state.hardMode);
      syncToggleEl('lookAlikeToggle', state.lookAlikeChoices);
      applyHanziFont();
    },
    setDarkMode(on){
      state.darkMode = !!on;
      writeStorage(PREF_KEYS.theme, state.darkMode ? 'dark' : 'light');
      applyTheme();
    },
    toggleDarkMode(){ this.setDarkMode(!state.darkMode); },
    setPalette(next){
      state.palette = normalizePalette(next);
      writeStorage(PREF_KEYS.palette, state.palette);
      applyPalette();
    },
    setBoolPref(name, toggleId, value){
      state[name] = !!value;
      writeStorage(PREF_KEYS[name], state[name]);
      syncToggleEl(toggleId, state[name]);
    },
    toggleBoolPref(name, toggleId){
      this.setBoolPref(name, toggleId, !state[name]);
    },
    setHanziFont(font){
      state.hanziFont = normalizeHanziFont(font);
      writeStorage(PREF_KEYS.hanziFont, state.hanziFont);
      applyHanziFont();
    },
    setWritingInputMode(mode){
      state.writingInputMode = mode === 'type' ? 'type' : 'draw';
      writeStorage(PREF_KEYS.writingInputMode, state.writingInputMode);
    },
    setWordListView(mode){
      state.wordListView = mode === 'grid' ? 'grid' : 'list';
      writeStorage(PREF_KEYS.wordListView, state.wordListView);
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
        theme: state.darkMode ? 'dark' : 'light',
        palette: state.palette,
        autoPlaySound: state.autoPlaySound,
        hardMode: state.hardMode,
        lookAlikeChoices: state.lookAlikeChoices,
        hanziFont: state.hanziFont,
        writingInputMode: state.writingInputMode,
        wordListView: state.wordListView,
      };
    },
    applyBackupSettings(s){
      if (!s || typeof s !== 'object') return;
      if (s.theme === 'dark' || s.theme === 'light') this.setDarkMode(s.theme === 'dark');
      if (s.palette === 'pastel' || s.palette === 'paper' || s.palette === 'indigo' || s.palette === 'sage') {
        this.setPalette(s.palette);
      }
      if (typeof s.autoPlaySound === 'boolean') this.setBoolPref('autoPlaySound', 'autoPlaySoundToggle', s.autoPlaySound);
      if (typeof s.hardMode === 'boolean') this.setBoolPref('hardMode', 'hardModeToggle', s.hardMode);
      if (typeof s.lookAlikeChoices === 'boolean') this.setBoolPref('lookAlikeChoices', 'lookAlikeToggle', s.lookAlikeChoices);
      if (s.hanziFont === 'serif' || s.hanziFont === 'sans' || s.hanziFont === 'hand') this.setHanziFont(s.hanziFont);
      if (s.writingInputMode === 'draw' || s.writingInputMode === 'type') this.setWritingInputMode(s.writingInputMode);
      if (s.wordListView === 'list' || s.wordListView === 'grid') this.setWordListView(s.wordListView);
    },
  };
}
