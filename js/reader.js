// Interactive Reader engine (100% static / offline-first):
// Forward Maximum Matching tokenizer over the full 5,600+ word vocabulary,
// character component breakdown, Reading Coverage %, offline starter passages,
// and direct CORS-enabled Chinese Wikipedia (zh.wikipedia.org) search & extract.

import { spacedPinyin } from './pinyin.js';
import { statKey } from './quiz-logic.js';
import { charPieces, componentGloss, componentPinyin } from './composition.js';

export const CJK_RE = /[\u4e00-\u9fff]/;

export function countCjkChars(text){
  const m = String(text || '').match(/[\u4e00-\u9fff]/g);
  return m ? m.length : 0;
}

export const STARTER_OFFLINE_ARTICLES = [
  {
    id: 'starter-es1-intro',
    source: 'starter',
    sourceName: 'Starter Reading',
    levelLabel: 'ES 1 · Ch 1–5',
    chineseTitle: '我的新朋友',
    englishTitle: 'My New Friend',
    intro: 'Short beginner introduction using core Easy Steps 1 & HSK 1 words.',
    paragraphs: [
      '你好！我叫小明，我是学生。今年我十二岁，我住在北京。',
      '我家有四口人：爸爸、妈妈、姐姐和我。爸爸是老师，妈妈是医生。',
      '今天我认识了一个新朋友。他叫大卫，他是英国人。我们都很高兴！',
    ],
    translations: [
      'Hello! My name is Xiaoming, and I am a student. This year I am twelve years old, and I live in Beijing.',
      'There are four people in my family: dad, mom, older sister, and me. Dad is a teacher, and mom is a doctor.',
      'Today I met a new friend. His name is David, and he is British. We are both very happy!',
    ],
    charCount: 83,
  },
  {
    id: 'starter-es1-day',
    source: 'starter',
    sourceName: 'Starter Reading',
    levelLabel: 'ES 1 · Daily Life',
    chineseTitle: '星期六的一天',
    englishTitle: 'A Saturday Out',
    intro: 'Everyday routine covering time, meals, weather, and hobbies.',
    paragraphs: [
      '今天是星期六，天气很好，不冷也不热。',
      '早上八点我起床，吃早饭，喝一杯牛奶。',
      '上午我和朋友去公园打篮球。中午我们在饭馆吃面条和饺子，真好吃！',
      '下午我回家看书、听音乐，晚上十点睡觉。',
    ],
    translations: [
      'Today is Saturday. The weather is great — neither cold nor hot.',
      'At eight in the morning I get up, eat breakfast, and drink a glass of milk.',
      'In the morning my friends and I go to the park to play basketball. At noon we eat noodles and dumplings at a restaurant — so delicious!',
      'In the afternoon I go home to read and listen to music, and I go to sleep at ten at night.',
    ],
    charCount: 82,
  },
  {
    id: 'starter-es2-travel',
    source: 'starter',
    sourceName: 'Starter Reading',
    levelLabel: 'ES 2 · Travel',
    chineseTitle: '坐火车去上海',
    englishTitle: 'Taking the Train to Shanghai',
    intro: 'Slightly longer passage with transport, shopping, and seasons.',
    paragraphs: [
      '这个假期我和家人打算坐火车去上海旅游。虽然坐飞机更快，但是坐火车可以看外面的风景。',
      '上海有很多高楼，也有很多漂亮的商店。妈妈想买新衣服，我想去书店买几本中文书。',
      '我们准备住三天，希望每天都是晴天！',
    ],
    translations: [
      'This holiday my family and I plan to take the train to travel to Shanghai. Although flying is faster, taking the train lets us see the scenery outside.',
      'Shanghai has many tall buildings and many pretty shops. Mom wants to buy new clothes, and I want to go to a bookstore to buy a few Chinese books.',
      'We plan to stay for three days — I hope every day is sunny!',
    ],
    charCount: 93,
  },
];

