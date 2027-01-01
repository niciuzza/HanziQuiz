// Stroke-order animation & inline handwriting practice (HanziWriter loaded lazily from CDN).

import { spacedPinyin } from './pinyin.js';
import { statKey } from './quiz-logic.js';

export const IS_HANZI = /[\u4e00-\u9fff]/;
export const QUIZ_LENIENCY = 1.6;

export const MIZIGE_GRID_HTML = '<svg class="mizige-grid" aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">'
  + '<line x1="50" y1="0" x2="50" y2="100" />'
  + '<line x1="0" y1="50" x2="100" y2="50" />'
  + '<line x1="0" y1="0" x2="100" y2="100" class="mizige-diag" />'
  + '<line x1="100" y1="0" x2="0" y2="100" class="mizige-diag" />'
  + '</svg>';

export function appendMizigeGrid(box){
  box.insertAdjacentHTML('afterbegin', MIZIGE_GRID_HTML);
}

// Pure sizing helper for stroke-order boxes: large mode matches the inline writing canvas
// (210–300px for 1 char, 128–220px per char for 2+ chars); default stays compact at 90px.
export function calcStrokeCharSize(charCount, availWidth, large = false){
  if (!large) return 90;
  const avail = Math.max(220, (availWidth || 340) - 8);
  if (charCount <= 1) {
    return Math.max(210, Math.min(300, Math.round(avail)));
  }
  const cols = Math.min(charCount, avail >= 440 ? 3 : 2);
  const gap = 12;
  return Math.max(128, Math.min(220, Math.floor((avail - gap * (cols - 1)) / cols)));
}

export function calcDrawingWidth(size){
  return Math.max(16, Math.round((Number(size) || 240) / 14));
}

export function quizWriterOptions(size){
  return {
    width: size,
    height: size,
    padding: Math.round(size / 18),
    drawingWidth: calcDrawingWidth(size),
    showCharacter: false,
    showOutline: false,
    showHintAfterMisses: 3,
    leniency: QUIZ_LENIENCY,
  };
}

