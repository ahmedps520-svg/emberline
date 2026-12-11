// Emberline — editor bootstrap: builds the window layout and wires every module together.
import { store } from './store.js';
import * as ops from '/shared/ops.js';
import { RESOLUTIONS, fmtTime, createProject } from '/shared/model.js';
import { h, icon, iconBtn, toast, modal, contextMenu, FLAME, fmtCredits, TOUCH } from './ui.js';
import { call, on, pathForFile } from './api.js';
import { ctx } from './ctx.js';
import { Player } from './preview.js';
import { initTimeline } from './timeline.js';
import { initMediaPanel, initTextPanel, initLooksPanel, initTransitionsPanel } from './panels.js';
import { initInspector } from './inspector.js';
import { initAssistant } from './chat.js';
import { initVfx } from './vfx.js';
import { initMusicPanel } from './music.js';
import { openExport } from './exportdlg.js';
import { openSettings } from './settings.js';
import { initTouch } from './touch.js';

const PANELS = [
  { id: 'media', label: 'Media', icon: 'film' },
  { id: 'music', label: 'Music', icon: 'music' },
  { id: 'text', label: 'Text', icon: 'type' },
  { id: 'looks', label: 'Looks', icon: 'palette' },
  { id: 'transitions', label: 'Transitions', icon: 'blend' },
  { id: 'vfx', label: 'AI Studio', icon: 'sparkles' },
];

// ====================================================================== layout

const app = document.getElementById('app');

// Top bar
const nameInput = h('input.project-name', { spellcheck: false, title: 'Rename project' });
const savedState = h('span.saved-state');
const credits = h('button.credits-pill', { title: 'Higgsfield credits — open AI Studio', on: { click: () => ctx.openPanel('vfx') } });
const topbar = h('header.topbar',
  h('div.brand', { html: `${FLAME}<b>Emberline</b>` }),
  h('div.file-btns',
    iconBtn('filePlus', 'New project', () => newProject()),
    iconBtn('open', 'Open project… (Ctrl+O)', (e) => openMenu(e)),
    iconBtn('save', 'Save (Ctrl+S)', () => save())),
  h('div.title-wrap', nameInput, savedState),
  h('div.grow'),
  credits,
  iconBtn('settings', 'Settings', () => openSettings()),
  h('button.export-btn', { title: 'Export video (Ctrl+E)', html: `${icon('download', 16)}<span>Export</span>`, on: { click: () => openExport() } }),
  h('div.wc-space'),
);

// Left rail + panels
const rail = h('nav.rail');
const panelHost = h('section.left-panel');
const panelEls = {};
const railBtn = (id, label, ic, onClick, cls = '') => h(`button.rail-btn${cls}`, { 'data-panel': id, title: label, on: { click: onClick } }, h('span', { html: icon(ic, 20) }), h('small', label), h('i.dot'));
// On smaller screens the assistant and clip settings get their own tabs (and on a phone, the timeline).
rail.append(
  railBtn('edit', 'Edit', 'scissors', () => ctx.showTimeline(), '.phone-only'),
  railBtn('assistant', 'Assistant', 'sparkles', () => ctx.showAssistant(true), '.compact-only'),
  railBtn('props', 'Clip', 'gauge', () => ctx.showProps(null, true), '.compact-only'),
);
for (const p of PANELS) {
  rail.append(railBtn(p.id, p.label, p.icon, () => ctx.openPanel(p.id)));
  panelEls[p.id] = h(`div.panel.panel-${p.id}`);
  panelHost.append(panelEls[p.id]);
}

// Preview stage
const canvas = h('canvas.gl');
const overlay = h('canvas.ov');
const frame = h('div.frame', canvas, overlay);
const stageStatus = h('div.stage-status');
const emptyStage = h('div.stage-empty',
  h('div.big-flame', { html: FLAME }),
  h('h2', 'Let\'s make something'),
  h('p', TOUCH ? 'Bring in videos, photos or music to start' : 'Drop videos, photos or music anywhere in this window — or'),
  h('div.row.center',
    h('button.btn.primary', { html: `${icon('upload', 16)}Import media`, on: { click: () => ctx.importFiles() } }),
    h('button.btn', { html: `${icon('sparkles', 16)}Generate a shot with AI`, on: { click: () => ctx.openVfx('generate') } })),
  h('small', 'Tip: after importing, try asking the assistant “cut the silences and add a cinematic look”.'),
);
const stage = h('div.stage', frame, stageStatus, emptyStage);

