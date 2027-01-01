// Pure helpers for account-private decks stored in Firestore (never committed to public data.js).
// Supports JSON and CSV/TSV imports with optional chapter numbers, automatic canonical VOCAB
// linking (so overlapping words share 100% of SRS/stats/Thai translations with HSK/ES decks),
// and tombstone-aware multi-device Smart Merge.

const RESERVED_DECK_TAGS = new Set(['HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6', 'ES1', 'ES2', 'ALL', 'CUSTOM', 'UNTAGGED']);

export function sanitizeDeckTag(raw){
  const clean = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '')
    .slice(0, 16);
  if (!clean || RESERVED_DECK_TAGS.has(clean)) return '';
  return clean;
}

export function buildVocabLookup(vocab){
  const byCP = new Map();
  const byChar = new Map();
  if (!vocab || typeof vocab !== 'object') return { byCP, byChar };
  for (const [id, row] of Object.entries(vocab)) {
    if (!Array.isArray(row) || row.length < 3) continue;
    const [c, p] = row;
    const cpKey = `${c}|${String(p || '').toLowerCase()}`;
    if (!byCP.has(cpKey)) byCP.set(cpKey, id);
    if (!byChar.has(c)) byChar.set(c, []);
    byChar.get(c).push(id);
  }
  return { byCP, byChar };
}

function parseChapter(val){
  if (val === undefined || val === null || val === '') return undefined;
  const n = Number(String(val).replace(/^ch\.?\s*/i, '').replace(/^lesson\s*/i, '').replace(/^unit\s*/i, '').trim());
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.floor(n);
}

export function resolvePrivateDeckItem(rawItem, vocab, lookup){
  if (!rawItem) return null;

  // Compact tuple form: ["爸爸|bàba", 2] or "爸爸|bàba"
  if (typeof rawItem === 'string') {
    if (vocab && vocab[rawItem]) return { id: rawItem };
    const found = lookup.byChar.get(rawItem.trim());
    if (found && found.length >= 1) return { id: found[0] };
    return null;
  }
  if (Array.isArray(rawItem)) {
    const first = String(rawItem[0] || '').trim();
    const ch = parseChapter(rawItem[1]);
    if (vocab && vocab[first]) return ch !== undefined ? { id: first, chapter: ch } : { id: first };
    const found = lookup.byChar.get(first);
    if (found && found.length >= 1) return ch !== undefined ? { id: found[0], chapter: ch } : { id: found[0] };
    return null;
  }

  if (typeof rawItem !== 'object') return null;
  const chapter = parseChapter(rawItem.chapter ?? rawItem.ch ?? rawItem.lesson ?? rawItem.unit);

  // Explicit VOCAB id link
  if (typeof rawItem.id === 'string' && vocab && vocab[rawItem.id]) {
    return chapter !== undefined ? { id: rawItem.id, chapter } : { id: rawItem.id };
  }

  const c = String(rawItem.c ?? rawItem.hanzi ?? rawItem.char ?? rawItem.word ?? '').trim();
  const p = String(rawItem.p ?? rawItem.pinyin ?? '').trim();
  const m = String(rawItem.m ?? rawItem.meaning ?? rawItem.en ?? '').trim();
  if (!c) return null;

  // Auto-link to canonical VOCAB by exact (hanzi + pinyin) first
  if (p) {
    const cpId = lookup.byCP.get(`${c}|${p.toLowerCase()}`);
    if (cpId) return chapter !== undefined ? { id: cpId, chapter } : { id: cpId };
  }
  // Auto-link by hanzi when pinyin wasn't provided (or when single canonical entry exists and meaning wasn't specified)
  const charIds = lookup.byChar.get(c);
  if (charIds && charIds.length >= 1 && (!p || !m)) {
    return chapter !== undefined ? { id: charIds[0], chapter } : { id: charIds[0] };
  }

  // Otherwise keep as a custom inline entry inside this private deck
  if (!p || !m) return null;
  const out = { c, p, m };
  if (rawItem.pos) out.pos = String(rawItem.pos).trim();
  if (rawItem.topic) out.topic = String(rawItem.topic).trim();
  if (chapter !== undefined) out.chapter = chapter;
  return out;
}