// Smooths a raw HanziWriter user-stroke polyline ("M x0 y0 L x1 y1 ...") into a
// rounded Quadratic Bézier SVG path with gentle straight-line stabilization for
// nearly-straight strokes (一, 丨, 丿, ㇏) while preserving hooks and curves.
export function smoothUserStrokePath(d){
  if (!d || typeof d !== 'string' || /[QCAZqcaz]/.test(d)) return null;
  const nums = d.match(/-?\d+(?:\.\d+)?/g);
  if (!nums || nums.length < 6 || nums.length % 2 !== 0) return null;

  const raw = [];
  for (let i = 0; i < nums.length; i += 2) {
    raw.push({ x: Number(nums[i]), y: Number(nums[i + 1]) });
  }
  if (raw.length < 3) return null;

  // 1. Filter out micro-jitter points closer than 4px
  const pts = [raw[0]];
  for (let i = 1; i < raw.length - 1; i++) {
    const prev = pts[pts.length - 1];
    if (Math.hypot(raw[i].x - prev.x, raw[i].y - prev.y) >= 4) {
      pts.push(raw[i]);
    }
  }
  pts.push(raw[raw.length - 1]);
  if (pts.length < 3) {
    return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L ${pts[pts.length - 1].x.toFixed(1)} ${pts[pts.length - 1].y.toFixed(1)}`;
  }

  // 2. Gentle straight-line stabilization when stroke is nearly straight
  const start = pts[0];
  const end = pts[pts.length - 1];
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const chordLen = Math.hypot(dx, dy);
  let working = pts.map((p) => ({ x: p.x, y: p.y }));

  if (chordLen > 12) {
    let maxDev = 0;
    for (let i = 1; i < working.length - 1; i++) {
      const dist = Math.abs((working[i].x - start.x) * dy - (working[i].y - start.y) * dx) / chordLen;
      if (dist > maxDev) maxDev = dist;
    }
    if (maxDev / chordLen < 0.16) {
      const blend = 0.42;
      for (let i = 1; i < working.length - 1; i++) {
        const t = ((working[i].x - start.x) * dx + (working[i].y - start.y) * dy) / (chordLen * chordLen);
        const projX = start.x + t * dx;
        const projY = start.y + t * dy;
        working[i] = {
          x: working[i].x + (projX - working[i].x) * blend,
          y: working[i].y + (projY - working[i].y) * blend,
        };
      }
    }
  }

  // 3. One pass of weighted neighbor smoothing (endpoints stay pinned)
  const smoothed = [working[0]];
  for (let i = 1; i < working.length - 1; i++) {
    const p0 = working[i - 1];
    const p1 = working[i];
    const p2 = working[i + 1];
    smoothed.push({
      x: p0.x * 0.2 + p1.x * 0.6 + p2.x * 0.2,
      y: p0.y * 0.2 + p1.y * 0.6 + p2.y * 0.2,
    });
  }
  smoothed.push(working[working.length - 1]);

  // 4. Emit Quadratic Bézier spline through midpoints
  const fmt = (n) => n.toFixed(1);
  let out = `M ${fmt(smoothed[0].x)} ${fmt(smoothed[0].y)}`;
  for (let i = 1; i < smoothed.length - 1; i++) {
    const midX = (smoothed[i].x + smoothed[i + 1].x) / 2;
    const midY = (smoothed[i].y + smoothed[i + 1].y) / 2;
    out += ` Q ${fmt(smoothed[i].x)} ${fmt(smoothed[i].y)} ${fmt(midX)} ${fmt(midY)}`;
  }
  const last = smoothed[smoothed.length - 1];
  out += ` L ${fmt(last.x)} ${fmt(last.y)}`;
  return out;
}

function attachStrokeSmoother(container){
  if (typeof MutationObserver === 'undefined' || !container) return () => {};
  let busy = false;
  const smoothPathEl = (el) => {
    if (busy || !el || el.tagName !== 'path') return;
    if (el.getAttribute('fill') !== 'none') return;
    const d = el.getAttribute('d');
    const next = smoothUserStrokePath(d);
    if (next && next !== d) {
      busy = true;
      try { el.setAttribute('d', next); }
      finally { busy = false; }
    }
  };
  const observer = new MutationObserver((mutations) => {
    if (busy) return;
    for (const m of mutations) {
      if (m.type === 'attributes' && m.attributeName === 'd') {
        smoothPathEl(m.target);
      } else if (m.type === 'childList') {
        m.addedNodes.forEach((node) => {
          if (node && node.tagName === 'path') smoothPathEl(node);
        });
      }
    }
  });
  observer.observe(container, { subtree: true, attributes: true, attributeFilter: ['d'], childList: true });
  return () => observer.disconnect();
}

let hanziWriterLoadPromise = null;
export function loadHanziWriter(){
  if (window.HanziWriter) return Promise.resolve(true);
  if (hanziWriterLoadPromise) return hanziWriterLoadPromise;
  hanziWriterLoadPromise = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/hanzi-writer@3/dist/hanzi-writer.min.js';
    script.onload = () => resolve(true);
    script.onerror = () => { hanziWriterLoadPromise = null; script.remove(); resolve(false); };
    document.head.appendChild(script);
  });
  return hanziWriterLoadPromise;
}

let strokeAnimSpeed = 1;
export function getStrokeAnimSpeed(){ return strokeAnimSpeed; }

export function syncStrokeSpeedButtons(){
  document.querySelectorAll('.stroke-speed-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.speed) === strokeAnimSpeed);
  });
}

export function setStrokeAnimSpeed(speed){
  strokeAnimSpeed = speed;
  syncStrokeSpeedButtons();
  [document.getElementById('detailStrokeAnim'), document.getElementById('flashcardStrokeAnim')].forEach((c) => {
    if (c && c._word && !c.classList.contains('hidden')) renderStrokeAnimation(c, c._word, undefined, c._animOpts);
  });
}

export function renderStrokeAnimation(container, w, onDone, opts = {}){
  container.innerHTML = '';
  container._word = w;
  container._animOpts = opts;
  container.classList.toggle('stroke-anim-large', !!opts.large);
  const myToken = (container._hwToken = (container._hwToken || 0) + 1);
  loadHanziWriter().then((ok) => {
    if (container._hwToken !== myToken) return;
    if (!ok || !window.HanziWriter) { container.classList.add('hidden'); if (onDone) onDone(false); return; }
    container.classList.remove('hidden');
    const style = getComputedStyle(document.documentElement);
    const strokeColor = style.getPropertyValue('--text-primary').trim() || '#3A2E28';
    const outlineColor = style.getPropertyValue('--border').trim() || '#E5D9CD';
    const highlightColor = style.getPropertyValue('--accent-solid').trim() || '#D96B43';
    const chars = Array.from(w.c);
    const parentWidth = container.parentElement ? container.parentElement.getBoundingClientRect().width : 0;
    const availWidth = container.getBoundingClientRect().width || parentWidth || 340;
    const charSize = calcStrokeCharSize(chars.length, availWidth, !!opts.large);
    const pad = Math.max(5, Math.round(charSize / 18));
    const syllables = spacedPinyin(w.p).split(' ');
    const rowEl = document.createElement('div');
    rowEl.className = 'stroke-anim-row';
    container.appendChild(rowEl);
    const entries = chars.map((ch, i) => {
      const pair = document.createElement('div');
      pair.className = 'stroke-anim-pair';
      const box = document.createElement('div');
      box.className = 'stroke-anim-char';
      box.style.width = box.style.height = `${charSize}px`;
      pair.appendChild(box);
      const pinyinEl = document.createElement('span');
      pinyinEl.className = 'stroke-anim-pinyin';
      pinyinEl.textContent = chars.length === syllables.length ? syllables[i] : '';
      pair.appendChild(pinyinEl);
      rowEl.appendChild(pair);
      const entry = { writer: null, failed: false };
      if (!IS_HANZI.test(ch)) {
        box.classList.add('stroke-anim-static');
        box.style.fontSize = `${Math.round(charSize * 0.44)}px`;
        box.textContent = ch;
        entry.failed = true;
      } else {
        appendMizigeGrid(box);
        try {
          entry.writer = window.HanziWriter.create(box, ch, {
            width: charSize, height: charSize, padding: pad,
            strokeColor, radicalColor: highlightColor, outlineColor,
            strokeAnimationSpeed: strokeAnimSpeed, delayBetweenStrokes: 300, strokeFadeDuration: 200,
            showOutline: true,
            onLoadCharDataError: () => { box.classList.add('stroke-anim-missing'); entry.failed = true; },
          });
        } catch (e) { box.classList.add('stroke-anim-missing'); entry.failed = true; }
      }
      return entry;
    });
    if (!opts.hideMeaning) {
      const meaningEl = document.createElement('p');
      meaningEl.className = 'stroke-anim-meaning';
      meaningEl.textContent = opts.meaningText || w.m;
      container.appendChild(meaningEl);
    }
    const hasAnimatable = entries.some((e) => e.writer && !e.failed);
    function playFrom(i){
      if (container._hwToken !== myToken) return;
      if (!entries.some((e) => e.writer && !e.failed)) return;
      if (i >= entries.length) { setTimeout(() => playFrom(0), 1500); return; }
      const entry = entries[i];
      if (!entry.writer || entry.failed) { playFrom(i + 1); return; }
      entry.writer.animateCharacter({ onComplete: () => playFrom(i + 1) });
    }
    if (hasAnimatable) playFrom(0);
    if (onDone) onDone(hasAnimatable);
  });
}

let inlineWriteToken = 0;
let inlineWriteCleanup = null;
let inlineWriteForKey = null;

export function getInlineWriteKey(){ return inlineWriteForKey; }

export function teardownInlineWrite(){
  inlineWriteToken++;
  inlineWriteForKey = null;
  if (inlineWriteCleanup) {
    inlineWriteCleanup();
    inlineWriteCleanup = null;
  }
  const box = document.getElementById('writeCanvasBox');
  if (box) box.innerHTML = '';
}

export function startInlineWriteQuiz(w, { isActive, onWordComplete }){
  teardownInlineWrite();
  const myToken = ++inlineWriteToken;
  inlineWriteForKey = statKey(w.c, w.m);

  const slotsEl = document.getElementById('writeCharSlots');
  const box = document.getElementById('writeCanvasBox');
  const statusEl = document.getElementById('writeCanvasStatus');
  const previewBtn = document.getElementById('writePreviewBtn');

  slotsEl.innerHTML = '';
  slotsEl.classList.add('hidden');
  box.innerHTML = '';
  const cardEl = document.getElementById('writeCanvasCard');
  const cardWidth = cardEl ? cardEl.getBoundingClientRect().width : 0;
  const size = Math.max(210, Math.min(300, Math.round((cardWidth || 336) - 36)));
  box.style.width = box.style.height = `${size}px`;
  appendMizigeGrid(box);
  statusEl.textContent = 'Loading stroke guide…';
  previewBtn.classList.remove('hidden');
  previewBtn.disabled = true;
  previewBtn.textContent = '👁 Preview';

  loadHanziWriter().then((ok) => {
    if (inlineWriteToken !== myToken) return;
    if (!ok || !window.HanziWriter) {
      statusEl.textContent = 'Offline — practice on paper, then tap Show the answer';
      previewBtn.classList.add('hidden');
      return;
    }

    const chars = Array.from(w.c);
    const syllables = spacedPinyin(w.p).split(' ');
    const hanziIndices = chars.map((ch, i) => (IS_HANZI.test(ch) ? i : -1)).filter((i) => i !== -1);
    if (hanziIndices.length === 0) {
      statusEl.textContent = 'Tap Show the answer to view this word';
      previewBtn.classList.add('hidden');
      return;
    }

    const slotEls = [];
    if (chars.length > 1) {
      slotsEl.classList.remove('hidden');
      chars.forEach((ch) => {
        const pill = document.createElement('span');
        pill.className = IS_HANZI.test(ch) ? 'write-slot-pill' : 'write-slot-pill static';
        pill.textContent = IS_HANZI.test(ch) ? '' : (ch === '〇' ? '' : ch);
        slotsEl.appendChild(pill);
        slotEls.push(pill);
      });
    }

    let totalMistakes = 0;
    let quizzedCount = 0;
    let activeWriter = null;
    let disconnectSmoother = null;
    let previewToken = 0;
    inlineWriteCleanup = () => {
      previewToken++;
      previewBtn.onclick = null;
      if (disconnectSmoother) {
        disconnectSmoother();
        disconnectSmoother = null;
      }
      if (activeWriter) {
        try { activeWriter.cancelQuiz(); } catch (e) {}
        activeWriter = null;
      }
    };

    const style = getComputedStyle(document.documentElement);
    const strokeColor = style.getPropertyValue('--text-primary').trim() || '#3A2E28';
    const outlineColor = style.getPropertyValue('--border-strong').trim() || '#D3C3B5';
    const highlightColor = style.getPropertyValue('--accent-solid').trim() || '#E89A78';

    function quizCharAt(step){
      if (inlineWriteToken !== myToken) return;
      if (step >= chars.length) {
        activeWriter = null;
        if (quizzedCount > 0 && isActive()) {
          statusEl.textContent = totalMistakes === 0 ? 'Great! Wrote it cleanly ✨' : 'Finished! Moving to next…';
          previewBtn.classList.add('hidden');
          setTimeout(() => {
            if (inlineWriteToken !== myToken || !isActive()) return;
            onWordComplete(totalMistakes === 0);
          }, 750);
        }
        return;
      }
      const ch = chars[step];
      if (!IS_HANZI.test(ch)) {
        quizCharAt(step + 1);
        return;
      }

      slotEls.forEach((el, i) => el.classList.toggle('active', i === step));
      if (disconnectSmoother) { disconnectSmoother(); disconnectSmoother = null; }
      box.innerHTML = '';
      appendMizigeGrid(box);

      let writer = null;
      try {
        writer = window.HanziWriter.create(box, ch, {
          ...quizWriterOptions(size),
          strokeColor,
          radicalColor: highlightColor,
          outlineColor,
          drawingColor: highlightColor,
          strokeAnimationSpeed: strokeAnimSpeed,
          delayBetweenStrokes: 260,
          onLoadCharDataError: () => {
            if (inlineWriteToken !== myToken) return;
            if (slotEls[step]) slotEls[step].classList.remove('active');
            quizCharAt(step + 1);
          },
        });
      } catch (e) {
        if (slotEls[step]) slotEls[step].classList.remove('active');
        quizCharAt(step + 1);
        return;
      }
      activeWriter = writer;
      disconnectSmoother = attachStrokeSmoother(box);

      let isPreviewing = false;
      let previewUsed = false;
      const syl = chars.length === syllables.length ? syllables[step] : '';
      const charPos = hanziIndices.indexOf(step) + 1;
      const baseStatus = hanziIndices.length > 1
        ? `Character ${charPos} of ${hanziIndices.length}${syl ? ` · ${syl}` : ''}`
        : 'Draw the character';

      function beginDraw(){
        if (inlineWriteToken !== myToken) return;
        isPreviewing = false;
        previewToken++;
        previewBtn.classList.remove('hidden');
        previewBtn.disabled = false;
        previewBtn.textContent = '👁 Preview';
        statusEl.textContent = baseStatus;
        try { writer.hideOutline({ duration: 0 }); } catch (e) {}
        try { writer.hideCharacter({ duration: 0 }); } catch (e) {}
        writer.quiz({
          onMistake: () => { totalMistakes++; },
          onComplete: () => {
            if (inlineWriteToken !== myToken) return;
            quizzedCount++;
            if (slotEls[step]) {
              slotEls[step].textContent = ch;
              slotEls[step].classList.remove('active');
              slotEls[step].classList.add('done');
            }
            setTimeout(() => {
              if (inlineWriteToken !== myToken) return;
              quizCharAt(step + 1);
            }, 420);
          },
        });
      }

      previewBtn.onclick = () => {
        if (inlineWriteToken !== myToken) return;
        if (isPreviewing) {
          beginDraw();
          return;
        }
        // Option A: previewing before drawing counts as needing a hint once per character
        // so writing-practice stats reflect unaided recall.
        if (!previewUsed) {
          previewUsed = true;
          totalMistakes++;
        }
        isPreviewing = true;
        try { writer.cancelQuiz(); } catch (e) {}
        try { writer.showOutline({ duration: 0 }); } catch (e) {}
        previewBtn.textContent = 'Start drawing';
        statusEl.textContent = 'Watch the stroke order — drawing starts next';
        const pTok = ++previewToken;
        writer.animateCharacter({
          onComplete: () => {
            if (inlineWriteToken !== myToken || !isPreviewing || previewToken !== pTok) return;
            setTimeout(() => {
              if (inlineWriteToken !== myToken || !isPreviewing || previewToken !== pTok) return;
              beginDraw();
            }, 450);
          },
        });
      };

      beginDraw();
    }

    quizCharAt(0);
  });
}