// Transport
const playBtn = h('button.play-btn', { title: 'Play / pause (Space)', html: icon('play', 22) });
const timeNow = h('span.t-now');
const timeTotal = h('span.t-total');
const volBtn = iconBtn('volume', 'Mute preview');
const volSlider = h('input.vol', { type: 'range', min: 0, max: 1, step: 0.01, value: 1, title: 'Preview volume' });
const transport = h('div.transport',
  h('div.t-left', h('div.tcode', timeNow, h('span.sep', '/'), timeTotal)),
  h('div.t-mid',
    iconBtn('skipBack', 'Go to start (Home)', () => ctx.seek(0)),
    iconBtn('chevL', 'Previous frame (←)', () => stepFrames(-1)),
    playBtn,
    iconBtn('chevR', 'Next frame (→)', () => stepFrames(1)),
    iconBtn('skipFwd', 'Go to end (End)', () => ctx.seek(store.duration))),
  h('div.t-right', volBtn, volSlider, iconBtn('maximize', 'Full screen preview', () => stage.requestFullscreen?.())),
);
const center = h('section.center', stage, transport);

// Right column: assistant / properties
const tabAssistant = h('button.rt-tab.on', { html: `${icon('sparkles', 15)}<span>Assistant</span><i class="dot"></i>`, on: { click: () => ctx.showAssistant() } });
const tabProps = h('button.rt-tab', { html: `${icon('settings', 15)}<span>Properties</span>`, on: { click: () => ctx.showProps() } });
const assistantEl = h('div.rt-pane.assistant');
const inspectorEl = h('div.rt-pane.inspector', { style: { display: 'none' } });
const right = h('aside.right', h('div.rt-tabs', tabAssistant, tabProps), assistantEl, inspectorEl);

// Timeline
const splitter = h('div.splitter', { title: 'Drag to resize the timeline' });
const timelineEl = h('section.timeline');

app.append(topbar, h('main.workspace', rail, panelHost, center, right), splitter, timelineEl);

// ====================================================================== player

const player = new Player(canvas, overlay);
ctx.player = player;
player.onTime = (t) => store.setPlayhead(t, 'player');
player.onState = (playing) => { playBtn.innerHTML = icon(playing ? 'pause' : 'play', 22); playBtn.classList.toggle('on', playing); if (playing) ctx.stopMusicPreview?.(); };
player.onStatus = (s) => { if (stageStatus.textContent !== s) { stageStatus.textContent = s; stageStatus.classList.toggle('show', !!s); } };

ctx.seek = (t) => {
  store.setPlayhead(t, 'seek');
  player.seek(store.playhead);
};
function stepFrames(n) {
  if (player.playing) player.pause();
  ctx.seek(Math.round((store.playhead + n / store.project.settings.fps) * 1000) / 1000);
}
playBtn.addEventListener('click', () => player.toggle());
volSlider.addEventListener('input', () => { player.setVolume(Number(volSlider.value), player.muted); });
volBtn.addEventListener('click', () => {
  player.setVolume(player.volume, !player.muted);
  volBtn.innerHTML = icon(player.muted ? 'mute' : 'volume');
});

function fitStage() {
  const r = stage.getBoundingClientRect();
  const { width: W, height: H } = store.project.settings;
  const pad = 16;
  const k = Math.min((r.width - pad * 2) / W, (r.height - pad * 2) / H);
  const cw = Math.max(2, Math.floor(W * k)), ch = Math.max(2, Math.floor(H * k));
  frame.style.width = `${cw}px`;
  frame.style.height = `${ch}px`;
  const dpr = devicePixelRatio || 1;
  const scale = Math.min(dpr, W / cw); // never render above the project resolution
  player.resize(cw * scale, ch * scale);
}
new ResizeObserver(fitStage).observe(stage);

function updateTime() {
  timeNow.textContent = fmtTime(store.playhead, true);
  timeTotal.textContent = fmtTime(store.duration, true);
}

// ====================================================================== editing helpers (ctx)