export function buildVocabIndex(pool){
  const byChar = new Map();
  let maxLen = 1;
  for (const w of pool) {
    const clean = (w.c || '').trim();
    if (!clean || !CJK_RE.test(clean)) continue;
    const len = Array.from(clean).length;
    if (len > maxLen && len <= 6) maxLen = len;
    const existing = byChar.get(clean);
    if (!existing) {
      byChar.set(clean, w);
    } else if (
      (w.tags && (w.tags.includes('ES1') || w.tags.includes('ES2')))
      && !(existing.tags && (existing.tags.includes('ES1') || existing.tags.includes('ES2')))
    ) {
      byChar.set(clean, w);
    }
  }
  return { byChar, maxLen: Math.min(6, maxLen) };
}

export function buildCharBreakdownList(wordText, byCharMap, charsMap, compMap){
  const chars = Array.from(wordText || '').filter((c) => CJK_RE.test(c));
  return chars.map((ch) => {
    const single = byCharMap ? byCharMap.get(ch) : null;
    const py = (single && spacedPinyin(single.p)) || componentPinyin(ch, compMap) || '';
    const hint = charsMap && charsMap[ch] ? charsMap[ch].h || '' : '';
    const gloss = (single && single.m) || componentGloss(ch, compMap) || hint || '';
    const components = charPieces(ch, charsMap).map((symbol) => ({
      symbol,
      gloss: componentGloss(symbol, compMap),
    }));
    return { char: ch, pinyin: py, gloss, components };
  });
}

// Forward Maximum Matching (FMM) tokenizer over our full vocabulary index
export function tokenizeChineseParagraph(text, index, chapterWordSet, getStatusFn, paragraphKey = 'p', charsMap, compMap){
  const chars = Array.from(String(text || ''));
  const tokens = [];
  let i = 0;
  let seq = 0;

  while (i < chars.length) {
    const ch = chars[i];
    if (!CJK_RE.test(ch)) {
      let j = i + 1;
      while (j < chars.length && !CJK_RE.test(chars[j])) j++;
      tokens.push({
        id: `${paragraphKey}-p-${seq++}`,
        type: 'plain',
        text: chars.slice(i, j).join(''),
        pinyin: '',
        meaning: '',
        status: 'known',
        isChapterWord: false,
      });
      i = j;
      continue;
    }

    let matched = null;
    let matchedLen = 1;
    const upper = Math.min(index.maxLen || 4, chars.length - i);
    for (let len = upper; len >= 1; len--) {
      const slice = chars.slice(i, i + len).join('');
      const hit = index.byChar.get(slice);
      if (hit) {
        matched = hit;
        matchedLen = len;
        break;
      }
    }

    if (matched) {
      const isChap = !!(
        chapterWordSet && (
          chapterWordSet.has(matched.c)
          || (matchedLen > 1 && Array.from(matched.c).some((c) => chapterWordSet.has(c)))
        )
      );
      tokens.push({
        id: `${paragraphKey}-w-${seq++}`,
        type: 'word',
        text: matched.c,
        pinyin: spacedPinyin(matched.p),
        meaning: matched.m,
        vocabWord: matched,
        status: getStatusFn ? getStatusFn(matched) : 'new',
        isChapterWord: isChap,
      });
      i += matchedLen;
    } else {
      const py = componentPinyin(ch, compMap) || '';
      const hint = charsMap && charsMap[ch] ? charsMap[ch].h || '' : '';
      const gloss = componentGloss(ch, compMap) || hint || 'Character outside current decks';
      tokens.push({
        id: `${paragraphKey}-c-${seq++}`,
        type: 'word',
        text: ch,
        pinyin: py,
        meaning: gloss,
        vocabWord: null,
        status: 'new',
        isChapterWord: !!(chapterWordSet && chapterWordSet.has(ch)),
      });
      i += 1;
    }
  }

  return tokens;
}

