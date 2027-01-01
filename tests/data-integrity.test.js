import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadDataLists(){
  const src = fs.readFileSync(path.join(REPO, 'data.js'), 'utf8').replace(/const /g, 'var ');
  return new Function(`${src}; return {VOCAB, DECK_LISTS, VOCAB_KEY_ALIASES, FULL_HSK1, FULL_HSK2, FULL_HSK3, FULL_HSK4, FULL_HSK5, FULL_HSK6, FULL_ES1, FULL_ES2};`)();
}

function loadChars(){
  const src = fs.readFileSync(path.join(REPO, 'chars.js'), 'utf8').replace(/const /g, 'var ');
  return new Function(`${src}; return {CHARS, COMPONENTS};`)();
}

describe('repository data and PWA contract integrity', () => {
  const dataExports = loadDataLists();
  const { VOCAB, DECK_LISTS, VOCAB_KEY_ALIASES, ...lists } = dataExports;
  const { CHARS } = loadChars();
  const scriptSrc = fs.readFileSync(path.join(REPO, 'script.js'), 'utf8');

  it('stores canonical words once in VOCAB and links decks cleanly via DECK_LISTS', () => {
    assert.ok(VOCAB && typeof VOCAB === 'object');
    assert.ok(DECK_LISTS && typeof DECK_LISTS === 'object');
    assert.ok(VOCAB_KEY_ALIASES && typeof VOCAB_KEY_ALIASES === 'object');

    const referencedIds = new Set();
    for (const [deck, entries] of Object.entries(DECK_LISTS)) {
      const seenInDeck = new Set();
      entries.forEach((entry, idx) => {
        const id = Array.isArray(entry) ? entry[0] : entry;
        assert.ok(VOCAB[id], `DECK_LISTS.${deck}[${idx}] references missing VOCAB id: ${id}`);
        assert.equal(seenInDeck.has(id), false, `DECK_LISTS.${deck}[${idx}] duplicate id: ${id}`);
        seenInDeck.add(id);
        referencedIds.add(id);
      });
    }

    // No orphaned entries in VOCAB
    const allVocabIds = Object.keys(VOCAB);
    assert.equal(referencedIds.size, allVocabIds.length, 'VOCAB should have no unreferenced orphan entries');

    // Cross-deck shared words link to the exact same canonical VOCAB entry
    const hsk1Ids = new Set(DECK_LISTS.HSK1.map((e) => (Array.isArray(e) ? e[0] : e)));
    const es1Ids = new Set(DECK_LISTS.ES1.map((e) => (Array.isArray(e) ? e[0] : e)));
    assert.ok(hsk1Ids.has('爸爸|bàba') && es1Ids.has('爸爸|bàba'), '爸爸|bàba should be shared between HSK1 and ES1');
    assert.ok(hsk1Ids.has('爱|ài') && es1Ids.has('爱|ài'), '爱|ài should be shared between HSK1 and ES1');
  });

  it('keeps TOPICS and POS_LIST parseable in script.js for tools/apply-topics.js', () => {
    const topicsLine = scriptSrc.split('\n').find(l => l.startsWith('const TOPICS = '));
    const posLine = scriptSrc.split('\n').find(l => l.startsWith('const POS_LIST = '));
    assert.ok(topicsLine, 'const TOPICS = must exist at top level of script.js');
    assert.ok(posLine, 'const POS_LIST = must exist at top level of script.js');
    const topics = new Set(JSON.parse(topicsLine.slice(topicsLine.indexOf('['), topicsLine.lastIndexOf(']') + 1).replace(/'/g, '"')));
    const posSet = new Set(JSON.parse(posLine.slice(posLine.indexOf('['), posLine.lastIndexOf(']') + 1).replace(/'/g, '"')));

    for (const [name, rows] of Object.entries(lists)) {
      const seenKeys = new Set();
      rows.forEach(([c, p, m, pos, topic], idx) => {
        assert.ok(c && p && m, `${name}[${idx}] missing required fields`);
        assert.equal(/&#\d+;/.test(c + p + m), false, `${name}[${idx}] contains raw HTML entity`);
        assert.equal(/[0-9]/.test(c), false, `${name}[${idx}] (${c}) contains digit suffix`);
        if (topic) assert.ok(topics.has(topic), `${name}[${idx}] unknown topic: ${topic}`);
        if (pos) assert.ok(posSet.has(pos), `${name}[${idx}] unknown pos: ${pos}`);
        const k = `${c}::${m}`;
        assert.equal(seenKeys.has(k), false, `${name}[${idx}] duplicate statKey: ${k}`);
        seenKeys.add(k);
        for (const ch of Array.from(c)) {
          if (/[\u4e00-\u9fff]/.test(ch)) {
            assert.ok(CHARS[ch], `${name}[${idx}] hanzi "${ch}" missing from chars.js`);
          }
        }
      });
    }
  });

  it('precaches only existing files in sw.js and keeps index.html ?v= versions in sync', () => {
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const versions = [...html.matchAll(/(?:href|src)="[^"]+\?v=(\d+)"/g)].map(m => m[1]);
    assert.ok(versions.length >= 4, 'expected at least 4 versioned asset tags in index.html');
    assert.equal(new Set(versions).size, 1, `mismatched ?v= params in index.html: ${versions.join(', ')}`);

    const sw = fs.readFileSync(path.join(REPO, 'sw.js'), 'utf8');
    const coreMatch = sw.match(/const CORE_ASSETS = \[([\s\S]*?)\];/);
    assert.ok(coreMatch, 'CORE_ASSETS array not found in sw.js');
    const assetPaths = [...coreMatch[1].matchAll(/['"`]\.\/([^'"`$?]+)/g)].map(m => m[1]);
    assert.ok(assetPaths.includes('js/pinyin.js'), 'sw.js should precache js/pinyin.js');
    for (const rel of assetPaths) {
      if (!rel) continue;
      assert.ok(fs.existsSync(path.join(REPO, rel)), `sw.js CORE_ASSETS references missing file: ${rel}`);
    }

    const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'manifest.json'), 'utf8'));
    for (const icon of manifest.icons || []) {
      assert.ok(fs.existsSync(path.join(REPO, icon.src)), `manifest icon missing: ${icon.src}`);
    }

    const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
    const allJsSrc = [
      scriptSrc,
      ...fs.readdirSync(path.join(REPO, 'js'))
        .filter(f => f.endsWith('.js'))
        .map(f => fs.readFileSync(path.join(REPO, 'js', f), 'utf8')),
    ].join('\n');
    const referencedIds = [...new Set([...allJsSrc.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map(m => m[1]))];
    const missingIds = referencedIds.filter(id => !htmlIds.has(id));
    assert.deepEqual(missingIds, [], `JS references IDs missing from index.html: ${missingIds.join(', ')}`);
  });
});