ctx.edit = (label, fn) => {
  try {
    return store.apply(label, fn);
  } catch (e) {
    toast(e.message, 'error', 5000);
    return null;
  }
};
ctx.undo = () => {
  if (store.locked) { toast(store.locked); return; }
  const l = store.undo();
  if (l) toast(`Undid: ${l}`, 'info', 1800);
};
ctx.redo = () => {
  if (store.locked) { toast(store.locked); return; }
  const l = store.redo();
  if (l) toast(`Redid: ${l}`, 'info', 1800);
};
ctx.split = () => {
  const r = ctx.edit('Split', (p) => ops.splitAt(p, { time: store.playhead }));
  if (r && !r.split) toast('Move the playhead over a clip to split it');
  else if (r?.rightId) store.select({ type: 'clip', id: r.rightId });
};
ctx.deleteSelection = () => {
  const s = store.selection;
  if (!s) { toast('Select something on the timeline first'); return; }
  if (s.type === 'clip') ctx.edit('Delete clip', (p) => ops.deleteClip(p, { clipId: s.id }));
  else if (s.type === 'text') ctx.edit('Delete text', (p) => ops.deleteText(p, { textId: s.id }));
  else if (s.type === 'audio') ctx.edit('Delete audio', (p) => ops.deleteAudio(p, { audioId: s.id }));
};
ctx.addText = (preset = 'title') => {
  const r = ctx.edit('Add text', (p) => ops.addText(p, { preset, start: Math.min(store.playhead, Math.max(0, store.duration - 0.5)) }));
  if (r) { store.select({ type: 'text', id: r.textId }); ctx.showProps('text-edit'); }
};

/** Snaps the project format to the first clip's shape (vertical phone video → vertical project). */
function matchFormat(p, m) {
  if (!m.width || !m.height) return;
  // Same shape as the footage, and the size closest to it (720p clip → 720p project, 4K → 4K).
  const ar = m.width / m.height;
  const px = m.width * m.height;
  const score = (r) => Math.abs(Math.log((r.width / r.height) / ar)) * 100 + Math.abs(Math.log((r.width * r.height) / px));
  const best = Object.values(RESOLUTIONS).reduce((a, b) => (score(b) < score(a) ? b : a));
  if (Math.abs(Math.log((best.width / best.height) / ar)) < 0.05) ops.setSettings(p, { width: best.width, height: best.height });
  if (m.fps) {
    const fps = [24, 25, 30, 50, 60].reduce((a, b) => (Math.abs(b - m.fps) < Math.abs(a - m.fps) ? b : a));
    ops.setSettings(p, { fps });
  }
}

function place(p, m, { atTime, track } = {}) {
  if (m.kind === 'audio' || track === 'audio') {
    return { audioId: ops.addAudio(p, { mediaId: m.id, start: atTime ?? (track === 'audio' ? store.playhead : 0), duck: m.kind === 'audio' }).audioId };
  }
  if (!p.main.length) matchFormat(p, m);
  return { clipId: ops.insertClip(p, { mediaId: m.id, atTime }).clipId };
}

ctx.placeMedia = (mediaId, opts = {}) => {
  const m = store.project.media[mediaId];
  if (!m) return;
  if (m.missing) { toast(`"${m.name}" is missing — ${TOUCH ? 'press and hold' : 'right-click'} it in Media to locate it`, 'error'); return; }
  const r = ctx.edit(m.kind === 'audio' || opts.track === 'audio' ? 'Add audio' : 'Add clip', (p) => place(p, m, opts));
  if (r?.clipId) store.select({ type: 'clip', id: r.clipId });
  if (r?.audioId) store.select({ type: 'audio', id: r.audioId });
};

ctx.detachAudio = (clipId) => {
  const r = ctx.edit('Separate audio', (p) => ops.detachAudio(p, { clipId }));
  if (!r) return;
  store.select({ type: 'audio', id: r.audioId });
  toast('The sound is now on its own on the audio track — speed changes won’t affect it', 'success', 4500);
};
ctx.openExternal = (url) => call('shell:external', url);

ctx.importFiles = async (paths = null, opts = {}) => {
  if (!paths) {
    paths = await call('dialog:openMedia');
    if (!paths.length) return [];
  }
  toast(`Importing ${paths.length} file${paths.length > 1 ? 's' : ''}…`, 'info', 1600);
  try {
    const list = await call('media:import', paths);
    const good = [];
    for (const m of list) {
      if (m.error) toast(`Couldn't import ${m.name}: ${m.error}`, 'error', 7000);
      else good.push(store.ingestMedia(m));
    }
    if (!good.length) return [];
    const autoPlace = opts.atTime != null || opts.track || opts.asMusic || !store.project.main.length;
    store.whenUnlocked(() => {
      const placed = ctx.edit(`Import ${good.length > 1 ? `${good.length} files` : good[0].name}`, (p) => {
        const res = [];
        let t = opts.atTime;
        for (const m of good) {
          ops.addMedia(p, m);
          if (!autoPlace) continue;
          if (opts.asMusic) { if (m.kind !== 'image' && (m.kind === 'audio' || m.hasAudio)) res.push(place(p, m, { track: 'audio', atTime: store.playhead })); continue; }
          if (opts.track !== 'audio' && m.kind === 'audio' && opts.atTime == null && !opts.track) { res.push(place(p, m, { atTime: 0 })); continue; }
          res.push(place(p, m, { atTime: t, track: opts.track }));
          if (t != null && m.kind !== 'audio' && opts.track !== 'audio') t = undefined; // later files follow in order
        }
        return res;
      });
      const last = placed?.at(-1);
      if (last?.clipId) store.select({ type: 'clip', id: last.clipId });
      toast(autoPlace ? `Added ${good.length} file${good.length > 1 ? 's' : ''} to your timeline` : `Added ${good.length} file${good.length > 1 ? 's' : ''} to Media`, 'success', 2500);
    });
    return good;
  } catch (e) {
    toast(`Import failed: ${e.message}`, 'error', 7000);
    return [];
  }
};

