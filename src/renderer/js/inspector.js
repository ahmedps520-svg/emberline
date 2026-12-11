// Properties panel: edits whatever is selected (clip, text, audio) or the project itself.
import { store } from './store.js';
import * as ops from '/shared/ops.js';
import { RESOLUTIONS, TRANSITIONS, fmtTime, r3, clipDur, slowmoSmoothing } from '/shared/model.js';
import { LOOK_PRESETS, LOOK_PARAMS } from '/shared/looks.js';
import { TEXT_PRESETS, TEXT_ANIMS, FONTS } from '/shared/text.js';
import { h, icon, slider, segmented, toggle, select, esc, toast } from './ui.js';
import { mediaUrl } from './api.js';
import { ctx } from './ctx.js';

/** A control that edits live while dragging and records one undo step when released. */
function liveSlider(opts, apply, label) {
  return slider({
    ...opts,
    onInput: (v) => { try { store.live((p) => apply(p, v)); } catch { /* locked */ } },
    onChange: () => store.commit(label),
  });
}

function field(label, control, hint) {
  return h('div.field', h('div.field-top', h('span', label)), control, hint ? h('small.hint', hint) : null);
}

/** Rough extra export time for optical-flow slow motion (measured: ~14 s per source second at 1080p). */
function flowCost(c, p) {
  const secs = (c.out - c.in) * 14 * ((p.settings.width * p.settings.height) / (1920 * 1080));
  return secs < 60 ? 'under a minute' : `about ${Math.round(secs / 60)} min`;
}

function section(title, ...kids) {
  return h('div.insp-section', h('div.section-title', title), ...kids);
}

