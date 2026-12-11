// The timeline: text, main video, audio and caption tracks with drag, trim, zoom and drop.
import { store } from './store.js';
import * as ops from '/shared/ops.js';
import { MIN_CLIP, fmtTime, clamp, uid } from '/shared/model.js';
import { LOOK_PRESETS } from '/shared/looks.js';
import { h, icon, iconBtn, contextMenu, TOUCH } from './ui.js';
import { mediaUrl, pathForFile } from './api.js';
import { ctx } from './ctx.js';

const LANE = { text: 30, main: 80, audio: 48, caps: 24 };
const RULER_H = 26;
const peaksLoading = new Set();

export function initTimeline(root) {
  let pps = 40;
  let autoFit = true;
  let raf = 0;

  // ---------------------------------------------------------------- DOM
  const zoom = h('input.zoom', { type: 'range', min: 0, max: 1000, value: 500, title: 'Zoom (Ctrl + mouse wheel)' });
  const timeLabel = h('div.tl-time');
  const toolbar = h('div.tl-toolbar',
    iconBtn('undo', 'Undo (Ctrl+Z)', () => ctx.undo()),
    iconBtn('redo', 'Redo (Ctrl+Shift+Z)', () => ctx.redo()),
    h('div.sep'),
    iconBtn('scissors', 'Split at playhead (S)', () => ctx.split()),
    iconBtn('trash', 'Delete selected (Del)', () => ctx.deleteSelection()),
    h('div.sep'),
    h('button.chip-btn', { html: `${icon('type', 15)}<span>Add text</span>`, on: { click: () => ctx.addText() } }),
    h('button.chip-btn', { html: `${icon('music', 15)}<span>Add music</span>`, on: { click: () => ctx.importFiles(null, { asMusic: true }) } }),
    h('div.grow'),
    timeLabel,
    h('div.grow'),
    iconBtn('zoomOut', 'Zoom out', () => setZoom(pps / 1.4)),
    zoom,
    iconBtn('zoomIn', 'Zoom in', () => setZoom(pps * 1.4)),
    iconBtn('fit', 'Fit to window', () => { autoFit = true; render(); }),
  );

  const heads = h('div.tl-heads',
    h('div.tl-head.ruler-head', { style: { height: `${RULER_H}px` } }),
    h('div.tl-head.text', { html: `${icon('type', 14)}<span>Text</span>` }),
    h('div.tl-head.main', { html: `${icon('film', 14)}<span>Video</span>` }),
    h('div.tl-head.audio', { html: `${icon('music', 14)}<span>Audio</span>` }),
    h('div.tl-head.caps', { html: `${icon('cc', 14)}<span>Captions</span>` }),
  );
  const ruler = h('canvas.tl-ruler', { height: RULER_H });
  const rulerWrap = h('div.tl-ruler-wrap', ruler);
  const textTrack = h('div.tl-track.text', { 'data-track': 'text' });
  const mainTrack = h('div.tl-track.main', { 'data-track': 'main' });
  const audioTrack = h('div.tl-track.audio', { 'data-track': 'audio' });
  const capsTrack = h('div.tl-track.caps', { 'data-track': 'caps' });
  const playhead = h('div.tl-playhead', h('div.knob'));
  const marker = h('div.tl-marker');
  const empty = h('div.tl-empty', { html: `${icon('film', 18)}<span>${TOUCH ? 'Tap + on a clip in Media to add it here' : 'Drag clips here from the Media panel — or double-click them'}</span>` });
  const content = h('div.tl-content', rulerWrap, textTrack, mainTrack, audioTrack, capsTrack, playhead, marker, empty);
  const scroll = h('div.tl-scroll', content);
  const lockVeil = h('div.tl-lock', { html: `${icon('sparkles', 16)}<span>The assistant is editing…</span>` });
  root.append(toolbar, h('div.tl-body', heads, scroll, lockVeil));

  const headEls = { text: heads.querySelector('.text'), main: heads.querySelector('.main'), audio: heads.querySelector('.audio'), caps: heads.querySelector('.caps') };

  // ---------------------------------------------------------------- geometry
  const timeAt = (clientX) => Math.max(0, (clientX - content.getBoundingClientRect().left) / pps);
  const x = (t) => t * pps;

  function fit() {
    const d = Math.max(store.duration, 5);
    pps = clamp((scroll.clientWidth - 40) / d, 2, 400);
    zoom.value = String(Math.round((Math.log(pps / 2) / Math.log(200)) * 1000));
  }
  function setZoom(next, anchorClientX) {
    const old = pps;
    next = clamp(next, 2, 400);
    if (Math.abs(next - old) < 1e-6) return;
    const ax = anchorClientX ?? (scroll.getBoundingClientRect().left + scroll.clientWidth / 2);
    const tAnchor = timeAt(ax);
    autoFit = false;
    pps = next;
    zoom.value = String(Math.round((Math.log(pps / 2) / Math.log(200)) * 1000));
    render();
    scroll.scrollLeft = Math.max(0, tAnchor * pps - (ax - scroll.getBoundingClientRect().left));
  }
  zoom.addEventListener('input', () => setZoom(2 * 200 ** (Number(zoom.value) / 1000)));

  // ---------------------------------------------------------------- render
  function lanes(items, startOf, endOf) {
    const ends = [];
    const map = new Map();
    for (const it of [...items].sort((a, b) => startOf(a) - startOf(b))) {
      let lane = ends.findIndex((e) => e <= startOf(it) + 1e-6);
      if (lane < 0) { lane = ends.length; ends.push(0); }
      ends[lane] = endOf(it);
      map.set(it.id, lane);
    }
    return { map, count: Math.max(1, ends.length) };
  }

  function loadPeaks(mediaId) {
    const rt = store.rt(mediaId);
    if (!rt.peaks || rt.peaksData || peaksLoading.has(mediaId)) return;
    peaksLoading.add(mediaId);
    fetch(mediaUrl(rt.peaks)).then((r) => r.json()).then((d) => store.setRuntime(mediaId, { peaksData: d })).catch(() => {}).finally(() => peaksLoading.delete(mediaId));
  }

  function wave(mediaId, inPt, outPt, widthPx, height, color) {
    const d = store.rt(mediaId).peaksData;
    if (!d) { loadPeaks(mediaId); return null; }
    const cw = Math.max(1, Math.min(Math.round(widthPx), 6000));
    const c = h('canvas.wave', { width: cw, height });
    c.style.width = `${widthPx}px`;
    const g = c.getContext('2d');
    g.fillStyle = color;
    const per = d.perSec;
    const mid = height / 2;
    for (let px = 0; px < cw; px++) {
      const a = Math.floor((inPt + ((outPt - inPt) * px) / cw) * per);
      const b = Math.max(a + 1, Math.floor((inPt + ((outPt - inPt) * (px + 1)) / cw) * per));
      let m = 0;
      for (let i = a; i < b && i < d.peaks.length; i++) if (d.peaks[i] > m) m = d.peaks[i];
      const amp = Math.max(0.5, (m / 255) * (height / 2 - 1));
      g.fillRect(px, mid - amp, 1, amp * 2);
    }
    return c;
  }

  function clipEl(e, sel) {
    const p = store.project;
    const c = e.clip;
    const m = p.media[c.mediaId] || {};
    const rt = store.rt(c.mediaId);
    const w = Math.max(4, e.dur * pps);
    const el = h(`div.item.clip${sel ? '.sel' : ''}${m.missing ? '.missing' : ''}${m.kind === 'image' ? '.image' : ''}`, {
      'data-kind': 'clip', 'data-id': c.id, style: { left: `${x(e.start)}px`, width: `${w}px` },
    });
    const filmH = LANE.main - 4;
    const aspect = m.width && m.height ? m.width / m.height : 16 / 9;
    const tileW = Math.max(28, filmH * aspect);
    const film = h('div.film');
    const strip = rt.strip?.length ? rt.strip : rt.thumb ? [rt.thumb] : [];
    if (strip.length) {
      const n = Math.min(160, Math.ceil(w / tileW));
      for (let k = 0; k < n; k++) {
        let idx = 0;
        if (m.kind === 'video' && m.duration) {
          const srcT = c.in + ((k + 0.5) * tileW / pps) * (c.speed || 1);
          idx = clamp(Math.floor((srcT / m.duration) * strip.length), 0, strip.length - 1);
        }
        film.append(h('img', { src: mediaUrl(strip[idx]), draggable: false, style: { width: `${tileW}px`, height: `${filmH}px` } }));
      }
    }
    el.append(film);
    if (m.hasAudio && !c.muted) {
      const wv = wave(c.mediaId, c.in, c.out, w, 22, 'rgba(255,255,255,0.55)');
      if (wv) el.append(h('div.clip-wave', wv));
    }
    if (c.fadeIn > 0) el.append(h('div.fade.in', { style: { width: `${c.fadeIn * pps}px` } }));
    if (c.fadeOut > 0) el.append(h('div.fade.out', { style: { width: `${c.fadeOut * pps}px` } }));
    const badges = [];
    if (c.speed !== 1) badges.push(h('span.badge.speed', `${c.speed}×`));
    if (c.look) badges.push(h('span.badge.look', LOOK_PRESETS[c.look.preset]?.label || 'Graded'));
    if (c.muted) badges.push(h('span.badge', { html: icon('mute', 11) }));
    if (m.source === 'higgsfield') badges.push(h('span.badge.ai', 'AI'));
    if (m.missing) badges.push(h('span.badge.warn', 'Missing'));
    el.append(h('div.label', h('span.name', m.name || 'Clip'), ...badges));
    el.append(h('div.handle.l'), h('div.handle.r'));
    return el;
  }

  function render() {
    cancelAnimationFrame(raf);
    raf = 0;
    const p = store.project;
    const lay = store.layout;
    if (autoFit) fit();
    const width = Math.max(scroll.clientWidth, (Math.max(lay.duration, 1) + 6) * pps);
    content.style.width = `${width}px`;
    const sel = store.selection;

    // Text track
    const tl = lanes(p.texts, (t) => t.start, (t) => t.start + t.duration);
    const textH = tl.count * LANE.text;
    textTrack.style.height = `${textH}px`;
    headEls.text.style.height = `${textH}px`;
    textTrack.replaceChildren(...p.texts.map((t) => {
      const s = sel?.type === 'text' && sel.id === t.id;
      return h(`div.item.text${s ? '.sel' : ''}`, {
        'data-kind': 'text', 'data-id': t.id,
        style: { left: `${x(t.start)}px`, width: `${Math.max(6, t.duration * pps)}px`, top: `${tl.map.get(t.id) * LANE.text + 3}px`, height: `${LANE.text - 6}px` },
      }, h('div.label', { html: `${icon('type', 12)}<span class="name"></span>` }), h('div.handle.l'), h('div.handle.r'));
    }));
    textTrack.querySelectorAll('.item.text').forEach((el, i) => { el.querySelector('.name').textContent = p.texts[i].text.replace(/\s+/g, ' '); });

    // Main track
    const items = lay.entries.map((e) => clipEl(e, sel?.type === 'clip' && sel.id === e.clip.id));
    for (const e of lay.entries) {
      if (e.tIn <= 0) continue;
      const w = Math.max(16, e.tIn * pps);
      items.push(h('div.trans', {
        'data-trans': e.clip.id,
        title: `Transition: ${e.clip.transition.type} (${e.tIn}s) — click to change`,
        style: { left: `${x(e.start + e.tIn / 2) - w / 2}px`, width: `${w}px` },
        html: icon('blend', 13),
      }));
    }
    mainTrack.replaceChildren(...items);
    headEls.main.style.height = `${LANE.main}px`;

    // Audio track
    const al = lanes(p.audio, (a) => a.start, (a) => a.start + a.out - a.in);
    const audH = al.count * LANE.audio;
    audioTrack.style.height = `${audH}px`;
    headEls.audio.style.height = `${audH}px`;
    audioTrack.replaceChildren(...p.audio.map((a) => {
      const m = p.media[a.mediaId] || {};
      const s = sel?.type === 'audio' && sel.id === a.id;
      const w = Math.max(6, (a.out - a.in) * pps);
      const el = h(`div.item.audio${s ? '.sel' : ''}${a.muted ? '.muted' : ''}`, {
        'data-kind': 'audio', 'data-id': a.id,
        style: { left: `${x(a.start)}px`, width: `${w}px`, top: `${al.map.get(a.id) * LANE.audio + 3}px`, height: `${LANE.audio - 6}px` },
      });
      const wv = wave(a.mediaId, a.in, a.out, w, LANE.audio - 20, 'rgba(160,255,230,0.55)');
      if (wv) el.append(h('div.audio-wave', wv));
      if (a.fadeIn > 0) el.append(h('div.fade.in', { style: { width: `${a.fadeIn * pps}px` } }));
      if (a.fadeOut > 0) el.append(h('div.fade.out', { style: { width: `${a.fadeOut * pps}px` } }));
      el.append(h('div.label', { html: `${icon('music', 12)}` }, h('span.name', m.name || 'Audio'), a.duck ? h('span.badge', 'Auto-duck') : null));
      el.append(h('div.handle.l'), h('div.handle.r'));
      return el;
    }));

    // Captions
    const capsOn = p.captions.enabled;
    capsTrack.style.display = capsOn ? '' : 'none';
    headEls.caps.style.display = capsOn ? '' : 'none';
    if (capsOn) {
      capsTrack.replaceChildren(...store.captions.map((l) => h('div.item.cap', {
        'data-kind': 'caption', style: { left: `${x(l.start)}px`, width: `${Math.max(3, (l.end - l.start) * pps)}px` },
        title: l.words.map((w) => w.w).join(' '),
      }, l.words.map((w) => w.w).join(' '))));
      headEls.caps.style.height = `${LANE.caps}px`;
    }

    empty.style.display = p.main.length || p.audio.length || p.texts.length ? 'none' : '';
    content.classList.toggle('locked', !!store.locked);
    drawRuler();
    updatePlayhead();
  }

  function scheduleRender() { if (!raf) raf = requestAnimationFrame(render); }

  function drawRuler() {
    const w = scroll.clientWidth;
    const dpr = devicePixelRatio || 1;
    ruler.width = Math.round(w * dpr);
    ruler.height = Math.round(RULER_H * dpr);
    ruler.style.width = `${w}px`;
    rulerWrap.style.width = `${w}px`;
    const g = ruler.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, RULER_H);
    const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    const major = steps.find((s) => s * pps >= 90) || 600;
    const minor = steps.filter((s) => s < major).reverse().find((s) => s * pps >= 9 && major / s === Math.round(major / s)) || major;
    const t0 = scroll.scrollLeft / pps;
    const t1 = (scroll.scrollLeft + w) / pps;
    g.font = '10.5px "Segoe UI", sans-serif';
    g.textBaseline = 'top';
    for (let t = Math.floor(t0 / minor) * minor; t <= t1; t += minor) {
      const px = Math.round(t * pps - scroll.scrollLeft) + 0.5;
      const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
      g.fillStyle = isMajor ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.13)';
      g.fillRect(px, isMajor ? RULER_H - 10 : RULER_H - 5, 1, isMajor ? 10 : 5);
      if (isMajor) {
        g.fillStyle = 'rgba(220,220,235,0.62)';
        g.fillText(major < 1 ? `${fmtTime(t)}` : fmtTime(t).replace(/\.\d$/, ''), px + 4, 5);
      }
    }
  }

  function updatePlayhead() {
    const t = store.playhead;
    playhead.style.transform = `translateX(${x(t)}px)`;
    timeLabel.innerHTML = `<b>${fmtTime(t, true)}</b><span> / ${fmtTime(store.duration, true)}</span>`;
    if (ctx.player?.playing) {
      const px = x(t);
      if (px > scroll.scrollLeft + scroll.clientWidth - 60 || px < scroll.scrollLeft) scroll.scrollLeft = Math.max(0, px - 80);
    }
  }

  // ---------------------------------------------------------------- snapping
  function snapPoints(exceptId) {
    const pts = [0, store.playhead];
    for (const e of store.layout.entries) pts.push(e.start, e.end);
    for (const t of store.project.texts) if (t.id !== exceptId) pts.push(t.start, t.start + t.duration);
    for (const a of store.project.audio) if (a.id !== exceptId) pts.push(a.start, a.start + a.out - a.in);
    return pts;
  }
  function snap(t, pts) {
    const tol = 8 / pps;
    let best = t, bd = tol;
    for (const q of pts) { const d = Math.abs(q - t); if (d < bd) { bd = d; best = q; } }
    return best;
  }

  // ---------------------------------------------------------------- pointer interactions
  function drag(e, onMove, onUp) {
    const target = e.target;
    target.setPointerCapture?.(e.pointerId);
    const move = (ev) => onMove(ev);
    const up = (ev) => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
      onUp?.(ev);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  }

  content.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const trans = e.target.closest('.trans');
    if (trans) {
      store.select({ type: 'clip', id: trans.dataset.trans });
      ctx.showProps('transition');
      return;
    }
    const item = e.target.closest('[data-kind]');
    if (!item || item.dataset.kind === 'caption') {
      if (item?.dataset.kind === 'caption') ctx.openPanel('text');
      if (!e.target.closest('.tl-ruler-wrap') && !item) store.select(null);
      const was = ctx.player.playing;
      if (was) ctx.player.pause();
      ctx.seek(timeAt(e.clientX));
      drag(e, (ev) => ctx.seek(timeAt(ev.clientX)));
      return;
    }
    const kind = item.dataset.kind, id = item.dataset.id;
    store.select({ type: kind, id });
    ctx.showProps();
    if (store.locked) return;
    const handle = e.target.closest('.handle');
    if (handle) startTrim(e, kind, id, handle.classList.contains('l') ? 'l' : 'r');
    else startMove(e, kind, id, item);
  });

  function startMove(e, kind, id, itemEl) {
    const x0 = e.clientX;
    const p = store.project;
    let dragging = false;
    if (kind === 'clip') {
      let target = null;
      drag(e, (ev) => {
        const dx = ev.clientX - x0;
        if (!dragging && Math.abs(dx) < 5) return;
        dragging = true;
        itemEl.classList.add('dragging');
        itemEl.style.transform = `translateX(${dx}px)`;
        const t = timeAt(ev.clientX);
        const others = store.layout.entries.filter((en) => en.clip.id !== id);
        target = others.filter((en) => (en.start + en.end) / 2 < t).length;
        const at = target < others.length ? others[target].start : (others.at(-1)?.end ?? 0);
        marker.style.display = 'block';
        marker.style.transform = `translateX(${x(at)}px)`;
      }, () => {
        marker.style.display = 'none';
        if (!dragging) return;
        const cur = p.main.findIndex((c) => c.id === id);
        if (target == null || target === cur) { render(); return; }
        ctx.edit('Move clip', (pp) => ops.moveClip(pp, { clipId: id, toIndex: target }));
      });
      return;
    }
    const orig = structuredClone(kind === 'text' ? p.texts.find((t) => t.id === id) : p.audio.find((a) => a.id === id));
    const pts = snapPoints(id);
    const len = kind === 'text' ? orig.duration : orig.out - orig.in;
    drag(e, (ev) => {
      const dx = ev.clientX - x0;
      if (!dragging && Math.abs(dx) < 4) return;
      if (!dragging) { dragging = true; try { store.begin(); } catch { return; } }
      let start = Math.max(0, orig.start + dx / pps);
      const s1 = snap(start, pts), s2 = snap(start + len, pts) - len;
      start = Math.abs(s1 - start) <= Math.abs(s2 - start) ? s1 : s2;
      start = Math.max(0, start);
      store.live((pp) => (kind === 'text' ? ops.updateText(pp, { textId: id, start }) : ops.updateAudio(pp, { audioId: id, start })));
    }, () => { if (dragging) store.commit(kind === 'text' ? 'Move text' : 'Move audio'); });
  }

  function startTrim(e, kind, id, side) {
    const x0 = e.clientX;
    const p = store.project;
    try { store.begin(); } catch { return; }
    const tip = h('div.tl-tip');
    document.body.append(tip);
    const showTip = (ev, text) => { tip.textContent = text; tip.style.left = `${ev.clientX + 12}px`; tip.style.top = `${ev.clientY - 30}px`; };
    if (kind === 'clip') {
      const c = structuredClone(p.main.find((cc) => cc.id === id));
      const m = p.media[c.mediaId];
      const max = m.kind === 'image' ? 3600 : m.duration;
      const sp = c.speed || 1;
      drag(e, (ev) => {
        const dt = (ev.clientX - x0) / pps;
        try {
          if (side === 'l') store.live((pp) => ops.trimClip(pp, { clipId: id, in: clamp(c.in + dt * sp, 0, c.out - MIN_CLIP) }));
          else store.live((pp) => ops.trimClip(pp, { clipId: id, out: clamp(c.out + dt * sp, c.in + MIN_CLIP, max) }));
        } catch { /* ignore */ }
        const cc = store.project.main.find((q) => q.id === id);
        if (cc) showTip(ev, `${fmtTime((cc.out - cc.in) / (cc.speed || 1))}`);
      }, () => { tip.remove(); store.commit('Trim clip'); });
    } else if (kind === 'text') {
      const t = structuredClone(p.texts.find((q) => q.id === id));
      const pts = snapPoints(id);
      drag(e, (ev) => {
        const dt = (ev.clientX - x0) / pps;
        const end = t.start + t.duration;
        if (side === 'l') {
          const s = clamp(snap(t.start + dt, pts), 0, end - 0.1);
          store.live((pp) => ops.updateText(pp, { textId: id, start: s, duration: end - s }));
          showTip(ev, fmtTime(end - s));
        } else {
          const ne = Math.max(t.start + 0.1, snap(end + dt, pts));
          store.live((pp) => ops.updateText(pp, { textId: id, duration: ne - t.start }));
          showTip(ev, fmtTime(ne - t.start));
        }
      }, () => { tip.remove(); store.commit('Trim text'); });
    } else {
      const a = structuredClone(p.audio.find((q) => q.id === id));
      const m = p.media[a.mediaId];
      drag(e, (ev) => {
        const dt = (ev.clientX - x0) / pps;
        if (side === 'l') {
          const ni = clamp(a.in + dt, 0, a.out - MIN_CLIP);
          store.live((pp) => ops.updateAudio(pp, { audioId: id, in: ni, start: Math.max(0, a.start + (ni - a.in)) }));
          showTip(ev, fmtTime(a.out - ni));
        } else {
          const no = clamp(a.out + dt, a.in + MIN_CLIP, m.duration);
          store.live((pp) => ops.updateAudio(pp, { audioId: id, out: no }));
          showTip(ev, fmtTime(no - a.in));
        }
      }, () => { tip.remove(); store.commit('Trim audio'); });
    }
  }

  content.addEventListener('dblclick', (e) => {
    const item = e.target.closest('[data-kind="text"]');
    if (item) { store.select({ type: 'text', id: item.dataset.id }); ctx.showProps('text-edit'); }
  });

  content.addEventListener('contextmenu', (e) => {
    const item = e.target.closest('[data-kind]');
    if (!item || item.dataset.kind === 'caption') return;
    e.preventDefault();
    const { kind, id } = item.dataset;
    store.select({ type: kind, id });
    ctx.showProps();
    const p = store.project;
    if (kind === 'clip') {
      const c = p.main.find((q) => q.id === id);
      const m = p.media[c.mediaId];
      contextMenu(e.clientX, e.clientY, [
        { label: 'Split at playhead', icon: 'scissors', hint: 'S', action: () => ctx.split() },
        { label: 'Delete clip', icon: 'trash', hint: 'Del', danger: true, action: () => ctx.deleteSelection() },
        '-',
        m.kind === 'video' && { label: 'Slow motion (0.5×)', icon: 'gauge', action: () => ctx.edit('Slow motion', (pp) => ops.updateClip(pp, { clipId: id, speed: 0.5 })) },
        m.kind === 'video' && { label: 'Normal speed (1×)', icon: 'gauge', action: () => ctx.edit('Normal speed', (pp) => ops.updateClip(pp, { clipId: id, speed: 1 })) },
        m.kind === 'video' && { label: 'Fast (2×)', icon: 'gauge', action: () => ctx.edit('Speed 2×', (pp) => ops.updateClip(pp, { clipId: id, speed: 2 })) },
        m.hasAudio && { label: c.muted ? 'Unmute' : 'Mute', icon: c.muted ? 'volume' : 'mute', action: () => ctx.edit(c.muted ? 'Unmute' : 'Mute', (pp) => ops.updateClip(pp, { clipId: id, muted: !c.muted })) },
        m.hasAudio && !c.muted && { label: 'Separate audio from video', icon: 'unlink', action: () => ctx.detachAudio(id) },
        c.look && { label: 'Remove color look', icon: 'palette', action: () => ctx.edit('Remove look', (pp) => ops.setLook(pp, { clipIds: [id], preset: 'none' })) },
        '-',
        { label: 'Restyle with AI (Higgsfield)…', icon: 'sparkles', action: () => ctx.openVfx('restyle', { clipId: id }) },
        m.kind === 'video' && { label: 'Upscale with AI…', icon: 'expand', action: () => ctx.openVfx('upscale', { clipId: id }) },
      ]);
    } else if (kind === 'text') {
      contextMenu(e.clientX, e.clientY, [
        { label: 'Edit text', icon: 'type', action: () => ctx.showProps('text-edit') },
        { label: 'Duplicate', icon: 'layers', action: () => ctx.edit('Duplicate text', (pp) => { const t = pp.texts.find((q) => q.id === id); pp.texts.push({ ...structuredClone(t), id: uid('txt'), start: t.start + t.duration }); }) },
        { label: 'Delete', icon: 'trash', danger: true, action: () => ctx.deleteSelection() },
      ]);
    } else {
      const a = p.audio.find((q) => q.id === id);
      contextMenu(e.clientX, e.clientY, [
        { label: a.duck ? 'Stop auto-ducking' : 'Lower under speech (auto-duck)', icon: 'volume', action: () => ctx.edit('Auto-duck', (pp) => ops.updateAudio(pp, { audioId: id, duck: !a.duck })) },
        { label: a.muted ? 'Unmute' : 'Mute', icon: a.muted ? 'volume' : 'mute', action: () => ctx.edit('Mute audio', (pp) => ops.updateAudio(pp, { audioId: id, muted: !a.muted })) },
        { label: 'Delete', icon: 'trash', danger: true, action: () => ctx.deleteSelection() },
      ]);
    }
  });

  // Pinch to zoom on iPhone/iPad (Safari's gesture events).
  let pinchFrom = 0;
  scroll.addEventListener('gesturestart', (e) => { e.preventDefault(); pinchFrom = pps; });
  scroll.addEventListener('gesturechange', (e) => { e.preventDefault(); if (pinchFrom) setZoom(pinchFrom * e.scale, e.clientX); });
  scroll.addEventListener('gestureend', () => { pinchFrom = 0; });

  // ---------------------------------------------------------------- wheel: scroll + zoom
  scroll.addEventListener('wheel', (e) => {
    if (e.ctrlKey) {
      e.preventDefault();
      setZoom(pps * Math.exp(-e.deltaY * 0.0015), e.clientX);
    } else if (!e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      scroll.scrollLeft += e.deltaY;
    }
  }, { passive: false });
  scroll.addEventListener('scroll', () => { drawRuler(); rulerWrap.style.transform = `translateX(${scroll.scrollLeft}px)`; heads.scrollTop = scroll.scrollTop; });

  // ---------------------------------------------------------------- drop from media panel or Explorer
  const trackAt = (clientY) => {
    for (const [name, el] of [['text', textTrack], ['main', mainTrack], ['audio', audioTrack]]) {
      const r = el.getBoundingClientRect();
      if (clientY >= r.top - 2 && clientY <= r.bottom + 2) return name;
    }
    return 'main';
  };
  scroll.addEventListener('dragover', (e) => {
    const types = [...e.dataTransfer.types];
    if (!types.includes('application/x-ember-media') && !types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    marker.style.display = 'block';
    marker.style.transform = `translateX(${x(timeAt(e.clientX))}px)`;
    scroll.classList.add('drop');
  });
  scroll.addEventListener('dragleave', (e) => { if (!scroll.contains(e.relatedTarget)) { marker.style.display = 'none'; scroll.classList.remove('drop'); } });
  scroll.addEventListener('drop', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    marker.style.display = 'none';
    scroll.classList.remove('drop');
    const t = timeAt(e.clientX);
    const track = trackAt(e.clientY);
    const mediaId = e.dataTransfer.getData('application/x-ember-media');
    if (mediaId) { ctx.placeMedia(mediaId, { atTime: t, track }); return; }
    const files = [...e.dataTransfer.files].map((f) => pathForFile(f)).filter(Boolean);
    if (files.length) ctx.importFiles(files, { atTime: t, track });
  });

  // ---------------------------------------------------------------- wiring
  store.on('project', scheduleRender);
  store.on('selection', scheduleRender);
  store.on('media', scheduleRender);
  store.on('lock', scheduleRender);
  store.on('playhead', updatePlayhead);
  store.on('loaded', () => { autoFit = true; scroll.scrollLeft = 0; });
  new ResizeObserver(() => scheduleRender()).observe(scroll);
  render();

  return { render, zoomIn: () => setZoom(pps * 1.4), zoomOut: () => setZoom(pps / 1.4), fit: () => { autoFit = true; render(); } };
}