ctx.locateMedia = async (mediaId) => {
  const old = store.project.media[mediaId];
  if (!old) return;
  const m = await call('media:locate', { name: old.name });
  if (!m) return;
  const clean = store.ingestMedia(m);
  ctx.edit('Locate file', (p) => {
    p.media[clean.id] = { ...clean, prompt: old.prompt, source: old.source, transcript: old.transcript };
    for (const c of p.main) if (c.mediaId === mediaId) c.mediaId = clean.id;
    for (const a of p.audio) if (a.mediaId === mediaId) a.mediaId = clean.id;
    delete p.media[mediaId];
  });
};

// ====================================================================== panels & tabs

let currentPanel = null;
// Screen size. Wide: everything side by side. Compact (an upright iPad, a narrow window): the
// assistant and clip settings take the side panel's place, picked from the rail. Phone: preview
// on top, one of timeline / panel / assistant below, and the rail as a tab bar along the bottom.
const mqCompact = matchMedia('(max-width: 1199px)');
const mqPhone = matchMedia('(max-width: 699px), (max-height: 520px) and (pointer: coarse)');
let slot = 'panel'; // what fills the shared place on compact screens: 'panel' | 'right' | 'timeline'
function applyLayout() {
  const phone = mqPhone.matches;
  const compact = phone || mqCompact.matches;
  document.body.classList.toggle('compact', compact);
  document.body.classList.toggle('phone', phone);
  document.body.classList.toggle('landscape', phone && innerWidth > innerHeight);
  if (!phone && slot === 'timeline') slot = 'panel';
  document.body.dataset.slot = slot;
  const rightTab = assistantEl.style.display === 'none' ? 'props' : 'assistant';
  const active = !compact ? currentPanel : slot === 'right' ? rightTab : slot === 'timeline' ? 'edit' : currentPanel;
  rail.querySelectorAll('.rail-btn').forEach((b) => b.classList.toggle('on', b.dataset.panel === active));
  if (compact && slot === 'right' && rightTab === 'assistant') rail.querySelector('[data-panel="assistant"]').classList.remove('unread');
}
function showSlot(s) { slot = s; applyLayout(); }
mqCompact.addEventListener('change', applyLayout);
mqPhone.addEventListener('change', () => { if (mqPhone.matches) slot = 'timeline'; applyLayout(); });
addEventListener('resize', applyLayout);

ctx.openPanel = (id) => {
  if (!panelEls[id]) return;
  currentPanel = id;
  for (const [k, el] of Object.entries(panelEls)) el.classList.toggle('on', k === id);
  showSlot('panel');
  ctx.onPanelShown?.(id);
  if (id === 'vfx') ctx.onVfxShown?.();
  if (id === 'music') ctx.onMusicShown?.();
};
ctx.showTimeline = () => showSlot('timeline');
/** reveal: also bring it into view on smaller screens (a tap on its tab, a chat card…). */
ctx.showAssistant = (reveal = false) => {
  assistantEl.style.display = '';
  inspectorEl.style.display = 'none';
  tabAssistant.classList.add('on');
  tabAssistant.classList.remove('unread');
  tabProps.classList.remove('on');
  if (reveal || slot === 'right') showSlot('right');
};
/**
 * Clip settings for the selection. On a phone a plain selection stays on the timeline (the Clip
 * tab lights up); asking for a section (e.g. editing a text) opens it.
 */
