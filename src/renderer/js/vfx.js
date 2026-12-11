// AI Studio — Higgsfield generation and VFX. Every run is priced first and only starts
// after you confirm the exact credit cost in a dialog. Nothing runs on its own.
import { store } from './store.js';
import { entriesAt, sourceTime, fmtTime, r3 } from '/shared/model.js';
import { h, icon, toast, modal, select, toggle, segmented, esc, fmtCredits } from './ui.js';
import { call, on, mediaUrl } from './api.js';
import { ctx } from './ctx.js';

const EXCLUDE = new Set(['marketing_studio_video', 'ad_multiplier', 'ad_multiplier_v2', 'reframe', 'higgsfield_preset', 'image_background_remover', 'topaz_image', 'topaz_image_generative',
  'image_decompose', 'outpaint', 'flux_2_pro_outpaint', 'ms_image', 'marketing_studio_image', 'soul_cast', 'soul_location', '3d_jutsu_angles', 'recraft_v4_styles', 'ideogram_vector', 'ideogram_4_6_precise_edit']);
const roles = (m) => (m.medias || []).flatMap((x) => x.roles || []);
const modeOpts = (m) => (m.parameters || []).find((p) => p.name === 'mode')?.options || [];

const TOOLS = {
  generate: {
    label: 'Text → Video', icon: 'video', type: 'video', desc: 'Describe a shot and Higgsfield films it for you.',
    prompt: 'A slow aerial shot over misty mountains at sunrise, cinematic', mode: /^(t2v|text-to-video)$/,
    filter: (m) => roles(m).includes('start_image') || modeOpts(m).some((o) => /^(t2v|text-to-video)$/.test(o)),
    placements: ['append', 'at_playhead', 'library'],
  },
  animate: {
    label: 'Image → Video', icon: 'image', type: 'video', desc: 'Bring a frame from your video, or a photo, to life.',
    prompt: 'The camera slowly pushes in, gentle natural motion', mode: /omni_reference|image-to-video/, input: 'image', role: 'start_image',
    filter: (m) => roles(m).includes('start_image'), preferred: 'seedance_2_5',
    placements: ['at_playhead', 'append', 'library'],
  },
  image: {
    label: 'Text → Image', icon: 'palette', type: 'image', desc: 'Create a picture, background or title card.',
    prompt: 'A dreamy pastel sunset over the ocean, film photo', filter: (m) => roles(m).every((r) => /image|mask|video_references/.test(r)),
    placements: ['append', 'at_playhead', 'library'],
  },
  restyle: {
    label: 'Restyle clip', icon: 'wand', type: 'video', desc: 'Re-imagine a clip in a new style — anime, claymation, night time…',
    prompt: 'Turn this into a hand-drawn anime style, same motion and camera', mode: /video_edit|video-edit|^edit$/, input: 'clip', role: 'video_references',
    filter: (m) => (roles(m).includes('video_references') && modeOpts(m).some((o) => /video_edit|video-edit|^edit$/.test(o))) || ['flux_3_video_edit', 'kling_video_edit'].includes(m.id),
    preferred: 'seedance_2_5', placements: ['replace_clip', 'library'], maxSeconds: 15,
  },
  upscale: {
    label: 'Upscale', icon: 'expand', desc: 'Sharper, higher-resolution footage or photos (Topaz).', noPrompt: true, input: 'clipOrImage',
    fixed: { video: { model: 'topaz_video', role: 'video_references' }, image: { model: 'topaz_image', role: 'image_references' } },
    placements: ['replace_clip', 'library'], maxSeconds: 60,
  },
  removebg: {
    label: 'Remove background', icon: 'eraser', desc: 'Cut the subject out of a clip or photo.', noPrompt: true, input: 'clipOrImage',
    fixed: { video: { model: 'video_background_remover', role: 'video_references' }, image: { model: 'image_background_remover', role: 'image_references' } },
    placements: ['replace_clip', 'library'], maxSeconds: 30,
  },
};
const PLACEMENT_LABEL = { append: 'Add to the end of the timeline', at_playhead: 'Insert at the playhead', library: 'Only add to the Media library', replace_clip: 'Replace the clip on the timeline' };
const SHOW_PARAMS = new Set(['duration', 'resolution', 'quality', 'generate_audio', 'sound', 'genre', 'slow_motion', 'background', 'dynamic_range', 'mode']);
const PARAM_LABEL = { duration: 'Length (seconds)', resolution: 'Resolution', quality: 'Quality', generate_audio: 'Generate sound', sound: 'Sound', genre: 'Genre', slow_motion: 'Slow motion', background: 'Background', dynamic_range: 'Dynamic range', mode: 'Mode' };

