// Pure offline-first multi-device Smart Merge helpers for Cloud Sync.
// Combines local and remote progress payloads without losing study history from either device.

import { isPlainObject, normalizeImportedWords } from './backup.js';
import { statKey } from './quiz-logic.js';
import { mergePrivateDecks } from './private-decks.js';

const STAT_FIELDS = ['correct', 'wrong', 'dontknow', 'writeCorrect', 'writeWrong'];

function safeNum(v){
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function payloadTime(p){
  if (!isPlainObject(p)) return 0;
  if (typeof p.updatedAt === 'number' && Number.isFinite(p.updatedAt)) return p.updatedAt;
  if (typeof p.exportedAt === 'string') {
    const t = Date.parse(p.exportedAt);
    if (Number.isFinite(t)) return t;
  }
  return 0;
}

export function stripUndefined(obj){
  return JSON.parse(JSON.stringify(obj));
}

export function mergeStatsMaps(local, remote){
  const a = isPlainObject(local) ? local : {};
  const b = isPlainObject(remote) ? remote : {};
  const out = {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const la = isPlainObject(a[k]) ? a[k] : {};
    const rb = isPlainObject(b[k]) ? b[k] : {};
    const merged = {};
    for (const f of STAT_FIELDS) {
      merged[f] = Math.max(safeNum(la[f]), safeNum(rb[f]));
    }
    out[k] = merged;
  }
  return out;
}

export function mergeNumericMaxMaps(local, remote){
  const a = isPlainObject(local) ? local : {};
  const b = isPlainObject(remote) ? remote : {};
  const out = {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const v = Math.max(safeNum(a[k]), safeNum(b[k]));
    if (v > 0) out[k] = v;
  }
  return out;
}

export function mergeSrsMaps(local, remote){
  const a = isPlainObject(local) ? local : {};
  const b = isPlainObject(remote) ? remote : {};
  const out = {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const la = isPlainObject(a[k]) ? a[k] : null;
    const rb = isPlainObject(b[k]) ? b[k] : null;
    if (la && !rb) { out[k] = { ...la }; continue; }
    if (rb && !la) { out[k] = { ...rb }; continue; }
    if (!la && !rb) continue;
    const tA = safeNum(la.lastReviewedAt) || safeNum(la.nextReviewAt);
    const tB = safeNum(rb.lastReviewedAt) || safeNum(rb.nextReviewAt);
    if (tA !== tB) out[k] = tA > tB ? { ...la } : { ...rb };
    else out[k] = safeNum(la.intervalIndex) >= safeNum(rb.intervalIndex) ? { ...la } : { ...rb };
  }
  return out;
}

export function mergeCustomWords(localWords, remoteWords){
  const listA = normalizeImportedWords(localWords);
  const listB = normalizeImportedWords(remoteWords);
  const byKey = new Map();
  for (const w of [...listB, ...listA]) {
    const k = statKey(w.c, w.m);
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, { ...w, tags: [...w.tags] });
    } else {
      const mergedTags = [...new Set([...prev.tags, ...w.tags])];
      byKey.set(k, {
        ...prev,
        ...w,
        tags: mergedTags.length > 1 ? mergedTags.filter((t) => t !== 'untagged') : mergedTags,
        topic: w.topic || prev.topic,
        pos: w.pos || prev.pos,
      });
    }
  }
  return [...byKey.values()];
}

export function mergeSavedArticles(localList, remoteList){
  const a = Array.isArray(localList) ? localList : [];
  const b = Array.isArray(remoteList) ? remoteList : [];
  const byId = new Map();
  for (const art of [...b, ...a]) {
    if (!isPlainObject(art) || !art.id) continue;
    const prev = byId.get(art.id);
    if (!prev || safeNum(art.savedAt) >= safeNum(prev.savedAt)) {
      byId.set(art.id, art);
    }
  }
  return [...byId.values()];
}

export function mergeKeyedRecords(local, remote, localIsNewer){
  const a = isPlainObject(local) ? local : {};
  const b = isPlainObject(remote) ? remote : {};
  return localIsNewer ? { ...b, ...a } : { ...a, ...b };
}

export function mergeSyncPayloads(local, remote, nowMs = Date.now()){
  if (!isPlainObject(remote)) return stripUndefined({ ...local, updatedAt: nowMs });
  if (!isPlainObject(local)) return stripUndefined({ ...remote, updatedAt: nowMs });

  const localIsNewer = payloadTime(local) >= payloadTime(remote);
  const mergedComponents = [...new Set([
    ...(Array.isArray(remote.knownComponents) ? remote.knownComponents : []),
    ...(Array.isArray(local.knownComponents) ? local.knownComponents : []),
  ].filter((x) => typeof x === 'string' && x.length > 0))];

  const { privateDecks, deletedPrivateDecks } = mergePrivateDecks(
    local.privateDecks,
    remote.privateDecks,
    local.deletedPrivateDecks,
    remote.deletedPrivateDecks,
  );

  return stripUndefined({
    app: 'HanZiFox',
    schemaVersion: 1,
    exportedAt: new Date(nowMs).toISOString(),
    updatedAt: nowMs,
    build: local.build || remote.build,
    words: mergeCustomWords(local.words, remote.words),
    statsMap: mergeStatsMaps(local.statsMap, remote.statsMap),
    srsMap: mergeSrsMaps(local.srsMap, remote.srsMap),
    chapterProgress: mergeNumericMaxMaps(local.chapterProgress, remote.chapterProgress),
    activityMap: mergeNumericMaxMaps(local.activityMap, remote.activityMap),
    statusMap: mergeKeyedRecords(local.statusMap, remote.statusMap, localIsNewer),
    notesMap: mergeKeyedRecords(local.notesMap, remote.notesMap, localIsNewer),
    knownComponents: mergedComponents,
    savedArticles: mergeSavedArticles(local.savedArticles, remote.savedArticles),
    privateDecks,
    deletedPrivateDecks,
    settings: mergeKeyedRecords(local.settings, remote.settings, localIsNewer),
  });
}
