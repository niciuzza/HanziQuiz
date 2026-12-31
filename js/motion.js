// Warm Paper & Chibi Fox Motion Helpers — compositor-only (transform, opacity)
// with automatic prefers-reduced-motion respect and zero external dependencies.

const CONFETTI_SPECS = [
  { cx: '-74px', cy: '-68px', cr: '-210deg', color: 'var(--accent-solid)', delay: '0ms', w: '8px', h: '8px', r: '50%' },
  { cx: '-46px', cy: '-92px', cr: '190deg', color: 'var(--mint-bg)', delay: '30ms', w: '10px', h: '6px', r: '2px' },
  { cx: '-18px', cy: '-98px', cr: '-140deg', color: 'var(--butter-bg)', delay: '15ms', w: '8px', h: '8px', r: '50%' },
  { cx: '18px', cy: '-102px', cr: '220deg', color: 'var(--accent-solid)', delay: '40ms', w: '10px', h: '6px', r: '2px' },
  { cx: '52px', cy: '-88px', cr: '-180deg', color: 'var(--mint-bg)', delay: '20ms', w: '8px', h: '8px', r: '50%' },
  { cx: '78px', cy: '-62px', cr: '260deg', color: 'var(--butter-bg)', delay: '45ms', w: '10px', h: '6px', r: '2px' },
  { cx: '-84px', cy: '-24px', cr: '-160deg', color: 'var(--mint-bg)', delay: '55ms', w: '6px', h: '6px', r: '50%' },
  { cx: '86px', cy: '-20px', cr: '175deg', color: 'var(--accent-solid)', delay: '35ms', w: '6px', h: '6px', r: '50%' },
  { cx: '-34px', cy: '-54px', cr: '140deg', color: 'var(--butter-bg)', delay: '60ms', w: '8px', h: '4px', r: '2px' },
  { cx: '38px', cy: '-52px', cr: '-200deg', color: 'var(--mint-bg)', delay: '25ms', w: '8px', h: '4px', r: '2px' },
];

export function prefersReducedMotion(){
  return !!(
    typeof window !== 'undefined'
    && window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

// Re-triggers a CSS keyframe animation class cleanly even when applied repeatedly
export function replayAnim(el, className, cleanupMs = 0){
  if (!el || !className || prefersReducedMotion()) return;
  el.classList.remove(className);
  // Force style flush so the browser restarts the keyframe from 0%
  void el.offsetWidth;
  el.classList.add(className);
  if (cleanupMs > 0) {
    if (!el._animTimers) el._animTimers = {};
    clearTimeout(el._animTimers[className]);
    el._animTimers[className] = setTimeout(() => {
      el.classList.remove(className);
      if (el._animTimers) delete el._animTimers[className];
    }, cleanupMs);
  }
}

// Spawns a 10-piece pastel confetti burst centered on anchorEl and cleans up automatically
export function spawnConfettiBurst(anchorEl){
  if (!anchorEl || typeof document === 'undefined' || prefersReducedMotion()) return;
  const host = document.createElement('div');
  host.className = 'hzq-confetti-host';
  host.setAttribute('aria-hidden', 'true');
  CONFETTI_SPECS.forEach((p) => {
    const piece = document.createElement('span');
    piece.className = 'confetti-piece';
    piece.style.width = p.w;
    piece.style.height = p.h;
    piece.style.borderRadius = p.r;
    piece.style.backgroundColor = p.color;
    piece.style.animationDelay = p.delay;
    piece.style.setProperty('--cx', p.cx);
    piece.style.setProperty('--cy', p.cy);
    piece.style.setProperty('--cr', p.cr);
    host.appendChild(piece);
  });
  anchorEl.appendChild(host);
  setTimeout(() => host.remove(), 980);
}

// Spawns a gentle floating "+1" / "+1 · 3x combo!" badge rising from anchorEl
export function spawnFloatingScore(anchorEl, text){
  if (!anchorEl || !text || typeof document === 'undefined' || prefersReducedMotion()) return;
  const badge = document.createElement('span');
  badge.className = 'hzq-score-float anim-score-rise';
  badge.setAttribute('aria-hidden', 'true');
  badge.textContent = text;
  anchorEl.appendChild(badge);
  setTimeout(() => badge.remove(), 840);
}

// Makes decorative hero/celebration foxes hop playfully when tapped
export function bindInteractiveFoxes(){
  if (typeof document === 'undefined') return;
  const selector = '.play-hero-fox, .done-fox, .hero-fox, .modal-fox, .fc-flip-fox';
  document.addEventListener('click', (e) => {
    const fox = e.target && e.target.closest ? e.target.closest(selector) : null;
    if (!fox) return;
    // Don't hijack card flip if fox is inside the flip pill, let flip happen AND hop!
    replayAnim(fox, 'anim-fox-hop', 560);
  });
}
