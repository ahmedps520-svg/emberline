// Draws text overlays and captions. The live preview and the export both use this
// exact code, so titles and captions in the exported video match what you saw.
import { CAPTION_STYLES, CAPTION_POSITIONS } from '/shared/text.js';

const IN = 0.4;
const OUT = 0.35;
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const easeOutBack = (x) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2; };
const easeOutCubic = (x) => 1 - (1 - x) ** 3;
const typeDur = (x) => Math.min(1.6, x.duration * 0.5);
const inDur = (x) => (x.anim === 'typewriter' ? typeDur(x) : x.anim === 'slide' ? 0.5 : IN);

function animState(x, local, nChars) {
  const d = x.duration;
  const outK = x.anim === 'none' ? 1 : clamp01((d - local) / OUT);
  const s = { alpha: 1, scale: 1, dy: 0, chars: Infinity };
  switch (x.anim) {
    case 'fade': s.alpha = Math.min(clamp01(local / IN), outK); break;
    case 'pop': s.scale = 0.6 + 0.4 * easeOutBack(clamp01(local / IN)); s.alpha = Math.min(clamp01(local / 0.15), outK); break;
    case 'slide': { const k = clamp01(local / 0.5); s.dy = (1 - easeOutCubic(k)) * 0.05; s.alpha = Math.min(clamp01(k * 1.6), outK); break; }
    case 'typewriter': s.chars = Math.floor(nChars * clamp01(local / typeDur(x))); s.alpha = outK; break;
    default: break;
  }
  return s;
}

/** Time ranges where a text changes every frame (the export renders those per frame). */
export function animatedRanges(x) {
  if (!x.anim || x.anim === 'none') return [];
  const s = x.start, e = x.start + x.duration;
  return [[s, Math.min(e, s + inDur(x))], [Math.max(s, e - OUT), e]];
}

function wrapLines(ctx, text, maxW) {
  const out = [];
  for (const para of String(text).split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(''); continue; }
    let line = words[0];
    for (let i = 1; i < words.length; i++) {
      const test = `${line} ${words[i]}`;
      if (ctx.measureText(test).width > maxW) { out.push(line); line = words[i]; } else line = test;
    }
    out.push(line);
  }
  return out;
}

function roundRect(ctx, x, y, w, hgt, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, hgt, Math.min(r, hgt / 2, w / 2));
}

export function drawText(ctx, W, H, x, local) {
  const fs = Math.max(4, x.size * H);
  const text = x.uppercase ? String(x.text).toUpperCase() : String(x.text);
  const st = animState(x, local, text.replace(/\s+/g, ' ').length);
  if (st.alpha <= 0.002) return;
  ctx.save();
  ctx.font = `${x.italic ? 'italic ' : ''}${x.weight || 700} ${fs}px "${x.font}", "Segoe UI", sans-serif`;
  ctx.letterSpacing = `${(x.tracking || 0) * fs}px`;
  const maxW = x.align === 'left' ? W * (0.96 - x.x) : x.align === 'right' ? W * (x.x - 0.04) : W * 0.9;
  const lines = wrapLines(ctx, text, Math.max(fs * 2, maxW));
  const lineH = fs * 1.2;
  const blockH = lines.length * lineH;
  const widths = lines.map((l) => ctx.measureText(l).width);
  const maxLW = Math.max(1, ...widths);
  const left = (w) => (x.align === 'left' ? 0 : x.align === 'right' ? -w : -w / 2);

  ctx.translate(x.x * W, (x.y + st.dy) * H);
  ctx.scale(st.scale, st.scale);
  ctx.globalAlpha = st.alpha;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  if (x.bg) {
    const padX = fs * 0.45, padY = fs * 0.22;
    ctx.fillStyle = x.bg;
    roundRect(ctx, left(maxLW) - padX, -blockH / 2 - padY, maxLW + padX * 2, blockH + padY * 2, fs * 0.2);
    ctx.fill();
  }
  let remaining = st.chars;
  lines.forEach((line, i) => {
    let show = line;
    if (Number.isFinite(remaining)) { show = line.slice(0, Math.max(0, remaining)); remaining -= line.length + 1; }
    if (!show) return;
    const lx = left(widths[i]);
    const ly = -blockH / 2 + lineH * (i + 0.5);
    if (x.stroke > 0) {
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.lineWidth = x.stroke * fs;
      ctx.strokeStyle = '#000000';
      ctx.strokeText(show, lx, ly);
    }
    if (x.glow) {
      ctx.shadowColor = x.color;
      ctx.shadowBlur = fs * 0.6;
      ctx.fillStyle = x.color;
      ctx.fillText(show, lx, ly);
    } else if (x.shadow) {
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = fs * 0.18;
      ctx.shadowOffsetY = fs * 0.05;
    }
    ctx.fillStyle = x.color;
    ctx.fillText(show, lx, ly);
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  });
  ctx.restore();
}

