// Left-side panels: Media library, Text & Captions, Looks, Transitions.
import { store } from './store.js';
import * as ops from '/shared/ops.js';
import { fmtTime, TRANSITIONS, entriesAt } from '/shared/model.js';
import { LOOK_PRESETS, makeLook, makeColorFn, vignetteAngle } from '/shared/looks.js';
import { TEXT_PRESETS, CAPTION_STYLES } from '/shared/text.js';
import { h, icon, toast, contextMenu, slider, segmented, confirmDialog, esc, TOUCH } from './ui.js';
import { call, on, mediaUrl } from './api.js';
import { ctx } from './ctx.js';

// ====================================================================== Media

export function initMediaPanel(root) {
  let filter = 'all';
  const grid = h('div.media-grid');
  const dropzone = h('button.dropzone', {
    html: `${icon('upload', 26)}<b>Import media</b><span>${TOUCH ? 'Tap to add videos, photos or music' : 'Drop videos, photos or music here — or click to browse'}</span>`,
    on: { click: () => ctx.importFiles() },
  });
  const filters = segmented([
    { label: 'All', value: 'all' }, { label: 'Video', value: 'video' }, { label: 'Photos', value: 'image' },
    { label: 'Audio', value: 'audio' }, { label: 'AI', value: 'ai' },
  ], filter, (v) => { filter = v; render(); }, 'small');
  root.append(
    h('div.panel-head', h('h3', 'Media'), h('button.btn.small.primary', { html: `${icon('plus', 15)}Import`, on: { click: () => ctx.importFiles() } })),
    h('div.panel-sub', filters),
    h('div.panel-scroll', grid, dropzone),
  );

  function card(m) {
    const rt = store.rt(m.id);
    const used = store.project.main.some((c) => c.mediaId === m.id) || store.project.audio.some((a) => a.mediaId === m.id);
    const thumb = h(`div.thumb.${m.kind}`);
    if (rt.thumb) thumb.append(h('img', { src: mediaUrl(rt.thumb), draggable: false }));
    else thumb.innerHTML = icon(m.kind === 'audio' ? 'music' : m.kind === 'image' ? 'image' : 'film', 26);
    if (m.duration) thumb.append(h('span.dur', fmtTime(m.duration).replace(/\.\d$/, '')));
    if (m.source === 'higgsfield') thumb.append(h('span.ai-badge', { html: `${icon('sparkles', 11)}AI` }));
    if (m.missing) thumb.append(h('div.overlay.warn', { html: `${icon('alert', 16)}<span>File missing</span>` }));
    else if (rt.status === 'error') thumb.append(h('div.overlay.warn', { title: rt.error || '', html: `${icon('alert', 16)}<span>Can't preview</span>` }));
    else if (rt.status === 'proxy') {
      const pct = Math.round((rt.proxyProgress || 0) * 100);
      thumb.append(h('div.overlay', h('span', 'Optimizing preview'), h('div.bar', h('i', { style: { width: `${pct}%` } }))));
    }
    thumb.append(h('button.add', { title: m.kind === 'audio' ? 'Add to the audio track' : 'Add to the end of the timeline', html: icon('plus', 16), on: { click: (e) => { e.stopPropagation(); ctx.placeMedia(m.id, {}); } } }));
    const sub = m.kind === 'audio' ? 'Audio' : m.width ? `${m.width}×${m.height}${m.kind === 'video' && !m.hasAudio ? ' · no sound' : ''}` : m.kind;
    const el = h(`div.media-card${used ? '.used' : ''}`, {
      draggable: true, title: m.prompt ? `Prompt: ${m.prompt}` : m.name,
      on: {
        dragstart: (e) => { e.dataTransfer.setData('application/x-ember-media', m.id); e.dataTransfer.effectAllowed = 'copy'; },
        dblclick: () => ctx.placeMedia(m.id, {}),
        contextmenu: (e) => {
          e.preventDefault();
          contextMenu(e.clientX, e.clientY, [
            m.kind !== 'audio' && { label: 'Add to end of timeline', icon: 'plus', action: () => ctx.placeMedia(m.id, {}) },
            m.kind !== 'audio' && { label: 'Insert at playhead', icon: 'scissors', action: () => ctx.placeMedia(m.id, { atTime: store.playhead }) },
            (m.kind === 'audio' || m.hasAudio) && { label: 'Use as music / audio track', icon: 'music', action: () => ctx.placeMedia(m.id, { track: 'audio', atTime: store.playhead }) },
            m.kind === 'image' && { label: 'Animate with AI…', icon: 'sparkles', action: () => ctx.openVfx('animate', { mediaId: m.id }) },
            m.missing && { label: 'Locate file…', icon: 'folder', action: () => ctx.locateMedia(m.id) },
            '-',
            { label: 'Show in folder', icon: 'folder', action: () => call('shell:reveal', m.path) },
            { label: 'Remove from project', icon: 'trash', danger: true, action: () => removeMedia(m) },
          ]);
        },
      },
    }, thumb, h('div.meta', h('span.name', m.name), h('span.sub', sub)));
    return el;
  }

  async function removeMedia(m) {
    const n = store.project.main.filter((c) => c.mediaId === m.id).length + store.project.audio.filter((a) => a.mediaId === m.id).length;
    if (n && !(await confirmDialog({ title: 'Remove from project?', message: `"${m.name}" is used ${n} time${n > 1 ? 's' : ''} on the timeline. Those clips will be removed too. (The file on your PC is not deleted.)`, ok: 'Remove', danger: true }))) return;
    ctx.edit('Remove media', (p) => ops.deleteMedia(p, { mediaId: m.id }));
  }

  function render() {
    const all = Object.values(store.project.media);
    const list = all.filter((m) => filter === 'all' || (filter === 'ai' ? m.source === 'higgsfield' : m.kind === filter));
    grid.replaceChildren(...list.map(card));
    grid.style.display = list.length ? '' : 'none';
    dropzone.classList.toggle('big', !all.length);
  }
  let raf = 0;
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); };
  store.on('project', schedule);
  store.on('media', schedule);
  render();
}