ctx.showProps = (section, reveal = false) => {
  assistantEl.style.display = 'none';
  inspectorEl.style.display = '';
  tabProps.classList.add('on');
  tabAssistant.classList.remove('on');
  if (section) ctx.inspectorFocus?.(section);
  if (reveal || section || (mqCompact.matches && !mqPhone.matches) || slot === 'right') showSlot('right');
  else applyLayout();
};
ctx.markAssistantUnread = () => {
  if (assistantEl.style.display === 'none') tabAssistant.classList.add('unread');
  if (mqCompact.matches || mqPhone.matches) {
    const seen = slot === 'right' && assistantEl.style.display !== 'none';
    if (!seen) rail.querySelector('[data-panel="assistant"]').classList.add('unread');
  }
};
ctx.setCredits = (s) => {
  if (s?.connected && s.credits != null) {
    credits.innerHTML = `${icon('coins', 15)}<b>${fmtCredits(s.credits)}</b><span>credits</span>`;
    credits.style.display = '';
  } else if (s?.connected) {
    credits.innerHTML = `${icon('sparkles', 15)}<span>Higgsfield</span>`;
    credits.style.display = '';
  } else {
    credits.innerHTML = `${icon('link', 15)}<span>Connect Higgsfield</span>`;
    credits.style.display = '';
  }
};

// ====================================================================== projects: save / open / new / autosave

function refreshTitle() {
  if (document.activeElement !== nameInput) nameInput.value = store.project.name;
  savedState.textContent = store.dirty ? (store.file ? 'Saving…' : 'Not saved yet') : (store.file ? 'Saved' : '');
  savedState.classList.toggle('dirty', store.dirty);
  document.title = `${store.dirty ? '• ' : ''}${store.project.name} — Emberline`;
}
nameInput.addEventListener('change', () => {
  const v = nameInput.value.trim();
  if (v && v !== store.project.name) ctx.edit('Rename project', (p) => ops.setSettings(p, { name: v }));
  else nameInput.value = store.project.name;
});
nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameInput.blur(); });

async function save(as = false) {
  if (store.locked) { toast(store.locked); return false; }
  let file = store.file;
  if (!file || as) {
    file = await call('dialog:saveProject', store.project.name);
    if (!file) return false;
    // The project takes the name you gave the file (so the two stay in step).
    const name = file.split(/[\\/]/).pop().replace(/\.ember$/i, '').trim();
    if (name && name !== store.project.name) ctx.edit('Rename project', (p) => ops.setSettings(p, { name }));
  }
  try {
    await call('project:save', { project: store.project, file });
    store.markSaved(file);
    toast('Project saved', 'success', 1800);
    autosaveNow();
    return true;
  } catch (e) {
    toast(`Couldn't save: ${e.message}`, 'error', 7000);
    return false;
  }
}
ctx.save = save;

/** Saves the current project first; asks only if that didn't work. Resolves true to continue. */
async function confirmDiscard(action) {
  await autosaveNow();
  const hasContent = store.project.main.length || Object.keys(store.project.media).length;
  if (!store.dirty || !hasContent) return Promise.resolve(true);
  return new Promise((resolve) => {
    modal({
      title: 'Save your project first?',
      body: h('p.muted-text', `"${store.project.name}" has changes that aren't saved to a project file. ${action}`),
      buttons: [
        { label: 'Cancel', value: 'cancel' },
        { label: 'Don\'t save', value: 'discard' },
        { label: 'Save', primary: true, value: 'save' },
      ],
      onClose: async (v) => {
        if (v === 'discard') resolve(true);
        else if (v === 'save') resolve(await save());
        else resolve(false);
      },
    });
  });
}

async function newProject() {
  if (store.locked) { toast(store.locked); return; }
  if (!(await confirmDiscard('Start a new one anyway?'))) return;
  player.pause();
  store.load(createProject());
  call('ai:reset', store.project.id).catch(() => {});
  toast('New project', 'info', 1500);
}

async function openProject(file) {
  if (store.locked) { toast(store.locked); return; }
  if (!(await confirmDiscard('Open another project anyway?'))) return;
  if (!file) file = await call('dialog:openProject');
  if (!file) return;
  try {
    const { project, file: f } = await call('project:open', file);
    player.pause();
    store.load(project, f);
    call('media:prepare', Object.values(project.media).filter((m) => !m.missing));
    const missing = Object.values(project.media).filter((m) => m.missing).length;
    toast(missing ? `Opened — ${missing} file${missing > 1 ? 's are' : ' is'} missing (see Media)` : `Opened ${project.name}`, missing ? 'error' : 'success', 4000);
  } catch (e) {
    toast(`Couldn't open that project: ${e.message}`, 'error', 7000);
  }
}

