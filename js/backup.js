// Pure JSON backup serialization and validation helpers.
// No DOM or localStorage access — shared by script.js and unit tests.

export function isPlainObject(v){
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function buildBackupPayload({
  build, words, statsMap, srsMap, chapterProgress, activityMap,
  statusMap, notesMap, knownComponents, savedArticles, privateDecks, deletedPrivateDecks, settings,
}, now = new Date()){
  return {
    app: 'HanZiFox',
    schemaVersion: 1,
    exportedAt: now.toISOString(),
    build,
    words,
    statsMap,
    srsMap,
    chapterProgress,
    activityMap: isPlainObject(activityMap) ? activityMap : {},
    statusMap: isPlainObject(statusMap) ? statusMap : {},
    notesMap: isPlainObject(notesMap) ? notesMap : {},
    knownComponents: Array.isArray(knownComponents) ? knownComponents : [],
    savedArticles: Array.isArray(savedArticles) ? savedArticles : [],
    privateDecks: isPlainObject(privateDecks) ? privateDecks : {},
    deletedPrivateDecks: isPlainObject(deletedPrivateDecks) ? deletedPrivateDecks : {},
    settings,
  };
}

export function validateBackupPayload(data){
  if (!isPlainObject(data)) return { ok: false, error: 'Backup file must contain a JSON object.' };
  const hasKnownKey = ['words', 'statsMap', 'srsMap', 'chapterProgress', 'activityMap', 'statusMap', 'notesMap'].some(k => k in data);
  if (!hasKnownKey) return { ok: false, error: 'This file does not look like a HanZiFox backup.' };
  if ('words' in data) {
    if (!Array.isArray(data.words)) return { ok: false, error: 'Invalid "words" field in backup.' };
    for (const w of data.words) {
      if (!isPlainObject(w) || typeof w.c !== 'string' || typeof w.p !== 'string' || typeof w.m !== 'string') {
        return { ok: false, error: 'One or more custom words in the backup have an invalid format.' };
      }
    }
  }
  if ('statsMap' in data && !isPlainObject(data.statsMap)) return { ok: false, error: 'Invalid "statsMap" field in backup.' };
  if ('srsMap' in data && !isPlainObject(data.srsMap)) return { ok: false, error: 'Invalid "srsMap" field in backup.' };
  if ('chapterProgress' in data && !isPlainObject(data.chapterProgress)) return { ok: false, error: 'Invalid "chapterProgress" field in backup.' };
  if ('activityMap' in data && !isPlainObject(data.activityMap)) return { ok: false, error: 'Invalid "activityMap" field in backup.' };
  if ('statusMap' in data && !isPlainObject(data.statusMap)) return { ok: false, error: 'Invalid "statusMap" field in backup.' };
  if ('notesMap' in data && !isPlainObject(data.notesMap)) return { ok: false, error: 'Invalid "notesMap" field in backup.' };
  if ('knownComponents' in data && !Array.isArray(data.knownComponents)) return { ok: false, error: 'Invalid "knownComponents" field in backup.' };
  if ('savedArticles' in data && !Array.isArray(data.savedArticles)) return { ok: false, error: 'Invalid "savedArticles" field in backup.' };
  if ('settings' in data && !isPlainObject(data.settings)) return { ok: false, error: 'Invalid "settings" field in backup.' };
  return { ok: true };
}

export function normalizeImportedWords(rawWords){
  if (!Array.isArray(rawWords)) return [];
  return rawWords.map(w => ({
    c: w.c,
    p: w.p,
    m: w.m,
    tags: Array.isArray(w.tags) && w.tags.length ? w.tags.map(String) : ['untagged'],
    topic: typeof w.topic === 'string' && w.topic ? w.topic : undefined,
    pos: typeof w.pos === 'string' && w.pos ? w.pos : undefined,
  }));
}