// ====================================================================== Text & captions

function presetPreviewStyle(pr) {
  const s = [`font-family:'${pr.font}'`, `font-weight:${pr.weight}`, `color:${pr.color}`];
  if (pr.italic) s.push('font-style:italic');
  if (pr.uppercase) s.push('text-transform:uppercase');
  if (pr.tracking) s.push(`letter-spacing:${pr.tracking}em`);
  if (pr.bg) s.push(`background:${pr.bg}`, 'padding:2px 8px', 'border-radius:4px');
  if (pr.stroke) s.push('-webkit-text-stroke:1.2px #000', 'paint-order:stroke fill');
  if (pr.glow) s.push(`text-shadow:0 0 10px ${pr.color}, 0 0 2px ${pr.color}`);
  else if (pr.shadow) s.push('text-shadow:0 2px 6px rgba(0,0,0,.6)');
  return s.join(';');
}

export function initTextPanel(root) {
  const presets = h('div.preset-grid');
  for (const [key, pr] of Object.entries(TEXT_PRESETS)) {
    presets.append(h('button.text-preset', {
      title: `Add "${pr.label}" text at the playhead`,
      on: { click: () => ctx.addText(key) },
      html: `<span class="sample" style="${presetPreviewStyle(pr)}">${esc(key === 'lowerthird' ? 'Jane Doe' : key === 'quote' ? '“Quote”' : 'Title')}</span><small>${esc(pr.label)}</small>`,
    }));
  }
  const caps = h('div.caps-box');
  root.append(
    h('div.panel-head', h('h3', 'Text & captions')),
    h('div.panel-scroll',
      h('div.section-title', 'Add text'),
      presets,
      h('div.section-title', { html: `${icon('cc', 15)} Auto-captions` }),
      caps,
    ),
  );

  let busy = null; // progress text while installing / transcribing
  on('captions:progress', (pr) => { if (busy) { busy = `${pr.stage}${pr.progress != null ? ` ${Math.round(pr.progress * 100)}%` : ''}`; renderCaps(); } });

  async function install() {
    const ok = await confirmDialog({
      title: 'Set up free auto-captions?',
      message: h('div',
        h('p', 'Emberline will download a free speech-to-text engine that runs entirely on your PC. Your audio never leaves your computer.'),
        h('ul.plain',
          h('li', 'whisper.cpp speech engine: about 9 MB, from GitHub (ggml-org/whisper.cpp)'),
          h('li', 'Speech model "base" (99 languages): about 148 MB, from Hugging Face (ggerganov/whisper.cpp)')),
        h('p.muted-text', 'This happens once. It may take a minute or two depending on your internet speed.')),
      ok: 'Download and set up',
    });
    if (!ok) return;
    busy = 'Starting download…';
    renderCaps();
    try {
      ctx.appInfo.whisper = await call('captions:install');
      toast('Auto-captions are ready', 'success');
    } catch (e) {
      toast(`Caption setup failed: ${e.message}`, 'error', 8000);
    } finally { busy = null; renderCaps(); }
  }

  async function generate() {
    const p = store.project;
    const ids = [...new Set(p.main.map((c) => c.mediaId))].filter((id) => p.media[id]?.hasAudio && !p.media[id].transcript && !p.media[id].missing);
    if (!p.main.length) { toast('Add a clip with speech to the timeline first'); return; }
    if (!ids.length && !Object.values(p.media).some((m) => m.transcript)) { toast('None of the clips on the timeline have sound'); return; }
    busy = 'Preparing…';
    renderCaps();
    const results = {};
    try {
      for (const [i, id] of ids.entries()) {
        busy = `Listening to clip ${i + 1} of ${ids.length}…`;
        renderCaps();
        results[id] = await call('captions:transcribe', { media: p.media[id] });
      }
      const words = Object.values(results).reduce((n, r) => n + r.words.length, 0);
      store.whenUnlocked(() => ctx.edit('Add captions', (pp) => {
        for (const [id, tr] of Object.entries(results)) if (pp.media[id]) pp.media[id].transcript = tr;
        ops.setCaptions(pp, { enabled: true });
      }));
      if (ids.length && !words) toast('No speech was found in those clips', 'info', 5000);
      else toast('Captions added — they follow your edits automatically', 'success');
    } catch (e) {
      toast(`Captions failed: ${e.message}`, 'error', 8000);
    } finally { busy = null; renderCaps(); }
  }

  function renderCaps() {
    const p = store.project;
    const cap = p.captions;
    const installed = ctx.appInfo.whisper?.installed;
    caps.replaceChildren();
    if (busy) {
      caps.append(h('div.busy-row', h('span.spinner'), h('span', busy)));
      return;
    }
    if (!installed) {
      caps.append(
        h('p.muted-text', 'Turn speech into stylish, word-by-word captions. Free and private — it runs on your PC.'),
        h('button.btn.primary.wide', { html: `${icon('download', 16)}Set up auto-captions`, on: { click: install } }),
      );
      return;
    }
    if (!cap.enabled) {
      caps.append(
        h('p.muted-text', 'Emberline listens to the clips on your timeline and writes captions that stay in sync when you edit.'),
        h('button.btn.primary.wide', { html: `${icon('cc', 16)}Generate captions`, on: { click: generate } }),
      );
      return;
    }
    const styleGrid = h('div.cap-styles');
    for (const [k, st] of Object.entries(CAPTION_STYLES)) {
      styleGrid.append(h(`button.cap-style${cap.style === k ? '.on' : ''}`, {
        on: { click: () => ctx.edit('Caption style', (pp) => ops.setCaptions(pp, { style: k })) },
        html: `<span style="font-family:'${st.font}';font-weight:${st.weight};${st.uppercase ? 'text-transform:uppercase;' : ''}${st.bg ? `background:${st.bg};padding:1px 6px;border-radius:4px;` : ''}${st.stroke ? '-webkit-text-stroke:1px #000;paint-order:stroke fill;' : ''}">Hey <b style="color:${st.highlightWord ? cap.highlight : st.color}">there</b>${st.dimOthers ? ' <i style="opacity:.5;font-style:normal">friend</i>' : ' friend'}</span><small>${esc(st.label)}</small>`,
      }));
    }
    const color = h('input', { type: 'color', value: cap.highlight || '#FFD23F' });
    color.addEventListener('change', () => ctx.edit('Caption color', (pp) => ops.setCaptions(pp, { highlight: color.value.toUpperCase() })));
    caps.append(
      styleGrid,
      h('div.field', h('div.field-top', h('span', 'Position')), segmented(
        [{ label: 'Top', value: 'top' }, { label: 'Middle', value: 'middle' }, { label: 'Bottom', value: 'bottom' }],
        cap.position, (v) => ctx.edit('Caption position', (pp) => ops.setCaptions(pp, { position: v })))),
      slider({ label: 'Words per line', min: 1, max: 8, step: 1, value: cap.maxWords, format: (v) => String(v), onChange: (v) => ctx.edit('Caption length', (pp) => ops.setCaptions(pp, { maxWords: v })) }),
      h('label.field.inline', h('span', 'Highlight color'), color),
      h('div.row',
        h('button.btn.small', { html: `${icon('refresh', 14)}Update for new clips`, title: 'Transcribe clips added since captions were made', on: { click: generate } }),
        h('button.btn.small.ghost', { html: `${icon('x', 14)}Turn off`, on: { click: () => ctx.edit('Captions off', (pp) => ops.setCaptions(pp, { enabled: false })) } })),
    );
  }
  store.on('project', () => { if (!busy) renderCaps(); });
  ctx.refreshCaptionsPanel = renderCaps;
  renderCaps();
}