async function openMenu(e) {
  const r = e.currentTarget.getBoundingClientRect();
  const list = await call('project:list').catch(() => []);
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'now' : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`; };
  contextMenu(r.left, r.bottom + 6, [
    { label: 'New project', icon: 'plus', action: () => newProject() },
    ctx.appInfo.device === 'PC' ? { label: 'Open from file…', icon: 'open', hint: 'Ctrl+O', action: () => openProject() } : null,
    { label: 'Save a copy…', icon: 'save', hint: 'Ctrl+Shift+S', action: () => save(true) },
    list.length ? '-' : null,
    ...list.slice(0, 14).map((x) => ({ label: x.name, icon: 'film', hint: x.file === store.file ? 'open' : ago(x.modified), action: () => (x.file === store.file ? null : openProject(x.file)) })),
  ]);
}

let autosaveTimer = 0;
let autosaveFailed = false;
/** Saves the project into its file (the first save makes one in Emberline/Projects). */
function autosaveNow() {
  clearTimeout(autosaveTimer);
  const { version } = store;
  const id = store.project.id;
  return call('project:autosave', { project: store.project, file: store.file, dirty: store.dirty }).then((r) => {
    autosaveFailed = false;
    if (!r?.file || store.project.id !== id) return;
    if (store.version === version) store.markSaved(r.file);
    else store.file = r.file;
    refreshTitle();
  }).catch((e) => {
    if (!autosaveFailed) toast(`Couldn't save your project: ${e.message}`, 'error', 7000);
    autosaveFailed = true;
  });
}

// Changes made on your other devices show up here (when you have nothing unsaved).
setInterval(async () => {
  if (!store.file || store.dirty || store.locked || document.hidden) return;
  const file = store.file;
  const r = await call('project:poll', { file, dirty: store.dirty }).catch(() => null);
  if (!r || store.file !== file || store.dirty) return;
  player.pause();
  store.load(r.project, file);
  call('media:prepare', Object.values(r.project.media).filter((m) => !m.missing));
  toast(`Updated with changes from your ${r.by}`, 'info', 3500);
}, 4000);
on('project:conflict', ({ keptAs }) => toast(`This project was also changed on another device. That version is kept as "${keptAs}" in your projects.`, 'info', 9000));
on('secrets:changed', (s) => { ctx.secrets = s; ctx.refreshHiggsfield?.(); });
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(autosaveNow, 1500);
}

on('app:close-request', async () => {
  try { await call('ai:cancel'); } catch { /* */ }
  await autosaveNow();
  call('app:close');
});

// ====================================================================== events from the main process

on('media:update', ({ id, patch }) => {
  store.setRuntime(id, patch);
  if (patch.status === 'error' && store.project.media[id]) toast(`Preview problem with ${store.project.media[id].name}: ${patch.error || 'unknown error'}`, 'error', 6000);
});

on('hf:result', ({ job, media }) => {
  const clean = store.ingestMedia(media);
  const ins = job.insert || {};
  store.whenUnlocked(() => {
    const r = ctx.edit(`AI: ${job.label}`, (p) => {
      ops.addMedia(p, { ...clean, prompt: job.prompt || clean.prompt });
      if (ins.placement === 'replace_clip' && p.main.some((c) => c.id === ins.clipId)) {
        ops.replaceClipMedia(p, { clipId: ins.clipId, mediaId: clean.id, keepTiming: ['upscale', 'removebg'].includes(job.tool) });
        return { clipId: ins.clipId };
      }
      if (ins.placement === 'library') return {};
      if (clean.kind === 'audio') return place(p, clean, { track: 'audio' });
      return place(p, clean, { atTime: ins.placement === 'at_playhead' ? ins.atTime : undefined });
    });
    if (r?.clipId) store.select({ type: 'clip', id: r.clipId });
    toast(ins.placement === 'library' ? `${job.label} is ready — it's in your Media panel` : `${job.label} is ready and on your timeline`, 'success', 5000);
  });
});

// ====================================================================== keyboard

function typing(e) {
  const t = e.target;
  return t instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button', 'color'].includes(t.type)
    || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t?.isContentEditable;
}
document.addEventListener('keydown', (e) => {
  if (document.querySelector('.modal-back')) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (mod && k === 's') { e.preventDefault(); save(e.shiftKey); return; }
  if (mod && k === 'o') { e.preventDefault(); openProject(); return; }
  if (mod && k === 'e') { e.preventDefault(); openExport(); return; }
  if (mod && k === 'i') { e.preventDefault(); ctx.importFiles(); return; }
  if (mod && k === 'k') { e.preventDefault(); ctx.focusAssistant?.(); return; }
  // In a text box, keys type text — except undo/redo when the chat box is empty (right after sending).
  const emptyChat = e.target?.classList?.contains('chat-input') && !e.target.value;
  if (typing(e) && !(emptyChat && mod)) return;
  if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) ctx.redo(); else ctx.undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); ctx.redo(); return; }
  if (mod && k === 'b') { e.preventDefault(); ctx.split(); return; }
  if (mod) return;
  switch (e.key) {
    case ' ': e.preventDefault(); player.toggle(); break;
    case 's': case 'S': ctx.split(); break;
    case 't': case 'T': ctx.addText(); break;
    case 'Delete': case 'Backspace': e.preventDefault(); ctx.deleteSelection(); break;
    case 'ArrowLeft': e.preventDefault(); if (e.shiftKey) ctx.seek(store.playhead - 1); else stepFrames(-1); break;
    case 'ArrowRight': e.preventDefault(); if (e.shiftKey) ctx.seek(store.playhead + 1); else stepFrames(1); break;
    case 'Home': e.preventDefault(); ctx.seek(0); break;
    case 'End': e.preventDefault(); ctx.seek(store.duration); break;
    case 'Escape': store.select(null); break;
    case '+': case '=': timeline.zoomIn(); break;
    case '-': timeline.zoomOut(); break;
    default:
  }
});