export function normalizePrivateDeck(rawDeck, vocab, nowMs = Date.now()){
  if (!rawDeck || typeof rawDeck !== 'object') return null;
  const id = sanitizeDeckTag(rawDeck.id ?? rawDeck.tag ?? rawDeck.code);
  if (!id) return null;
  const lookup = buildVocabLookup(vocab);
  const rawItems = Array.isArray(rawDeck.items)
    ? rawDeck.items
    : (Array.isArray(rawDeck.words) ? rawDeck.words : []);
  const seenKeys = new Set();
  const items = [];
  for (const rawItem of rawItems) {
    const item = resolvePrivateDeckItem(rawItem, vocab, lookup);
    if (!item) continue;
    const dedupeKey = item.id ? `id:${item.id}` : `cm:${item.c}::${item.m}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    items.push(item);
  }
  if (items.length === 0) return null;
  const updatedAt = Number.isFinite(Number(rawDeck.updatedAt)) && Number(rawDeck.updatedAt) > 0
    ? Number(rawDeck.updatedAt)
    : nowMs;
  return {
    id,
    name: String(rawDeck.name || id).trim().slice(0, 48) || id,
    updatedAt,
    items,
  };
}

function splitDelimitedLine(line, delimiter){
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parsePrivateDeckFile(text, filename = '', vocab = {}, fallbackTag = '', nowMs = Date.now()){
  const raw = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!raw) throw new Error('File is empty.');

  const baseNameTag = sanitizeDeckTag(String(filename || '').replace(/\.[^.]+$/, ''));
  const defaultTag = sanitizeDeckTag(fallbackTag) || baseNameTag || 'PRIVATE1';

  // JSON format
  if (raw.startsWith('{') || raw.startsWith('[')) {
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) { throw new Error('Invalid JSON syntax.'); }

    const candidates = [];
    if (Array.isArray(parsed)) {
      if (parsed.length && typeof parsed[0] === 'object' && !Array.isArray(parsed[0]) && ('items' in parsed[0] || 'words' in parsed[0])) {
        candidates.push(...parsed);
      } else {
        candidates.push({ id: defaultTag, name: defaultTag, items: parsed });
      }
    } else if (parsed && typeof parsed === 'object') {
      if (parsed.privateDecks && typeof parsed.privateDecks === 'object') {
        Object.entries(parsed.privateDecks).forEach(([k, d]) => {
          if (d && typeof d === 'object') candidates.push({ ...d, id: d.id || k });
        });
      } else if (Array.isArray(parsed.decks)) {
        candidates.push(...parsed.decks);
      } else {
        candidates.push({ ...parsed, id: parsed.id || parsed.tag || defaultTag });
      }
    }

    const decks = candidates
      .map((c) => normalizePrivateDeck(c, vocab, nowMs))
      .filter(Boolean);
    if (decks.length === 0) throw new Error('No valid deck entries found in JSON.');
    return decks;
  }

  // CSV / TSV format
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (lines.length === 0) throw new Error('No rows found in CSV/TSV.');
  const delimiter = lines[0].includes('\t') ? '\t' : ',';
  const rows = lines.map((l) => splitDelimitedLine(l, delimiter));

  let startIdx = 0;
  let colMap = null;
  const firstLower = rows[0].map((c) => c.toLowerCase());
  const looksLikeHeader = firstLower.some((h) => ['hanzi', 'char', 'word', 'chinese', 'c', 'pinyin', 'meaning', 'chapter', 'lesson', 'deck'].includes(h));
  if (looksLikeHeader) {
    startIdx = 1;
    colMap = {
      deck: firstLower.findIndex((h) => ['deck', 'tag', 'level'].includes(h)),
      c: firstLower.findIndex((h) => ['hanzi', 'char', 'word', 'chinese', 'c'].includes(h)),
      p: firstLower.findIndex((h) => ['pinyin', 'p'].includes(h)),
      m: firstLower.findIndex((h) => ['meaning', 'en', 'english', 'definition', 'm'].includes(h)),
      chapter: firstLower.findIndex((h) => ['chapter', 'ch', 'lesson', 'unit'].includes(h)),
      pos: firstLower.findIndex((h) => ['pos', 'part_of_speech'].includes(h)),
      topic: firstLower.findIndex((h) => ['topic', 'category'].includes(h)),
    };
  }

  const byDeck = new Map();
  for (let i = startIdx; i < rows.length; i++) {
    const cols = rows[i];
    let deckId = defaultTag;
    let item;
    if (colMap) {
      if (colMap.deck >= 0 && cols[colMap.deck]) {
        const t = sanitizeDeckTag(cols[colMap.deck]);
        if (t) deckId = t;
      }
      item = {
        c: colMap.c >= 0 ? cols[colMap.c] : cols[0],
        p: colMap.p >= 0 ? cols[colMap.p] : '',
        m: colMap.m >= 0 ? cols[colMap.m] : '',
        chapter: colMap.chapter >= 0 ? cols[colMap.chapter] : undefined,
        pos: colMap.pos >= 0 ? cols[colMap.pos] : undefined,
        topic: colMap.topic >= 0 ? cols[colMap.topic] : undefined,
      };
    } else if (cols.length >= 4) {
      item = { c: cols[0], p: cols[1], m: cols[2], chapter: cols[3] };
    } else if (cols.length === 3) {
      item = { c: cols[0], p: cols[1], m: cols[2] };
    } else if (cols.length === 2) {
      // hanzi, chapter (auto-linked to VOCAB)
      item = { c: cols[0], chapter: cols[1] };
    } else {
      item = { c: cols[0] };
    }
    if (!byDeck.has(deckId)) byDeck.set(deckId, []);
    byDeck.get(deckId).push(item);
  }

  const decks = [];
  for (const [id, items] of byDeck.entries()) {
    const deck = normalizePrivateDeck({ id, name: id, items }, vocab, nowMs);
    if (deck) decks.push(deck);
  }
  if (decks.length === 0) throw new Error('No valid words found. Check columns: hanzi,pinyin,meaning,chapter');
  return decks;
}

export function buildPrivateDeckRows(privateDecks, vocab){
  const out = {};
  if (!privateDecks || typeof privateDecks !== 'object') return out;
  for (const [tag, deck] of Object.entries(privateDecks)) {
    if (!deck || !Array.isArray(deck.items)) continue;
    const rows = [];
    for (const item of deck.items) {
      if (item && item.id && vocab && vocab[item.id]) {
        const base = vocab[item.id];
        rows.push(item.chapter !== undefined ? [...base, item.chapter] : [...base]);
      } else if (item && item.c && item.p && item.m) {
        const base = [item.c, item.p, item.m, item.pos || null, item.topic || null];
        rows.push(item.chapter !== undefined ? [...base, item.chapter] : base);
      }
    }
    if (rows.length > 0) out[tag] = rows;
  }
  return out;
}

export function mergePrivateDecks(localDecks, remoteDecks, localDeleted, remoteDeleted){
  const a = localDecks && typeof localDecks === 'object' ? localDecks : {};
  const b = remoteDecks && typeof remoteDecks === 'object' ? remoteDecks : {};
  const delA = localDeleted && typeof localDeleted === 'object' ? localDeleted : {};
  const delB = remoteDeleted && typeof remoteDeleted === 'object' ? remoteDeleted : {};

  const mergedDeleted = {};
  for (const k of new Set([...Object.keys(delA), ...Object.keys(delB)])) {
    const t = Math.max(Number(delA[k]) || 0, Number(delB[k]) || 0);
    if (t > 0) mergedDeleted[k] = t;
  }

  const mergedDecks = {};
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const da = a[id];
    const db = b[id];
    const winner = (da && db)
      ? ((Number(da.updatedAt) || 0) >= (Number(db.updatedAt) || 0) ? da : db)
      : (da || db);
    if (!winner || !Array.isArray(winner.items) || winner.items.length === 0) continue;
    const delAt = mergedDeleted[id] || 0;
    if (delAt > (Number(winner.updatedAt) || 0)) continue;
    mergedDecks[id] = winner;
  }

  return { privateDecks: mergedDecks, deletedPrivateDecks: mergedDeleted };
}