export function drawCaption(ctx, W, H, line, t, cap) {
  const st = CAPTION_STYLES[cap.style] || CAPTION_STYLES.bold;
  const fs = st.size * H;
  const upper = st.uppercase || cap.uppercase;
  const words = line.words.map((w) => (upper ? w.w.toUpperCase() : w.w));
  let cur = -1;
  line.words.forEach((w, i) => { if (t >= w.s) cur = i; });
  ctx.save();
  ctx.font = `${st.weight} ${fs}px "${st.font}", "Segoe UI", sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const space = ctx.measureText(' ').width;
  const ww = words.map((w) => ctx.measureText(w).width);
  const maxW = W * 0.86;
  const rows = [];
  let row = [], rowW = 0;
  words.forEach((w, i) => {
    const add = (row.length ? space : 0) + ww[i];
    if (row.length && rowW + add > maxW) { rows.push({ idx: row, w: rowW }); row = []; rowW = 0; }
    rowW += (row.length ? space : 0) + ww[i];
    row.push(i);
  });
  if (row.length) rows.push({ idx: row, w: rowW });
  const lineH = fs * 1.28;
  const cy = (CAPTION_POSITIONS[cap.position] ?? 0.8) * H;
  rows.forEach((r, ri) => {
    const y = cy - (rows.length * lineH) / 2 + lineH * (ri + 0.5);
    let xx = W / 2 - r.w / 2;
    if (st.bg) {
      ctx.fillStyle = st.bg;
      roundRect(ctx, xx - fs * 0.4, y - lineH / 2, r.w + fs * 0.8, lineH, fs * 0.22);
      ctx.fill();
    }
    for (const i of r.idx) {
      const active = i === cur;
      const color = st.highlightWord && active ? cap.highlight || '#FFD23F' : st.color;
      ctx.globalAlpha = st.dimOthers && i > cur ? 0.5 : 1;
      const pop = st.highlightWord && active && cap.style === 'bold' ? 1.08 : 1;
      ctx.save();
      ctx.translate(xx + ww[i] / 2, y);
      ctx.scale(pop, pop);
      if (st.stroke > 0) {
        ctx.lineJoin = 'round';
        ctx.miterLimit = 2;
        ctx.lineWidth = st.stroke * fs;
        ctx.strokeStyle = '#000000';
        ctx.strokeText(words[i], -ww[i] / 2, 0);
      } else if (!st.bg) {
        ctx.shadowColor = 'rgba(0,0,0,0.7)';
        ctx.shadowBlur = fs * 0.2;
        ctx.shadowOffsetY = fs * 0.04;
      }
      ctx.fillStyle = color;
      ctx.fillText(words[i], -ww[i] / 2, 0);
      ctx.restore();
      xx += ww[i] + space;
    }
  });
  ctx.restore();
}

/** Draws everything that sits on top of the video at timeline time t. Returns true if anything was drawn. */
export function drawOverlay(ctx, W, H, t, project, captionLines) {
  ctx.clearRect(0, 0, W, H);
  let any = false;
  for (const x of project.texts) {
    if (t >= x.start && t < x.start + x.duration) { drawText(ctx, W, H, x, t - x.start); any = true; }
  }
  if (project.captions?.enabled) {
    const line = captionLines.find((l) => t >= l.start && t < l.end);
    if (line) { drawCaption(ctx, W, H, line, t, project.captions); any = true; }
  }
  return any;
}

/** True when something is visible on the overlay at time t. */
export function overlayVisible(project, captionLines, t) {
  if (project.texts.some((x) => t >= x.start && t < x.start + x.duration)) return true;
  return !!(project.captions?.enabled && captionLines.some((l) => t >= l.start && t < l.end));
}

/**
 * Splits the timeline into spans where the overlay image is constant, and per-frame
 * spans while something animates. Returns [{ start, end, at }] or null if no overlay.
 */
export function overlayPlan(project, captionLines, duration, fps) {
  const lines = project.captions?.enabled ? captionLines : [];
  if (!project.texts.length && !lines.length) return null;
  const inside = (v) => v > 0 && v < duration;
  const cuts = new Set([0, duration]);
  for (const x of project.texts) { if (inside(x.start)) cuts.add(x.start); if (inside(x.start + x.duration)) cuts.add(x.start + x.duration); }
  for (const l of lines) {
    if (inside(l.start)) cuts.add(l.start);
    if (inside(l.end)) cuts.add(l.end);
    for (const w of l.words) if (inside(w.s)) cuts.add(w.s);
  }
  const anim = project.texts.flatMap(animatedRanges).map(([a, b]) => [Math.max(0, a), Math.min(duration, b)]).filter(([a, b]) => b > a);
  for (const [a, b] of anim) { cuts.add(a); cuts.add(b); }
  const pts = [...cuts].sort((a, b) => a - b);
  const segs = [];
  const frame = 1 / fps;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (b - a < 1e-4) continue;
    const mid = (a + b) / 2;
    if (anim.some(([s, e]) => mid >= s && mid < e)) {
      const n = Math.max(1, Math.ceil((b - a) / frame - 1e-6));
      for (let k = 0; k < n; k++) {
        const s = a + k * frame;
        segs.push({ start: s, end: Math.min(b, s + frame), at: s });
      }
    } else segs.push({ start: a, end: b, at: mid });
  }
  return segs;
}
