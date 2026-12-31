// Character composition (decomposition, semantic/phonetic roles, component families).
// Pure data helpers accept optional charsMap/compMap (defaulting to global CHARS/COMPONENTS
// from chars.js) so they can be unit-tested cleanly without DOM or full dataset setup.

import { escapeHTML } from './quiz-logic.js';

export const IDS_OPERATORS = /[⿰-⿿]/;
export const COMPONENT_FAMILY_MIN = 2;
export const COMPONENT_ROLES = [
  { key: 'meaning', label: 'meaning', cls: 'semantic', lead: 'carries the meaning in' },
  { key: 'sound', label: 'sound', cls: 'phonetic', lead: 'supplies the sound in' },
  { key: 'contains', label: 'part of', cls: '', lead: 'is also a part of' },
];

function defaultChars(){ return (typeof CHARS !== 'undefined' && CHARS) || {}; }
function defaultComponents(){ return (typeof COMPONENTS !== 'undefined' && COMPONENTS) || {}; }

export function charPieces(ch, charsMap = defaultChars()){
  const entry = charsMap[ch];
  if (!entry || !entry.d) return [];
  return Array.from(entry.d).filter((p) => !IDS_OPERATORS.test(p) && p !== '？' && p !== ch);
}

export function componentGloss(piece, compMap = defaultComponents()){
  return (compMap[piece] || [])[0] || '';
}

export function componentPinyin(piece, compMap = defaultComponents()){
  return (compMap[piece] || [])[1] || '';
}

// Memoized per charsMap object so runtime calls against global CHARS stay O(1) while unit
// tests can pass isolated fixture maps without cross-test cache pollution.
const indexCache = new WeakMap();
export function componentIndex(charsMap = defaultChars()){
  let idx = indexCache.get(charsMap);
  if (idx) return idx;
  idx = new Map();
  Object.keys(charsMap).forEach((ch) => {
    charPieces(ch, charsMap).forEach((piece) => {
      if (!idx.has(piece)) idx.set(piece, new Set());
      idx.get(piece).add(ch);
    });
  });
  indexCache.set(charsMap, idx);
  return idx;
}

export function charsWithComponent(piece, charsMap = defaultChars()){
  return componentIndex(charsMap).get(piece) || new Set();
}

export function hasComponentFamily(piece, charsMap = defaultChars()){
  return charsWithComponent(piece, charsMap).size >= COMPONENT_FAMILY_MIN;
}

export function componentRoleIn(piece, ch, charsMap = defaultChars()){
  const e = charsMap[ch] || {};
  if (e.t === 'p' && e.s === piece) return 'meaning';
  if (e.t === 'p' && e.f === piece) return 'sound';
  return 'contains';
}

export function componentRoleMap(piece, charsMap = defaultChars()){
  const out = { meaning: [], sound: [], contains: [] };
  [...charsWithComponent(piece, charsMap)]
    .filter((ch) => ch !== piece)
    .sort((a, b) => a.codePointAt(0) - b.codePointAt(0))
    .forEach((ch) => out[componentRoleIn(piece, ch, charsMap)].push(ch));
  return out;
}

export function wordsWithComponent(piece, pool, charsMap = defaultChars()){
  const built = charsWithComponent(piece, charsMap);
  return pool.filter((w) => Array.from(w.c).some((ch) => ch === piece || built.has(ch)));
}

export function buildCharBreakdownElement(ch, onOpenPiece, charsMap = defaultChars(), compMap = defaultComponents(), knownSet = null){
  const entry = charsMap[ch];
  if (!entry) return null;
  const pieces = charPieces(ch, charsMap);
  const hasRoles = entry.t === 'p' && !!entry.s && !!entry.f;
  const showPieces = entry.t !== 'g' && pieces.length >= 2;
  const hint = !hasRoles && entry.h ? entry.h : '';
  if (!showPieces && !hint) return null;

  const roleOf = (p) => (hasRoles && p === entry.s) ? 'semantic' : (hasRoles && p === entry.f) ? 'phonetic' : '';
  const chip = (p) => {
    const tappable = hasComponentFamily(p, charsMap);
    const known = !!(knownSet && knownSet.has(p));
    return `<span class="cb-piece ${roleOf(p)}${tappable ? ' tappable' : ''}${known ? ' is-known' : ''}"`
      + `${tappable ? ` data-piece="${escapeHTML(p)}" role="button" tabindex="0"` : ''}>${escapeHTML(p)}${known ? '<span class="cb-known-tick" aria-label="Known">✓</span>' : ''}</span>`;
  };
  const box = document.createElement('div');
  box.className = 'char-breakdown-item';

  let html = `<div class="cb-head"><span class="cb-char">${escapeHTML(ch)}</span>`;
  if (showPieces) {
    html += `<span class="cb-op">=</span>${pieces.map(chip).join('<span class="cb-op">+</span>')}`;
  }
  html += '</div>';

  if (showPieces) {
    html += '<div class="cb-parts">' + pieces.map((p) => {
      const role = roleOf(p);
      const label = role === 'semantic' ? 'meaning' : role === 'phonetic' ? 'sound' : '';
      const detail = [componentPinyin(p, compMap), componentGloss(p, compMap)].filter(Boolean).join(' · ');
      return `<div class="cb-part">${chip(p)}`
        + (label ? `<span class="cb-role ${role}">${label}</span>` : '')
        + `<span class="cb-gloss">${escapeHTML(detail) || '—'}</span></div>`;
    }).join('') + '</div>';
  }
  if (hint) html += `<p class="cb-hint"><span class="cb-hint-label">memory aid</span>${escapeHTML(hint)}</p>`;
  box.innerHTML = html;
  box.querySelectorAll('.cb-piece.tappable').forEach((el) => {
    const open = () => onOpenPiece(el.dataset.piece);
    el.onclick = open;
    el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
  });
  return box;
}

export function buildComponentUsageElement(piece, onOpenChar, onOpenFamily, charsMap = defaultChars()){
  const map = componentRoleMap(piece, charsMap);
  const total = COMPONENT_ROLES.reduce((n, r) => n + map[r.key].length, 0);
  if (!total) return null;
  const card = document.createElement('div');
  card.className = 'usage-card' + (onOpenFamily ? ' tappable' : '');
  let html = '<div class="usage-head">'
    + `<span class="cb-char">${escapeHTML(piece)}</span>`
    + `<span class="usage-count">in ${total} character${total === 1 ? '' : 's'}</span>`
    + (onOpenFamily ? '<span class="usage-go">›</span>' : '')
    + '</div>';
  html += '<div class="usage-roles">' + COMPONENT_ROLES.filter((r) => map[r.key].length).map((r) =>
    `<div class="usage-role-row"><span class="cb-role ${r.cls}">${r.label}</span>`
    + `<span class="usage-chars">${map[r.key].map((ch) =>
        `<span class="usage-char" data-char="${escapeHTML(ch)}" role="button" tabindex="0">${escapeHTML(ch)}</span>`).join('')}</span></div>`
  ).join('') + '</div>';
  card.innerHTML = html;
  card.querySelectorAll('.usage-char').forEach((el) => {
    const open = (e) => { e.stopPropagation(); onOpenChar(el.dataset.char); };
    el.onclick = open;
    el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e); } };
  });
  if (onOpenFamily) {
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    card.onclick = onOpenFamily;
    card.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenFamily(); } };
  }
  return card;
}