export function initInspector(root) {
  let focusHint = null;
  ctx.inspectorFocus = (what) => { focusHint = what; render(); };

  function render() {
    if (store.inTransaction) return; // don't rebuild under a slider that's being dragged
    root.replaceChildren();
    const s = store.selection;
    const p = store.project;
    if (s?.type === 'clip') {
      const c = p.main.find((x) => x.id === s.id);
      if (c) return clipProps(c);
    }
    if (s?.type === 'text') {
      const t = p.texts.find((x) => x.id === s.id);
      if (t) return textProps(t);
    }
    if (s?.type === 'audio') {
      const a = p.audio.find((x) => x.id === s.id);
      if (a) return audioProps(a);
    }
    projectProps();
  }

  // ------------------------------------------------------------------ clip
  function clipProps(c) {
    const p = store.project;
    const m = p.media[c.mediaId] || {};
    const e = store.layout.entries.find((x) => x.clip.id === c.id);
    const idx = e?.index ?? 0;
    const rt = store.rt(c.mediaId);
    root.append(h('div.insp-head',
      rt.thumb ? h('img', { src: mediaUrl(rt.thumb) }) : h('div.ph', { html: icon('film', 20) }),
      h('div', h('b', m.name || 'Clip'), h('small', `${fmtTime(e?.start ?? 0)} – ${fmtTime(e?.end ?? 0)} · ${r3(clipDur(c))}s`)),
    ));
    const isVideo = m.kind === 'video';
    if (isVideo) {
      const speedSeg = segmented([0.25, 0.5, 1, 1.5, 2, 4].map((v) => ({ label: `${v}×`, value: v })), c.speed, (v) => ctx.edit(`Speed ${v}×`, (pp) => ops.updateClip(pp, { clipId: c.id, speed: v })), 'small');
      root.append(section('Speed',
        speedSeg,
        liveSlider({ label: 'Custom speed', min: 0.1, max: 4, step: 0.05, value: c.speed, format: (v) => `${v.toFixed(2)}×` }, (pp, v) => ops.updateClip(pp, { clipId: c.id, speed: v }), 'Change speed'),
        c.speed > 1 ? h('small.hint', 'Sped up — the sound keeps its pitch.') : c.speed === 1 ? h('small.hint', 'Tip: ask the assistant “make 0:05–0:08 slow-mo”.') : null,
      ));
      if (c.speed < 1) root.append(slowmoSection(c, m, p));
    }
    if (m.hasAudio) {
      root.append(section('Sound',
        toggle('Mute this clip', c.muted, (v) => ctx.edit(v ? 'Mute' : 'Unmute', (pp) => ops.updateClip(pp, { clipId: c.id, muted: v }))),
        liveSlider({ label: 'Volume', min: 0, max: 2, step: 0.01, value: c.volume, format: (v) => `${Math.round(v * 100)}%` }, (pp, v) => ops.updateClip(pp, { clipId: c.id, volume: v }), 'Change volume'),
        c.muted ? null : h('button.btn.small#detach-audio', { html: `${icon('unlink', 14)}Separate audio from video`, on: { click: () => ctx.detachAudio(c.id) } }),
        c.muted ? null : h('small.hint', 'Moves the sound to the audio track, so speed changes and edits to the picture don’t affect it.'),
      ));
    }
    root.append(section('Fade from / to black',
      liveSlider({ label: 'Fade in', min: 0, max: Math.min(3, clipDur(c) / 2), step: 0.05, value: c.fadeIn, format: (v) => `${v.toFixed(2)}s` }, (pp, v) => ops.updateClip(pp, { clipId: c.id, fadeIn: v }), 'Fade in'),
      liveSlider({ label: 'Fade out', min: 0, max: Math.min(3, clipDur(c) / 2), step: 0.05, value: c.fadeOut, format: (v) => `${v.toFixed(2)}s` }, (pp, v) => ops.updateClip(pp, { clipId: c.id, fadeOut: v }), 'Fade out'),
    ));

    // Transition into this clip
    const trans = h('div.insp-section#insp-transition', h('div.section-title', 'Transition in'));
    if (idx === 0) trans.append(h('small.hint', 'The first clip has no transition. Select a later clip to add one.'));
    else {
      trans.append(select([{ value: 'none', label: 'None (hard cut)' }, ...TRANSITIONS.map((t) => ({ value: t.id, label: t.label }))], c.transition?.type || 'none',
        (v) => ctx.edit('Transition', (pp) => ops.setTransition(pp, { clipIds: [c.id], type: v, duration: c.transition?.duration ?? 0.6 }))));
      if (c.transition) {
        trans.append(liveSlider({ label: 'Length', min: 0.1, max: 3, step: 0.05, value: c.transition.duration, format: (v) => `${v.toFixed(2)}s` },
          (pp, v) => ops.setTransition(pp, { clipIds: [c.id], type: c.transition.type, duration: v }), 'Transition length'));
      }
    }
    root.append(trans);

    // Color look
    const look = c.look;
    const lookSec = h('div.insp-section', h('div.section-title', 'Color look'));
    lookSec.append(select(Object.entries(LOOK_PRESETS).map(([k, v]) => ({ value: k, label: v.label })), look?.preset || 'none',
      (v) => ctx.edit('Color look', (pp) => ops.setLook(pp, { clipIds: [c.id], preset: v }))));
    const cur = look || { preset: 'none' };
    for (const prm of LOOK_PARAMS) {
      const sl = liveSlider({ label: prm.label, min: prm.min, max: prm.max, step: prm.step, value: cur[prm.key] ?? 0, format: (v) => (v > 0 && prm.min < 0 ? `+${Math.round(v * 100)}` : `${Math.round(v * 100)}`) },
        (pp, v) => {
          const base = pp.main.find((x) => x.id === c.id).look || { preset: 'none' };
          const { preset, ...rest } = base;
          ops.setLook(pp, { clipIds: [c.id], preset: preset || 'none', ...rest, [prm.key]: v });
        }, `Adjust ${prm.label.toLowerCase()}`);
      sl.querySelector('input').dataset.default = '0';
      lookSec.append(sl);
    }
    const lb = look?.letterbox || 0;
    lookSec.append(
      toggle('Cinematic bars (2.39:1)', lb > 0, (v) => ctx.edit('Cinematic bars', (pp) => { const { preset, ...rest } = pp.main.find((x) => x.id === c.id).look || { preset: 'none' }; ops.setLook(pp, { clipIds: [c.id], preset: preset || 'none', ...rest, letterbox: v ? 2.39 : 0 }); })),
      toggle('Black & white', !!look?.bw, (v) => ctx.edit('Black & white', (pp) => { const { preset, ...rest } = pp.main.find((x) => x.id === c.id).look || { preset: 'none' }; ops.setLook(pp, { clipIds: [c.id], preset: preset || 'none', ...rest, bw: v }); })),
      h('div.row',
        h('button.btn.small', { html: `${icon('layers', 14)}Copy to all clips`, on: { click: () => ctx.edit('Copy look to all', (pp) => { const L = pp.main.find((x) => x.id === c.id).look; for (const cl of pp.main) cl.look = L ? structuredClone(L) : null; }) } }),
        h('button.btn.small.ghost', { html: `${icon('refresh', 14)}Reset`, on: { click: () => ctx.edit('Reset look', (pp) => ops.setLook(pp, { clipIds: [c.id], preset: 'none' })) } })),
    );
    root.append(lookSec);

    root.append(section('AI (Higgsfield)',
      h('div.row.wrap',
        h('button.btn.small', { html: `${icon('wand', 14)}Restyle clip…`, on: { click: () => ctx.openVfx('restyle', { clipId: c.id }) } }),
        isVideo ? h('button.btn.small', { html: `${icon('expand', 14)}Upscale…`, on: { click: () => ctx.openVfx('upscale', { clipId: c.id }) } }) : null,
        h('button.btn.small', { html: `${icon('sparkles', 14)}Animate this frame…`, on: { click: () => ctx.openVfx('animate', { clipId: c.id }) } }),
      )));
    root.append(h('div.row.actions',
      h('button.btn.small', { html: `${icon('scissors', 14)}Split at playhead`, on: { click: () => ctx.split() } }),
      h('button.btn.small.danger', { html: `${icon('trash', 14)}Delete`, on: { click: () => ctx.deleteSelection() } })));

    if (focusHint === 'transition') root.querySelector('#insp-transition')?.scrollIntoView({ block: 'start' });
    focusHint = null;
  }

  // ------------------------------------------------------------------ text
  function textProps(t) {
    const area = h('textarea.text-edit', { rows: 3, value: t.text, spellcheck: true });
    area.value = t.text;
    area.addEventListener('input', () => { try { store.live((pp) => ops.updateText(pp, { textId: t.id, text: area.value })); } catch { /* locked */ } });
    area.addEventListener('change', () => store.commit('Edit text'));
    area.addEventListener('blur', () => store.commit('Edit text'));
    root.append(h('div.insp-head', h('div.ph', { html: icon('type', 20) }), h('div', h('b', 'Text'), h('small', `${fmtTime(t.start)} – ${fmtTime(t.start + t.duration)}`))));
    root.append(section('Words', area));
    const color = h('input', { type: 'color', value: (t.color || '#FFFFFF').slice(0, 7) });
    color.addEventListener('input', () => { try { store.live((pp) => ops.updateText(pp, { textId: t.id, color: color.value.toUpperCase() })); } catch { /* */ } });
    color.addEventListener('change', () => store.commit('Text color'));
    const bgOn = !!t.bg;
    const bgColor = h('input', { type: 'color', value: (t.bg || '#000000').slice(0, 7) });
    bgColor.addEventListener('change', () => ctx.edit('Text background', (pp) => ops.updateText(pp, { textId: t.id, bg: `${bgColor.value.toUpperCase()}CC` })));
    root.append(section('Style',
      select(Object.entries(TEXT_PRESETS).map(([k, v]) => ({ value: k, label: v.label })), t.preset, (v) => ctx.edit('Text style', (pp) => ops.updateText(pp, { textId: t.id, preset: v }))),
      h('div.field', h('div.field-top', h('span', 'Font')), select(FONTS.map((f) => ({ value: f, label: f })), t.font, (v) => ctx.edit('Font', (pp) => ops.updateText(pp, { textId: t.id, font: v })))),
      liveSlider({ label: 'Size', min: 0.02, max: 0.25, step: 0.005, value: t.size, format: (v) => `${Math.round(v * 1000) / 10}%` }, (pp, v) => ops.updateText(pp, { textId: t.id, size: v }), 'Text size'),
      h('div.field', h('div.field-top', h('span', 'Weight')), segmented([{ label: 'Light', value: 300 }, { label: 'Regular', value: 400 }, { label: 'Bold', value: 700 }, { label: 'Black', value: 900 }], t.weight, (v) => ctx.edit('Text weight', (pp) => ops.updateText(pp, { textId: t.id, weight: v })), 'small')),
      h('label.field.inline', h('span', 'Color'), color),
      toggle('Background box', bgOn, (v) => ctx.edit('Text background', (pp) => ops.updateText(pp, { textId: t.id, bg: v ? `${bgColor.value.toUpperCase()}CC` : null }))),
      bgOn ? h('label.field.inline', h('span', 'Box color'), bgColor) : null,
      liveSlider({ label: 'Outline', min: 0, max: 0.2, step: 0.01, value: t.stroke || 0, format: (v) => `${Math.round(v * 100)}` }, (pp, v) => ops.updateText(pp, { textId: t.id, stroke: v }), 'Text outline'),
      toggle('Drop shadow', !!t.shadow, (v) => ctx.edit('Text shadow', (pp) => ops.updateText(pp, { textId: t.id, shadow: v }))),
      toggle('ALL CAPS', !!t.uppercase, (v) => ctx.edit('Text caps', (pp) => ops.updateText(pp, { textId: t.id, uppercase: v }))),
    ));
    const posGrid = h('div.pos-grid');
    for (const y of [0.15, 0.5, 0.85]) for (const x of [0.15, 0.5, 0.85]) {
      const on = Math.abs(t.x - x) < 0.05 && Math.abs(t.y - y) < 0.05;
      posGrid.append(h(`button${on ? '.on' : ''}`, { title: 'Move here', on: { click: () => ctx.edit('Move text', (pp) => ops.updateText(pp, { textId: t.id, x, y, align: x < 0.3 ? 'left' : x > 0.7 ? 'right' : 'center' })) } }, h('i')));
    }
    root.append(section('Position',
      h('div.pos-wrap', posGrid, h('div.pos-sliders',
        liveSlider({ label: 'Left ↔ right', min: 0, max: 1, step: 0.005, value: t.x, format: (v) => `${Math.round(v * 100)}%` }, (pp, v) => ops.updateText(pp, { textId: t.id, x: v }), 'Move text'),
        liveSlider({ label: 'Top ↕ bottom', min: 0, max: 1, step: 0.005, value: t.y, format: (v) => `${Math.round(v * 100)}%` }, (pp, v) => ops.updateText(pp, { textId: t.id, y: v }), 'Move text'))),
      h('div.field', h('div.field-top', h('span', 'Align')), segmented([{ label: 'Left', value: 'left' }, { label: 'Center', value: 'center' }, { label: 'Right', value: 'right' }], t.align, (v) => ctx.edit('Align text', (pp) => ops.updateText(pp, { textId: t.id, align: v })), 'small')),
    ));
    root.append(section('Timing & animation',
      h('div.field', h('div.field-top', h('span', 'Animation')), segmented(TEXT_ANIMS.map((a) => ({ label: a.label, value: a.id })), t.anim, (v) => ctx.edit('Text animation', (pp) => ops.updateText(pp, { textId: t.id, anim: v })), 'small wrap')),
      liveSlider({ label: 'Duration', min: 0.5, max: Math.max(15, t.duration), step: 0.1, value: t.duration, format: (v) => `${v.toFixed(1)}s` }, (pp, v) => ops.updateText(pp, { textId: t.id, duration: v }), 'Text duration'),
      h('button.btn.small', { html: `${icon('clock', 14)}Start at playhead`, on: { click: () => ctx.edit('Move text', (pp) => ops.updateText(pp, { textId: t.id, start: store.playhead })) } }),
    ));
    root.append(h('div.row.actions', h('button.btn.small.danger', { html: `${icon('trash', 14)}Delete text`, on: { click: () => ctx.deleteSelection() } })));
    if (focusHint === 'text-edit') setTimeout(() => { area.focus(); area.select(); });
    focusHint = null;
  }

  function slowmoSection(c, m, p) {
    const sec = h('div.insp-section#insp-slowmo', h('div.section-title', 'Slow motion'));
    if (m.hasAudio && !c.muted) {
      sec.append(field('Sound', segmented([
        { label: 'Normal speed', value: 'normal', title: 'Plays at its real speed, then goes quiet' },
        { label: 'Muted', value: 'mute', title: 'Silent while slowed' },
        { label: 'Slowed', value: 'slow', title: 'Slows down with the video' },
      ], c.slowmoAudio, (v) => ctx.edit('Slow-motion sound', (pp) => ops.updateClip(pp, { clipId: c.id, slowmoAudio: v })), 'small'),
      { normal: 'The sound plays at its real speed (it isn’t slowed down), then goes quiet until the slow motion ends.', mute: 'No sound while this part is slowed.', slow: 'The sound slows down with the picture.' }[c.slowmoAudio]));
    }
    const needed = slowmoSmoothing({ ...c, smooth: 'blend' }, m, p.settings.fps);
    if (!needed) {
      sec.append(h('small.hint', `Filmed at ${m.fps} fps — there are enough real frames for perfectly smooth slow motion.`));
      return sec;
    }
    sec.append(field('Smoothness', segmented([
      { label: 'Motion blur', value: 'blend', title: 'Blends frames together — smooth and instant' },
      { label: 'Optical flow', value: 'flow', title: 'Creates new in-between frames — smoothest, slower export' },
      { label: 'Off', value: 'off', title: 'Holds each frame (can look choppy)' },
    ], c.smooth, (v) => ctx.edit('Slow-motion smoothness', (pp) => ops.updateClip(pp, { clipId: c.id, smooth: v })), 'small'),
    {
      blend: 'Blends each frame into the next for smooth, soft motion. No extra export time.',
      flow: `Creates brand-new in-between frames for the smoothest result. The preview shows motion blur; the export takes ${flowCost(c, p)} longer for this clip.`,
      off: 'Each frame is held longer, so movement can look choppy.',
    }[c.smooth]));
    return sec;
  }

  // ------------------------------------------------------------------ audio
  function audioProps(a) {
    const m = store.project.media[a.mediaId] || {};
    const len = a.out - a.in;
    root.append(h('div.insp-head', h('div.ph.audio', { html: icon('music', 20) }), h('div', h('b', m.credit?.title || m.name || 'Audio'), h('small', `${m.credit ? `${m.credit.artist} · ` : a.fromClip ? 'Sound from a video clip · ' : ''}${fmtTime(a.start)} – ${fmtTime(a.start + len)}`))));
    if (m.credit) {
      const cr = m.credit;
      root.append(section('Music credit',
        h('div.credit-box',
          h('span.license-badge' + (cr.commercial ? '.ok' : '.nc'), cr.commercial ? `${cr.license} · OK for monetized videos` : `${cr.license} · not for monetized videos`),
          h('p', cr.attribution)),
        h('div.row.wrap',
          h('button.btn.small', { html: `${icon('check', 14)}Copy credit`, on: { click: async () => { await navigator.clipboard.writeText(cr.attribution); toast('Credit copied — paste it in your video description', 'success'); } } }),
          cr.page ? h('button.btn.small.ghost', { html: `${icon('external', 14)}Track page`, on: { click: () => ctx.openExternal?.(cr.page) } }) : null),
        h('small.hint', 'The license asks you to credit the artist. Emberline also saves these credits next to every export.')));
    }
    root.append(section('Sound',
      toggle('Mute', a.muted, (v) => ctx.edit('Mute audio', (pp) => ops.updateAudio(pp, { audioId: a.id, muted: v }))),
      liveSlider({ label: 'Volume', min: 0, max: 2, step: 0.01, value: a.volume, format: (v) => `${Math.round(v * 100)}%` }, (pp, v) => ops.updateAudio(pp, { audioId: a.id, volume: v }), 'Music volume'),
      a.fromClip ? null : toggle('Lower under speech (auto-duck)', a.duck, (v) => ctx.edit('Auto-duck', (pp) => ops.updateAudio(pp, { audioId: a.id, duck: v })), 'Music gets quieter whenever someone talks'),
    ));
    root.append(section('Fades',
      liveSlider({ label: 'Fade in', min: 0, max: Math.min(10, len / 2), step: 0.1, value: a.fadeIn, format: (v) => `${v.toFixed(1)}s` }, (pp, v) => ops.updateAudio(pp, { audioId: a.id, fadeIn: v }), 'Music fade in'),
      liveSlider({ label: 'Fade out', min: 0, max: Math.min(10, len / 2), step: 0.1, value: a.fadeOut, format: (v) => `${v.toFixed(1)}s` }, (pp, v) => ops.updateAudio(pp, { audioId: a.id, fadeOut: v }), 'Music fade out'),
    ));
    root.append(section('Timing',
      h('div.row.wrap',
        h('button.btn.small', { html: `${icon('clock', 14)}Start at playhead`, on: { click: () => ctx.edit('Move audio', (pp) => ops.updateAudio(pp, { audioId: a.id, start: store.playhead })) } }),
        h('button.btn.small', { html: `${icon('fit', 14)}Fit to video length`, on: { click: () => ctx.edit('Fit music', (pp) => { const end = store.layout.mainEnd; const mm = pp.media[a.mediaId]; ops.updateAudio(pp, { audioId: a.id, start: 0, in: 0, out: Math.min(mm.duration, Math.max(0.5, end)), fadeOut: Math.min(2, end / 4) }); }) } }))));
    root.append(h('div.row.actions', h('button.btn.small.danger', { html: `${icon('trash', 14)}Remove from timeline`, on: { click: () => ctx.deleteSelection() } })));
  }

  // ------------------------------------------------------------------ project
  function projectProps() {
    const p = store.project;
    const name = h('input.text-input', { value: p.name });
    name.addEventListener('change', () => ctx.edit('Rename project', (pp) => ops.setSettings(pp, { name: name.value })));
    const resKey = Object.entries(RESOLUTIONS).find(([, r]) => r.width === p.settings.width && r.height === p.settings.height)?.[0] || 'custom';
    const formats = h('div.format-grid');
    for (const [k, r] of Object.entries(RESOLUTIONS)) {
      const ar = r.width / r.height;
      formats.append(h(`button.format${k === resKey ? '.on' : ''}`, { title: r.label, on: { click: () => ctx.edit('Change format', (pp) => ops.setSettings(pp, { width: r.width, height: r.height })) } },
        h('i', { style: { width: `${ar >= 1 ? 30 : 30 * ar}px`, height: `${ar >= 1 ? 30 / ar : 30}px` } }),
        h('span', r.label.replace(/ \(.*\)/, '').replace(' Landscape', ''))));
    }
    const lay = store.layout;
    root.append(h('div.insp-head', h('div.ph', { html: icon('film', 20) }), h('div', h('b', 'Project'), h('small', `${lay.entries.length} clip${lay.entries.length === 1 ? '' : 's'} · ${fmtTime(lay.duration)} long`))));
    root.append(section('Name', name));
    root.append(section('Format', formats, h('small.hint', 'Clips are fitted inside the frame. Vertical is great for TikTok, Reels and Shorts.')));
    root.append(section('Frame rate', segmented([24, 25, 30, 50, 60].map((v) => ({ label: `${v}`, value: v })), p.settings.fps, (v) => ctx.edit('Frame rate', (pp) => ops.setSettings(pp, { fps: v })), 'small')));
    root.append(h('div.empty-hint', { html: `${icon('sparkles', 18)}<p>Select a clip, text or music on the timeline to change it here.</p>` }));
  }

  let raf = 0;
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); };
  store.on('selection', schedule);
  store.on('project', (kind) => { if (kind !== 'live') schedule(); });
  render();
}