// ====================================================================== Looks

export function initLooksPanel(root) {
  const target = h('div.target-note');
  const grid = h('div.look-grid');
  const tiles = new Map();
  for (const [key, pr] of Object.entries(LOOK_PRESETS)) {
    const canvas = h('canvas', { width: 160, height: 90 });
    const tile = h('button.look-tile', { on: { click: () => apply(key) } }, canvas, h('span', pr.label));
    tiles.set(key, { tile, canvas });
    grid.append(tile);
  }
  root.append(
    h('div.panel-head', h('h3', 'Looks')),
    h('div.panel-scroll', target, grid, h('p.muted-text.small', 'Tip: select a clip, then fine-tune exposure, warmth, grain and more under Properties on the right.')),
  );

  function targetClip() {
    const s = store.selection;
    if (s?.type === 'clip') return store.project.main.find((c) => c.id === s.id) || null;
    return null;
  }
  function apply(key) {
    const c = targetClip();
    if (!store.project.main.length) { toast('Add a clip to the timeline first'); return; }
    ctx.edit(`${LOOK_PRESETS[key].label} look`, (p) => ops.setLook(p, { clipIds: c ? [c.id] : 'all', preset: key }));
    toast(`${LOOK_PRESETS[key].label} applied to ${c ? 'the selected clip' : 'all clips'}`, 'success', 2200);
  }

  function paintThumbs() {
    const c = targetClip() || entriesAt(store.layout, store.playhead)[0]?.clip || store.project.main[0];
    const cur = c?.look?.preset;
    for (const [k, { tile }] of tiles) tile.classList.toggle('on', !!c && (cur ? cur === k : k === 'none'));
    target.innerHTML = targetClip()
      ? `${icon('film', 14)}<span>Applies to the <b>selected clip</b></span>`
      : `${icon('layers', 14)}<span>Applies to <b>all clips</b> — select a clip to grade just one</span>`;
    const src = c && ctx.player?.sourceFrame(c.id);
    const base = document.createElement('canvas');
    base.width = 160; base.height = 90;
    const g = base.getContext('2d', { willReadFrequently: true });
    let data = null;
    if (src) {
      try {
        const sw = src.videoWidth || src.naturalWidth, sh = src.videoHeight || src.naturalHeight;
        const s = Math.max(160 / sw, 90 / sh);
        g.drawImage(src, (160 - sw * s) / 2, (90 - sh * s) / 2, sw * s, sh * s);
        data = g.getImageData(0, 0, 160, 90);
      } catch { data = null; }
    }
    for (const [key, { canvas }] of tiles) {
      const cg = canvas.getContext('2d');
      if (!data) {
        const [a, b] = LOOK_PRESETS[key].swatch;
        const grad = cg.createLinearGradient(0, 0, 160, 90);
        grad.addColorStop(0, a); grad.addColorStop(1, b);
        cg.fillStyle = grad; cg.fillRect(0, 0, 160, 90);
        continue;
      }
      const look = makeLook(key);
      const f = makeColorFn(look);
      const out = cg.createImageData(160, 90);
      const ang = look.vignette ? vignetteAngle(look.vignette) : 0;
      const dmax = Math.hypot(80, 45);
      for (let i = 0, px = 0; i < data.data.length; i += 4, px++) {
        let [r, gg, b] = f(data.data[i] / 255, data.data[i + 1] / 255, data.data[i + 2] / 255);
        if (ang) { const x = (px % 160) - 80, y = Math.floor(px / 160) - 45; const k = Math.cos(ang * Math.hypot(x, y) / dmax) ** 4; r *= k; gg *= k; b *= k; }
        out.data[i] = r * 255; out.data[i + 1] = gg * 255; out.data[i + 2] = b * 255; out.data[i + 3] = 255;
      }
      cg.putImageData(out, 0, 0);
      if (look.letterbox) { const bar = Math.max(0, (90 - 160 / look.letterbox) / 2); cg.fillStyle = '#000'; cg.fillRect(0, 0, 160, bar); cg.fillRect(0, 90 - bar, 160, bar); }
    }
  }
  let timer = 0;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(() => { if (root.offsetParent) paintThumbs(); }, 150); };
  store.on('selection', schedule);
  store.on('project', schedule);
  store.on('playhead', () => { if (!ctx.player?.playing) schedule(); });
  ctx.onPanelShown = (name) => { if (name === 'looks') setTimeout(paintThumbs, 50); };
  paintThumbs();
}