export function initVfx(root) {
  let conn = null;
  let tool = 'generate';
  const models = {};
  const form = { prompt: '', model: null, params: {}, placement: null, clipId: null, mediaId: null, source: 'frame', frameFile: null, frameAt: null, factor: 2 };
  let jobs = [];
  let busy = false;

  const connBox = h('div.hf-conn');
  const toolGrid = h('div.tool-grid');
  const formBox = h('div.hf-form');
  const jobsBox = h('div.hf-jobs');
  root.append(
    h('div.panel-head', h('h3', { html: `AI Studio <span class="by">by Higgsfield</span>` })),
    h('div.panel-scroll', connBox, toolGrid, formBox, jobsBox),
  );
  for (const [k, t] of Object.entries(TOOLS)) {
    toolGrid.append(h(`button.tool${k === tool ? '.on' : ''}`, { 'data-tool': k, title: t.desc, on: { click: () => setTool(k) } }, h('span', { html: icon(t.icon, 18) }), h('b', t.label)));
  }

  // ------------------------------------------------------------------ connection
  async function refreshConn() {
    try { conn = await call('hf:status'); } catch (e) { conn = { connected: false, error: e.message }; }
    renderConn();
    ctx.setCredits?.(conn);
  }
  function renderConn() {
    connBox.replaceChildren();
    if (!conn) { connBox.append(h('div.busy-row', h('span.spinner'), h('span', 'Checking Higgsfield…'))); return; }
    if (conn.connected) {
      connBox.append(h('div.hf-ok',
        h('div', { html: `${icon('check', 15)}<b>Connected</b>${conn.plan ? `<span class="plan">${esc(String(conn.plan).toUpperCase())}</span>` : ''}` }),
        conn.credits != null ? h('div.credits', { html: `${icon('coins', 15)}<b>${fmtCredits(conn.credits)}</b> credits` }) : h('small', conn.note || ''),
        h('button.icon-btn', { title: 'Refresh balance', html: icon('refresh', 15), on: { click: refreshConn } })));
      return;
    }
    if (conn.mode === 'apikey') {
      connBox.append(h('div.hf-connect', h('p', 'Add your Higgsfield API key in Settings to generate.'),
        h('button.btn.small', { html: `${icon('settings', 14)}Open settings`, on: { click: () => ctx.openSettings('higgsfield') } })));
      return;
    }
    connBox.append(h('div.hf-connect',
      h('div.hf-logo', { html: icon('sparkles', 22) }),
      h('b', 'Connect your Higgsfield account'),
      h('p', 'Sign in once in your browser. Generations use your Higgsfield plan credits, and you always see the price before anything runs.'),
      conn.error ? h('small.err', conn.error) : null,
      h('button.btn.primary.wide', { html: `${icon('link', 15)}Connect Higgsfield`, on: { click: connect } })));
  }
  async function connect() {
    connBox.replaceChildren(h('div.busy-row', h('span.spinner'), h('span', 'Finish signing in in your browser… (this window updates by itself)')));
    try {
      conn = await call('hf:connect');
      toast('Higgsfield connected', 'success');
      models.video = models.image = null;
      renderForm();
    } catch (e) {
      conn = { connected: false, mode: 'account', error: e.message === 'cancelled' ? null : e.message };
    }
    renderConn();
    ctx.setCredits?.(conn);
  }
  ctx.refreshHiggsfield = refreshConn;

  // ------------------------------------------------------------------ models
  async function loadModels(type) {
    if (models[type]) return models[type];
    try { models[type] = await call('hf:models', type); } catch (e) { models[type] = []; toast(`Couldn't load Higgsfield models: ${e.message}`, 'error'); }
    return models[type];
  }

  function targetKind() {
    const t = TOOLS[tool];
    if (t.input !== 'clipOrImage') return t.type;
    if (form.mediaId) return store.project.media[form.mediaId]?.kind === 'image' ? 'image' : 'video';
    const c = store.project.main.find((x) => x.id === form.clipId);
    return store.project.media[c?.mediaId]?.kind === 'image' ? 'image' : 'video';
  }

  // ------------------------------------------------------------------ form
  function setTool(k, preset = {}) {
    tool = k;
    toolGrid.querySelectorAll('.tool').forEach((b) => b.classList.toggle('on', b.dataset.tool === k));
    const t = TOOLS[k];
    form.prompt = preset.prompt ?? '';
    form.model = null;
    form.params = {};
    form.placement = preset.placement || t.placements[0];
    const sel = store.selection?.type === 'clip' ? store.selection.id : null;
    form.clipId = preset.clipId || sel || entriesAt(store.layout, store.playhead)[0]?.clip.id || store.project.main[0]?.id || null;
    form.mediaId = preset.mediaId || null;
    form.source = preset.mediaId ? 'media' : 'frame';
    form.frameFile = null;
    form.frameAt = preset.frameAt ?? null;
    if (preset.duration) form.params.duration = preset.duration;
    if (preset.aspect_ratio) form.params.aspect_ratio = preset.aspect_ratio;
    renderForm();
  }

  function nearestAspect(options) {
    const target = store.project.settings.width / store.project.settings.height;
    let best = null, bd = Infinity;
    for (const o of options) {
      const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(o);
      if (!m) continue;
      const d = Math.abs(Math.log((Number(m[1]) / Number(m[2])) / target));
      if (d < bd) { bd = d; best = o; }
    }
    return best;
  }

  function currentModel(list) {
    const t = TOOLS[tool];
    if (t.fixed) return { id: t.fixed[targetKind()].model };
    return list.find((m) => m.id === form.model) || null;
  }

  let renderSeq = 0;
  async function renderForm() {
    const token = ++renderSeq;
    const t = TOOLS[tool];
    const kind = targetKind();
    const type = t.type || kind;
    let list = [];
    if (!t.fixed) {
      if (conn?.connected) {
        const all = await loadModels(type);
        list = all.filter((m) => !EXCLUDE.has(m.id) && t.filter(m));
        if (!list.length && all.length) list = all;
      }
      if (!form.model || !list.some((m) => m.id === form.model)) form.model = (list.find((m) => m.id === t.preferred) || list[0])?.id || null;
    }
    if (token !== renderSeq) return; // a newer render took over
    formBox.replaceChildren(h('p.tool-desc', t.desc));
    const model = currentModel(list);

    // Source picker
    if (t.input === 'image') formBox.append(imageSource());
    if (t.input === 'clip' || t.input === 'clipOrImage') formBox.append(clipSource(t));

    // Prompt
    if (!t.noPrompt) {
      const ta = h('textarea.prompt', { rows: 3, placeholder: t.prompt, spellcheck: true });
      ta.value = form.prompt;
      ta.addEventListener('input', () => { form.prompt = ta.value; });
      formBox.append(h('div.field', h('div.field-top', h('span', tool === 'restyle' ? 'Describe the new style' : 'Describe what you want')), ta));
    }

    // Model + parameters
    if (!t.fixed && list.length) {
      formBox.append(h('div.field', h('div.field-top', h('span', 'Model')),
        select(list.map((m, i) => ({ value: m.id, label: `${m.name}${i === 0 && !t.preferred ? ' (recommended)' : m.id === t.preferred ? ' (recommended)' : ''}` })), form.model, (v) => { form.model = v; form.params = {}; renderForm(); })));
      const info = list.find((m) => m.id === form.model);
      if (info?.description) formBox.append(h('small.hint', info.description));
    }
    if (model) formBox.append(paramsUI(list.find((m) => m.id === model.id) || model, t));

    // Placement
    formBox.append(h('div.field', h('div.field-top', h('span', 'When it\'s ready')),
      select(t.placements.map((p) => ({ value: p, label: PLACEMENT_LABEL[p] })), form.placement, (v) => { form.placement = v; })));

    const go = h('button.btn.primary.wide.go', { html: `${icon('coins', 16)}Check price`, disabled: busy, on: { click: checkPrice } });
    if (!conn?.connected) { go.disabled = true; go.title = 'Connect Higgsfield first'; }
    formBox.append(go, h('small.hint.center', 'You\'ll see the exact credit cost and confirm before anything is generated.'));
  }

  function paramsUI(model, t) {
    const wrap = h('div.params');
    const params = model.parameters || [];
    const toolMode = t.mode ? modeOpts(model).find((o) => t.mode.test(o)) : null;
    if (toolMode) form.params.mode = toolMode;
    if (!t.noPrompt && t.input !== 'clip' && model.aspect_ratios?.length) {
      const opts = model.aspect_ratios;
      if (!form.params.aspect_ratio || !opts.includes(form.params.aspect_ratio)) form.params.aspect_ratio = t.input === 'image' && opts.includes('auto') ? 'auto' : nearestAspect(opts) || opts[0];
      wrap.append(h('div.field', h('div.field-top', h('span', 'Shape')), segmented(opts.map((o) => ({ label: o === 'auto' ? 'Auto' : o, value: o })), form.params.aspect_ratio, (v) => { form.params.aspect_ratio = v; }, 'small wrap')));
    }
    if (t.type === 'video' && t.input !== 'clip') {
      if (Array.isArray(model.durations) && model.durations.length && !params.some((p) => p.name === 'duration')) {
        if (!model.durations.includes(form.params.duration)) form.params.duration = model.durations[0];
        wrap.append(h('div.field', h('div.field-top', h('span', 'Length')), segmented(model.durations.map((d) => ({ label: `${d}s`, value: d })), form.params.duration, (v) => { form.params.duration = v; }, 'small')));
      } else if (model.duration_range && !params.some((p) => p.name === 'duration')) {
        const { min, max } = model.duration_range;
        form.params.duration = Math.min(max, Math.max(min, form.params.duration || 5));
        wrap.append(numberField('Length (seconds)', min, max, form.params.duration, (v) => { form.params.duration = v; }));
      }
    }
    for (const p of params) {
      if (!SHOW_PARAMS.has(p.name)) continue;
      if (p.name === 'mode' && toolMode) continue;
      if (p.name === 'duration' && (t.input === 'clip' || t.noPrompt)) continue;
      const label = PARAM_LABEL[p.name] || p.name;
      if (p.options?.length) {
        if (!p.options.includes(form.params[p.name])) form.params[p.name] = p.default ?? p.options[0];
        if (form.params[p.name] == null) continue;
        wrap.append(h('div.field', h('div.field-top', h('span', label)), select(p.options.map((o) => ({ value: o, label: String(o) })), form.params[p.name], (v) => { form.params[p.name] = Number.isFinite(Number(v)) && typeof p.options[0] === 'number' ? Number(v) : v; })));
      } else if (p.type === 'bool') {
        if (form.params[p.name] == null) form.params[p.name] = p.default ?? false;
        wrap.append(toggle(label, !!form.params[p.name], (v) => { form.params[p.name] = v; }));
      } else if (p.type === 'number' && p.min != null && p.max != null) {
        if (form.params[p.name] == null) form.params[p.name] = p.default ?? p.min;
        wrap.append(numberField(label, p.min, p.max, form.params[p.name], (v) => { form.params[p.name] = v; }));
      }
    }
    if (tool === 'upscale' && targetKind() === 'image') {
      wrap.append(h('div.field', h('div.field-top', h('span', 'Enlarge')), segmented([{ label: '2×', value: 2 }, { label: '4×', value: 4 }], form.factor, (v) => { form.factor = v; }, 'small')));
    }
    return wrap;
  }

  function numberField(label, min, max, value, onChange) {
    const out = h('span.val', `${value}`);
    const input = h('input', { type: 'range', min, max, step: 1, value });
    input.style.setProperty('--p', `${((value - min) / (max - min || 1)) * 100}%`);
    input.addEventListener('input', () => { out.textContent = input.value; input.style.setProperty('--p', `${((input.value - min) / (max - min || 1)) * 100}%`); onChange(Number(input.value)); });
    return h('label.field.slider', h('div.field-top', h('span', label), out), input);
  }

  function clipOptions() {
    return store.layout.entries.map((e) => ({ value: e.clip.id, label: `#${e.index + 1} ${store.project.media[e.clip.mediaId]?.name || 'Clip'} (${fmtTime(e.start)}–${fmtTime(e.end)})` }));
  }

  function clipSource(t) {
    const wrap = h('div.field');
    const imgs = Object.values(store.project.media).filter((m) => m.kind === 'image');
    const opts = clipOptions();
    if (t.input === 'clipOrImage') imgs.forEach((m) => opts.push({ value: `media:${m.id}`, label: `Photo: ${m.name}` }));
    if (!opts.length) { wrap.append(h('p.warn-text', 'Add a clip to the timeline first.')); return wrap; }
    const cur = form.mediaId ? `media:${form.mediaId}` : form.clipId;
    if (!opts.some((o) => o.value === cur)) form.clipId = opts[0].value.startsWith('media:') ? null : opts[0].value;
    wrap.append(h('div.field-top', h('span', t.input === 'clip' ? 'Clip to restyle' : 'Clip or photo')),
      select(opts, form.mediaId ? `media:${form.mediaId}` : form.clipId, (v) => {
        if (v.startsWith('media:')) { form.mediaId = v.slice(6); form.clipId = null; } else { form.clipId = v; form.mediaId = null; }
        form.params = {};
        renderForm();
      }));
    const c = store.project.main.find((x) => x.id === form.clipId);
    if (c && !form.mediaId) {
      const len = c.out - c.in;
      const max = t.maxSeconds || 30;
      wrap.append(h('small.hint', len > max ? `Uses the first ${max}s of this clip (${fmtTime(c.in)}–${fmtTime(c.in + max)} of the source).` : `Uses the whole clip (${r3(len)}s of video).`));
    }
    return wrap;
  }

  function imageSource() {
    const wrap = h('div.field');
    const imgs = Object.values(store.project.media).filter((m) => m.kind === 'image');
    const opts = [{ label: 'Frame at playhead', value: 'frame' }];
    if (imgs.length) opts.push({ label: 'A photo', value: 'media' });
    wrap.append(h('div.field-top', h('span', 'Start from')), segmented(opts, form.source, (v) => { form.source = v; form.frameFile = null; renderForm(); }, 'small'));
    const preview = h('div.src-preview');
    if (form.source === 'media') {
      if (!form.mediaId || !imgs.some((m) => m.id === form.mediaId)) form.mediaId = imgs[0]?.id || null;
      wrap.append(select(imgs.map((m) => ({ value: m.id, label: m.name })), form.mediaId, (v) => { form.mediaId = v; renderForm(); }));
      const m = store.project.media[form.mediaId];
      if (m) preview.append(h('img', { src: mediaUrl(store.rt(m.id).thumb || m.path) }));
    } else {
      grabFrame().then((f) => { if (f) preview.replaceChildren(h('img', { src: mediaUrl(f) }), h('span', `Frame at ${fmtTime(form.frameAt)}`)); else preview.replaceChildren(h('span.warn-text', 'Move the playhead over a clip to use its frame.')); });
      preview.append(h('span.spinner'));
    }
    wrap.append(preview);
    return wrap;
  }

  async function grabFrame() {
    const t = form.frameAt ?? store.playhead;
    const e = entriesAt(store.layout, t).at(-1);
    if (!e) return null;
    const m = store.project.media[e.clip.mediaId];
    if (!m || m.missing) return null;
    if (m.kind === 'image') { form.frameFile = m.path; form.frameAt = t; return store.rt(m.id).thumb || m.path; }
    if (form.frameFile && form.frameAt === t) return form.frameFile;
    form.frameFile = await call('media:frame', { media: m, time: sourceTime(e, t) });
    form.frameAt = t;
    return form.frameFile;
  }

  // ------------------------------------------------------------------ price → confirm → generate
  async function buildRequest() {
    const t = TOOLS[tool];
    const kind = targetKind();
    const type = t.type || kind;
    const req = { type, tool, params: { ...form.params }, inputs: [], label: t.label, insert: { placement: form.placement, atTime: store.playhead } };
    if (t.fixed) req.model = t.fixed[kind].model;
    else req.model = form.model;
    if (!req.model) throw new Error('Pick a model first.');
    if (!t.noPrompt) {
      req.prompt = form.prompt.trim();
      if (!req.prompt) throw new Error('Describe what you want first.');
    }
    if (t.input === 'image') {
      if (form.source === 'media') {
        const m = store.project.media[form.mediaId];
        if (!m) throw new Error('Pick a photo first.');
        req.inputs.push({ role: t.role, file: m.path });
      } else {
        await grabFrame();
        if (!form.frameFile) throw new Error('Move the playhead over a clip so there is a frame to animate.');
        req.inputs.push({ role: t.role, file: form.frameFile });
      }
    }
    if (t.input === 'clip' || t.input === 'clipOrImage') {
      const role = t.fixed ? t.fixed[kind].role : t.role;
      if (form.mediaId) {
        const m = store.project.media[form.mediaId];
        req.inputs.push({ role, file: m.path });
        req.insert.placement = 'library';
        if (tool === 'upscale') Object.assign(req.params, { output_width: Math.min(8192, m.width * form.factor), output_height: Math.min(8192, m.height * form.factor) });
      } else {
        const c = store.project.main.find((x) => x.id === form.clipId);
        if (!c) throw new Error('Pick a clip first.');
        const m = store.project.media[c.mediaId];
        req.insert.clipId = c.id;
        if (m.kind === 'image') {
          req.inputs.push({ role, file: m.path });
          if (tool === 'upscale') Object.assign(req.params, { output_width: Math.min(8192, m.width * form.factor), output_height: Math.min(8192, m.height * form.factor) });
        } else {
          const len = Math.min(c.out - c.in, t.maxSeconds || 30);
          const seg = await call('media:segment', { media: m, in: c.in, out: c.in + len });
          req.inputs.push({ role, file: seg });
        }
      }
    }
    return req;
  }

  async function checkPrice() {
    if (busy) return;
    busy = true;
    const go = formBox.querySelector('.go');
    if (go) { go.disabled = true; go.innerHTML = '<span class="spinner"></span>Getting price…'; }
    try {
      const req = await buildRequest();
      const q = await call('hf:quote', req);
      busy = false;
      renderForm();
      confirmGeneration(req, q);
    } catch (e) {
      busy = false;
      renderForm();
      toast(e.message, 'error', 7000);
    }
  }

  function confirmGeneration(req, q) {
    const afford = q.credits == null || q.balance == null || q.balance >= q.credits;
    const rows = h('div.quote-rows');
    const row = (k, v) => rows.append(h('div.qrow', h('span', k), h('b', v)));
    row('Model', q.model || req.model);
    if (req.prompt) row('Prompt', req.prompt.length > 90 ? `${req.prompt.slice(0, 90)}…` : req.prompt);
    const extras = Object.entries(req.params).filter(([k]) => !['output_width', 'output_height'].includes(k)).map(([k, v]) => `${PARAM_LABEL[k] || k.replace(/_/g, ' ')}: ${v}`).join(' · ');
    if (extras) row('Settings', extras);
    row('Result', PLACEMENT_LABEL[req.insert.placement]);
    let ack = q.mode === 'apikey' ? false : true;
    const body = h('div.quote',
      q.credits != null
        ? h('div.quote-price', { html: `${icon('coins', 26)}<div><b>${fmtCredits(q.credits)}</b><span>Higgsfield credits</span></div>` })
        : h('div.quote-price.unknown', { html: `${icon('alert', 24)}<div><b>Price not available in advance</b><span>${esc(q.note || '')}</span></div>` }),
      q.balance != null ? h('div.balance', { html: `Your balance: <b>${fmtCredits(q.balance)}</b> → <b>${fmtCredits(q.balance - (q.credits || 0))}</b> after this` }) : null,
      !afford ? h('p.warn-text', 'You don\'t have enough credits for this. Top up on higgsfield.ai first.') : null,
      rows,
      q.mode === 'apikey' ? toggle('I understand this is billed in US dollars to my Higgsfield API balance', false, (v) => { ack = v; genBtn.disabled = !v || !afford; }) : null,
      h('small.hint', 'Nothing has been charged yet. The price is locked for 15 minutes.'),
    );
    let genBtn;
    const m = modal({
      title: 'Confirm AI generation', body, cls: 'quote-modal',
      buttons: [
        { label: 'Cancel', value: false },
        {
          html: `${icon('sparkles', 15)}${q.credits != null ? `Generate for ${fmtCredits(q.credits)} credits` : 'Generate'}`, primary: true,
          onClick: async (close, btn) => {
            btn.disabled = true;
            try {
              await call('hf:generate', { quoteId: q.quoteId, confirmed: true });
              close(true);
              toast('Generating… you can keep editing. It appears in your project when ready.', 'success', 5000);
            } catch (e) { btn.disabled = false; toast(e.message, 'error', 7000); }
          },
        },
      ],
    });
    genBtn = m.box.querySelector('.modal-foot .primary');
    genBtn.disabled = !ack || !afford;
  }

  // ------------------------------------------------------------------ jobs
  function renderJobs() {
    jobsBox.replaceChildren();
    if (!jobs.length) return;
    jobsBox.append(h('div.section-title', 'Generations'));
    for (const j of jobs.slice(0, 12)) {
      const secs = Math.round(((j.finishedAt || Date.now()) - j.createdAt) / 1000);
      const status = { submitting: 'Starting…', generating: `Generating… ${secs}s`, downloading: 'Downloading…', done: 'Ready', failed: 'Failed' }[j.status] || j.status;
      jobsBox.append(h(`div.job.${j.status}`,
        h('div.job-top', { html: `${j.status === 'done' ? icon('check', 14) : j.status === 'failed' ? icon('alert', 14) : '<span class="spinner"></span>'}<b>${esc(j.label)}</b><span>${esc(status)}</span>` }),
        j.prompt ? h('p', j.prompt) : null,
        j.error ? h('small.err', j.error) : null,
        h('div.job-foot', j.credits != null ? h('span', { html: `${icon('coins', 12)}${fmtCredits(j.credits)}` }) : h('span'),
          j.files?.[0] ? h('button.link', { on: { click: () => call('shell:reveal', j.files[0]) } }, 'Show file') : null)));
    }
  }
  on('hf:job', (j) => {
    const i = jobs.findIndex((x) => x.id === j.id);
    if ((j.status === 'done' || j.status === 'failed') && !j.finishedAt) j.finishedAt = Date.now();
    if (i >= 0) jobs[i] = { ...jobs[i], ...j }; else jobs.unshift(j);
    renderJobs();
    if (j.status === 'done' || j.status === 'failed') refreshConn();
    if (j.status === 'failed') toast(`AI generation failed: ${j.error}`, 'error', 8000);
  });
  setInterval(() => { if (jobs.some((j) => j.status === 'generating') && root.offsetParent) renderJobs(); }, 1000);

  // ------------------------------------------------------------------ entry points
  ctx.openVfx = (k, preset = {}) => { ctx.openPanel('vfx'); setTool(k, preset); };
  ctx.vfxFromProposal = (pr) => {
    const k = pr.kind === 'image_to_video' ? 'animate' : pr.kind === 'text_to_image' ? 'image' : 'generate';
    const placement = pr.placement === 'replace_clip' ? 'at_playhead' : pr.placement || undefined;
    ctx.openPanel('vfx');
    setTool(k, { prompt: pr.prompt, duration: pr.duration, aspect_ratio: pr.aspect_ratio, frameAt: pr.source_time, placement: TOOLS[k].placements.includes(placement) ? placement : undefined });
    setTimeout(() => { if (conn?.connected) checkPrice(); }, 300);
  };
  ctx.onVfxShown = () => { refreshConn().then(() => renderForm()); };
  store.on('selection', () => { if (root.offsetParent && TOOLS[tool].input && TOOLS[tool].input !== 'image' && store.selection?.type === 'clip') { form.clipId = store.selection.id; form.mediaId = null; renderForm(); } });

  call('hf:jobs').then((list) => { jobs = list; renderJobs(); }).catch(() => {});
  setTool('generate');
  refreshConn().then(() => renderForm());
}