export function computeArticleCoverage(paragraphs, index, chapterWordSet, getStatusFn, charsMap, compMap){
  let totalWords = 0;
  let knownWords = 0;
  let learningWords = 0;
  let newWords = 0;
  const chapterMatchMap = new Map();
  const articleVocabMap = new Map();

  (paragraphs || []).forEach((para, idx) => {
    const tokens = tokenizeChineseParagraph(para, index, chapterWordSet, getStatusFn, `cov-${idx}`, charsMap, compMap);
    for (const tok of tokens) {
      if (tok.type !== 'word') continue;
      totalWords += 1;
      if (tok.status === 'known') knownWords += 1;
      else if (tok.status === 'learning') learningWords += 1;
      else newWords += 1;

      if (tok.vocabWord) {
        const k = statKey(tok.vocabWord.c, tok.vocabWord.m);
        articleVocabMap.set(k, tok.vocabWord);
        if (chapterWordSet && chapterWordSet.has(tok.vocabWord.c)) {
          chapterMatchMap.set(k, tok.vocabWord);
        }
      }
    }
  });

  const denom = Math.max(1, totalWords);
  const knownPct = Math.round((knownWords / denom) * 100);
  const learningPct = Math.round((learningWords / denom) * 100);
  const newPct = Math.max(0, 100 - knownPct - learningPct);
  return {
    totalWords,
    knownWords,
    learningWords,
    newWords,
    knownPct,
    learningPct,
    newPct,
    chapterMatches: [...chapterMatchMap.values()],
    articleVocab: [...articleVocabMap.values()],
  };
}

export function extractWikiTopics(chapterWords, limit = 6){
  const cleanMulti = (chapterWords || [])
    .filter((w) => {
      const len = Array.from(w.c || '').length;
      return len >= 2 && CJK_RE.test(w.c) && !/[（）()…\s]/.test(w.c);
    });
  const nounsFirst = cleanMulti
    .filter((w) => /noun|place|food|travel|nature|school|household/i.test(`${w.pos || ''} ${w.topic || ''}`))
    .map((w) => w.c);
  const rest = cleanMulti.map((w) => w.c);
  return [...new Set([...nounsFirst, ...rest])].slice(0, limit);
}

// Direct browser fetch against Chinese Wikipedia MediaWiki API (supports CORS via origin=*)
export async function fetchWikipediaArticles(query){
  const clean = String(query || '').trim().slice(0, 60);
  if (!clean) return [];
  const searchUrl = `https://zh.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(clean)}&utf8=1&format=json&srlimit=4&variant=zh-cn&origin=*`;
  const searchRes = await fetch(searchUrl);
  if (!searchRes.ok) throw new Error(`Wikipedia HTTP ${searchRes.status}`);
  const searchData = await searchRes.json();
  const titles = ((searchData.query && searchData.query.search) || [])
    .map((s) => s.title)
    .filter((t) => t && !t.includes('消歧义'));
  if (titles.length === 0) return [];

  const extractUrl = `https://zh.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&redirects=1&variant=zh-cn&format=json&origin=*&titles=${encodeURIComponent(titles.join('|'))}`;
  const extractRes = await fetch(extractUrl);
  if (!extractRes.ok) throw new Error(`Wikipedia HTTP ${extractRes.status}`);
  const extractData = await extractRes.json();
  const pages = Object.values((extractData.query && extractData.query.pages) || {});

  const articles = [];
  for (const page of pages) {
    if (!page.title || !page.extract) continue;
    const paragraphs = page.extract
      .split(/\n+/)
      .map((p) => p.trim())
      .filter((p) => countCjkChars(p) >= 12 && !p.startsWith('地理重定向'))
      .slice(0, 4);
    if (paragraphs.length === 0) continue;
    const charCount = paragraphs.reduce((sum, p) => sum + countCjkChars(p), 0);
    articles.push({
      id: `wiki-${page.pageid || page.title}`,
      source: 'wikipedia',
      sourceName: 'Wikipedia (中文)',
      sourceUrl: `https://zh.wikipedia.org/wiki/${encodeURIComponent(page.title)}`,
      levelLabel: 'Wikipedia 中文',
      chineseTitle: page.title,
      englishTitle: `Wikipedia: ${page.title}`,
      intro: 'Authentic Simplified Chinese encyclopedia introduction from Chinese Wikipedia.',
      paragraphs,
      translations: [],
      charCount,
    });
  }
  return articles;
}