// Dropping files anywhere in the window imports them (never let the window navigate to a file).
document.addEventListener('dragover', (e) => {
  e.preventDefault();
  if ([...e.dataTransfer.types].includes('Files')) { e.dataTransfer.dropEffect = 'copy'; document.body.classList.add('dropping'); }
});
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
document.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dropping');
  const files = [...(e.dataTransfer?.files || [])].map((f) => pathForFile(f)).filter(Boolean);
  if (files.length) ctx.importFiles(files);
});

// Timeline resize
splitter.addEventListener('pointerdown', (e) => {
  splitter.setPointerCapture(e.pointerId);
  const startY = e.clientY;
  const startH = timelineEl.getBoundingClientRect().height;
  const move = (ev) => {
    const hgt = Math.max(180, Math.min(innerHeight * 0.6, startH - (ev.clientY - startY)));
    document.documentElement.style.setProperty('--tl-h', `${hgt}px`);
  };
  const up = () => {
    splitter.removeEventListener('pointermove', move);
    localStorage.setItem('tl-h', getComputedStyle(document.documentElement).getPropertyValue('--tl-h'));
  };
  splitter.addEventListener('pointermove', move);
  splitter.addEventListener('pointerup', up, { once: true });
});
if (localStorage.getItem('tl-h')) document.documentElement.style.setProperty('--tl-h', localStorage.getItem('tl-h'));
else if (innerHeight > innerWidth && innerHeight > 900) document.documentElement.style.setProperty('--tl-h', `${Math.round(innerHeight * 0.36)}px`); // an upright iPad: more room for the timeline

// ====================================================================== modules

const timeline = initTimeline(timelineEl);
initMediaPanel(panelEls.media);
initMusicPanel(panelEls.music);
initTextPanel(panelEls.text);
initLooksPanel(panelEls.looks);
initTransitionsPanel(panelEls.transitions);
initVfx(panelEls.vfx);
initInspector(inspectorEl);
initAssistant(assistantEl);
ctx.openPanel('media');
if (mqPhone.matches) showSlot('timeline');
initTouch();

function refreshStage() {
  const empty = !store.project.main.length && !store.project.texts.length;
  emptyStage.style.display = empty ? '' : 'none';
  frame.style.visibility = empty ? 'hidden' : '';
}

store.on('project', (kind) => {
  player.invalidate();
  if (store.playhead > store.duration) ctx.seek(store.duration);
  updateTime();
  refreshTitle();
  refreshStage();
  if (kind !== 'live') scheduleAutosave();
});
store.on('loaded', () => { fitStage(); player.seek(0); refreshStage(); });
store.on('media', () => player.invalidate());
store.on('saved', refreshTitle);
store.on('playhead', (src) => { updateTime(); if (src !== 'player' && src !== 'seek') player.seek(store.playhead); });
let lastFormat = '';
store.on('project', () => {
  const f = `${store.project.settings.width}x${store.project.settings.height}`;
  if (f !== lastFormat) { lastFormat = f; fitStage(); }
});

// ====================================================================== start-up

