// Switchable EN / TH / TH+EN meaning localization layer.
// Does NOT modify data.js so statKey(c, m) and localStorage progress stay 100% compatible.

import { statKey } from './quiz-logic.js';
import { TH_MEANINGS } from './th/index.js';
import { TH_READER_ARTICLES } from './th/reader.js';

export function normalizeMeaningLang(value){
  return (value === 'th' || value === 'both') ? value : 'en';
}

export function getThaiMeaning(wordOrChar, meaningOpt = null){
  let key;
  if (typeof wordOrChar === 'object' && wordOrChar !== null) {
    key = statKey(wordOrChar.c, wordOrChar.m);
  } else {
    key = statKey(wordOrChar, meaningOpt);
  }
  const hit = TH_MEANINGS[key];
  return (typeof hit === 'string' && hit.trim()) ? hit.trim() : null;
}

// Returns display meaning string according to lang ('en' | 'th' | 'both').
// Automatically falls back to English w.m for words whose Thai deck hasn't been added yet.
export function getDisplayMeaning(word, lang = 'en'){
  if (!word) return '';
  const en = String(word.m || '');
  const mode = normalizeMeaningLang(lang);
  if (mode === 'en') return en;
  const th = getThaiMeaning(word);
  if (!th) return en;
  if (mode === 'both') return `${th} · ${en}`;
  return th;
}

// Returns localized title, intro, and paragraph translations for a graded Reader article.
export function getReaderArticleLocale(article, lang = 'en'){
  if (!article) return { title: '', intro: '', translations: [] };
  const enTitle = article.englishTitle || '';
  const enIntro = article.intro || '';
  const enTrans = Array.isArray(article.translations) ? article.translations : [];
  const mode = normalizeMeaningLang(lang);
  const thArt = article.id ? TH_READER_ARTICLES[article.id] : null;

  if (mode === 'en' || !thArt) {
    return { title: enTitle, intro: enIntro, translations: enTrans };
  }
  if (mode === 'th') {
    return {
      title: thArt.title || enTitle,
      intro: thArt.intro || enIntro,
      translations: Array.isArray(thArt.translations) && thArt.translations.length
        ? thArt.translations
        : enTrans,
    };
  }
  // mode === 'both'
  const mergedTrans = enTrans.map((enLine, i) => {
    const thLine = thArt.translations && thArt.translations[i];
    return thLine ? `${thLine}\n${enLine}` : enLine;
  });
  return {
    title: thArt.title ? `${thArt.title} · ${enTitle}` : enTitle,
    intro: thArt.intro || enIntro,
    translations: mergedTrans,
  };
}