// ====================================================================== Transitions

export function initTransitionsPanel(root) {
  let duration = 0.6;
  const target = h('div.target-note');
  const grid = h('div.trans-grid');
  for (const t of TRANSITIONS) {
    grid.append(h('button.trans-tile', { title: `${t.label} — click to add`, on: { click: () => apply(t.id) } },
      h(`div.tr-prev.${t.id}`, h('i.a'), h('i.b')), h('span', t.label)));
  }
  root.append(
    h('div.panel-head', h('h3', 'Transitions')),
    h('div.panel-scroll',
      target,
      grid,
      slider({ label: 'Length', min: 0.2, max: 2, step: 0.1, value: duration, format: (v) => `${v.toFixed(1)}s`, onInput: (v) => { duration = v; } }),
      h('button.btn.small.ghost.wide', { html: `${icon('x', 14)}Remove all transitions`, on: { click: () => ctx.edit('Remove transitions', (p) => ops.setTransition(p, { clipIds: 'all', type: 'none' })) } }),
    ),
  );
  function sel() {
    const s = store.selection;
    if (s?.type !== 'clip') return null;
    const i = store.project.main.findIndex((c) => c.id === s.id);
    return i > 0 ? store.project.main[i] : null;
  }
  function apply(type) {
    if (store.project.main.length < 2) { toast('Transitions go between two clips — add at least two clips first'); return; }
    const c = sel();
    const label = TRANSITIONS.find((t) => t.id === type).label;
    ctx.edit(`${label} transition`, (p) => ops.setTransition(p, { clipIds: c ? [c.id] : 'all', type, duration }));
    toast(`${label} added ${c ? 'before the selected clip' : 'between all clips'}`, 'success', 2200);
  }
  const paint = () => {
    target.innerHTML = sel()
      ? `${icon('film', 14)}<span>Adds a transition <b>into the selected clip</b></span>`
      : `${icon('layers', 14)}<span>Adds the transition <b>between every clip</b> — select a clip to do just one</span>`;
  };
  store.on('selection', paint);
  paint();
}