/** First run on an iPhone/iPad: choose the shared iCloud folder, link to the PC, import. */
function welcomeDevice(st) {
  const device = ctx.appInfo.device;
  let paired = !!st.sync?.paired;
  const steps = h('div.welcome-steps');
  const step = (n, done, title, text, btn) => h(`div.wstep${done ? '.done' : ''}`, h('span.n', { html: done ? icon('check', 14) : String(n) }), h('div', h('b', title), h('p', text)), btn);
  const render = () => steps.replaceChildren(
    step(1, ctx.appInfo.synced, 'Choose your Emberline folder', 'In the window that opens, tap iCloud Drive, then the Emberline folder your PC made, then Open. Your projects and clips live there.',
      h('button.btn.small.primary', { html: `${icon('folder', 14)}Choose`, on: { click: async () => { if (await call('sync:chooseFolder')) location.reload(); } } })),
    step(2, paired, 'Link to your PC', 'On your PC open Settings → iPhone & iPad → Show pairing code, then scan it. Your Claude key and Higgsfield sign-in come over.',
      h('button.btn.small', { html: `${icon('key', 14)}Scan`, on: { click: async () => {
        try { const r = await call('sync:scanAndPair'); if (r) { paired = true; ctx.secrets = r.secrets; render(); toast('Linked to your PC', 'success'); } } catch (e) { toast(e.message, 'error', 7000); }
      } } })),
    step(3, false, 'Import a video', 'From Photos or Files — then just ask the assistant.',
      h('button.btn.small', { html: `${icon('upload', 14)}Import`, on: { click: () => { m.close(); ctx.importFiles(); } } })),
  );
  render();
  const m = modal({
    title: '', cls: 'welcome-modal',
    body: h('div.welcome-body', h('div.big-flame', { html: FLAME }), h('h1', 'Welcome to Emberline'), h('p.lead', `Your AI video editor on your ${device}. Projects, clips and keys stay in step with your PC through iCloud Drive.`), steps),
    buttons: [{ label: 'Start editing', primary: true, value: true }],
    onClose: () => call('settings:update', { onboarded: true }),
  });
}

function welcome() {
  const steps = h('div.welcome-steps',
    h('div.wstep', h('span.n', '1'), h('div', h('b', 'Add your Claude key'), h('p', 'Powers the AI assistant that edits for you.')),
      h('button.btn.small.primary', { html: `${icon('key', 14)}Add key`, on: { click: () => { m.close(); openSettings('claude'); } } })),
    h('div.wstep', h('span.n', '2'), h('div', h('b', 'Connect Higgsfield'), h('p', 'For AI shots, restyles and upscaling. Uses your plan credits — always with a price check first.')),
      h('button.btn.small', { html: `${icon('link', 14)}Connect`, on: { click: () => { m.close(); openSettings('higgsfield'); } } })),
    h('div.wstep', h('span.n', '3'), h('div', h('b', 'Import a video'), h('p', 'Drag files into the window, or click Import. Then just ask the assistant.')),
      h('button.btn.small', { html: `${icon('upload', 14)}Import`, on: { click: () => { m.close(); ctx.importFiles(); } } })),
  );
  const m = modal({
    title: '', cls: 'welcome-modal',
    body: h('div.welcome-body', h('div.big-flame', { html: FLAME }), h('h1', 'Welcome to Emberline'), h('p.lead', 'Your personal AI video editor. Everything runs on your PC — editing and exporting are free and unlimited.'), steps),
    buttons: [{ label: 'Start editing', primary: true, value: true }],
    onClose: () => call('settings:update', { onboarded: true }),
  });
}

async function boot() {
  try {
    const v = document.createElement('video');
    const hevc = v.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"') !== '' || v.canPlayType('video/mp4; codecs="hev1.1.6.L93.B0"') !== '';
    await call('app:playback', { hevc });
  } catch { /* defaults are fine */ }
  const [info, st, restored] = await Promise.all([call('app:info'), call('settings:get'), call('project:restore')]);
  Object.assign(ctx.appInfo, info);
  ctx.secrets = st.secrets;
  ctx.settings = st.settings;
  ctx.refreshCaptionsPanel?.();
  if (restored?.project && (restored.project.main.length || Object.keys(restored.project.media).length || restored.project.texts.length)) {
    store.load(restored.project, restored.file || null);
    if (restored.dirty) { store.dirty = true; }
    call('media:prepare', Object.values(restored.project.media).filter((m) => !m.missing));
  } else {
    store.load(store.project);
  }
  refreshTitle();
  refreshStage();
  updateTime();
  fitStage();
  if (!st.settings.onboarded) (info.device === 'PC' ? welcome() : welcomeDevice(st));
  else if (!st.secrets.claudeKey) toast('Add your Claude API key in Settings to use the assistant', 'info', 6000);
}

boot().catch((e) => {
  console.error(e);
  toast(`Start-up problem: ${e.message}`, 'error', 10000);
});

// Show unexpected errors instead of failing silently.
addEventListener('error', (e) => { if (e.message && !/ResizeObserver/.test(e.message)) toast(`Something went wrong: ${e.message}`, 'error', 6000); });
addEventListener('unhandledrejection', (e) => { const m = e.reason?.message || String(e.reason); if (!e.reason?.cancelled) toast(`Something went wrong: ${m}`, 'error', 6000); });

window.__ember = { store, ctx, ops, player }; // handy for debugging (F12)
