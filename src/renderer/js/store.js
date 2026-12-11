// Editor state: the project, undo/redo history, selection, playhead and per-media
// runtime info (thumbnails, waveforms, preview proxies — regenerated, never saved).
import { createProject, normalizeProject, layout, deriveCaptions } from '/shared/model.js';

const RUNTIME_KEYS = ['thumb', 'strip', 'peaks', 'proxyPath', 'proxyProgress', 'status', 'error'];
const HISTORY_LIMIT = 150;

class Store {
  project = createProject();
  file = null;
  dirty = false;
  version = 0; // goes up with every change (so a save can tell if it's still current)
  selection = null; // { type: 'clip' | 'text' | 'audio', id }
  playhead = 0;
  history = [];
  future = [];
  runtime = new Map();
  locked = null; // reason string while the AI assistant is editing
  #listeners = new Map();
  #lay = null;
  #caps = null;
  #txn = null;
  #afterUnlock = [];

  on(evt, fn) {
    if (!this.#listeners.has(evt)) this.#listeners.set(evt, new Set());
    this.#listeners.get(evt).add(fn);
    return () => this.#listeners.get(evt).delete(fn);
  }
  emit(evt, data) {
    for (const fn of this.#listeners.get(evt) || []) {
      try { fn(data); } catch (e) { console.error(`listener ${evt}`, e); }
    }
  }

  get layout() { return (this.#lay ??= layout(this.project)); }
  get captions() { return (this.#caps ??= deriveCaptions(this.project, this.layout)); }
  get duration() { return this.layout.duration; }

  #changed(kind = 'edit') {
    this.#lay = null;
    this.#caps = null;
    if (kind !== 'load') { this.dirty = true; this.version++; }
    this.#validateSelection();
    this.emit('project', kind);
  }

  #validateSelection() {
    const s = this.selection;
    if (!s) return;
    const p = this.project;
    const exists = s.type === 'clip' ? p.main.some((c) => c.id === s.id)
      : s.type === 'text' ? p.texts.some((t) => t.id === s.id)
        : s.type === 'audio' ? p.audio.some((a) => a.id === s.id) : false;
    if (!exists) { this.selection = null; this.emit('selection'); }
  }

  #push(label, before) {
    this.history.push({ label, project: before });
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
    this.future = [];
    this.emit('history');
  }

  /** Runs an edit as one undo step. Throws (and changes nothing) if the edit fails. */
  apply(label, fn) {
    if (this.locked) throw new Error(this.locked);
    const before = structuredClone(this.project);
    let res;
    try { res = fn(this.project); } catch (e) { this.project = before; this.#changed(); throw e; }
    this.#push(label, before);
    this.#changed();
    return res;
  }

  /** Live edits (dragging, sliders): begin → live… → commit(label) as a single undo step. */
  begin() {
    if (this.locked) throw new Error(this.locked);
    if (!this.#txn) this.#txn = structuredClone(this.project);
  }
  live(fn) {
    if (!this.#txn) this.begin();
    fn(this.project);
    this.#changed('live');
  }
  showDraft(project) {
    if (!this.#txn) this.#txn = structuredClone(this.project);
    this.project = normalizeProject(project);
    this.#changed('live');
  }
  commit(label) {
    if (!this.#txn) return;
    const before = this.#txn;
    this.#txn = null;
    if (JSON.stringify(before) !== JSON.stringify(this.project)) this.#push(label, before);
    this.#changed();
  }
  rollback() {
    if (!this.#txn) return;
    this.project = this.#txn;
    this.#txn = null;
    this.#changed();
  }
  get inTransaction() { return !!this.#txn; }

  undo() {
    if (this.locked || !this.history.length) return null;
    const h = this.history.pop();
    this.future.push({ label: h.label, project: structuredClone(this.project) });
    this.project = h.project;
    this.#changed();
    this.emit('history');
    return h.label;
  }
  redo() {
    if (this.locked || !this.future.length) return null;
    const f = this.future.pop();
    this.history.push({ label: f.label, project: structuredClone(this.project) });
    this.project = f.project;
    this.#changed();
    this.emit('history');
    return f.label;
  }

  load(project, file = null) {
    this.project = normalizeProject(project);
    this.file = file;
    this.history = [];
    this.future = [];
    this.selection = null;
    this.playhead = 0;
    this.#txn = null;
    this.#changed('load');
    this.dirty = false;
    this.emit('history');
    this.emit('selection');
    this.emit('loaded');
  }

  markSaved(file) { this.file = file; this.dirty = false; this.emit('saved'); }

  select(sel) {
    const same = JSON.stringify(sel) === JSON.stringify(this.selection);
    this.selection = sel;
    if (!same) this.emit('selection');
  }

  setPlayhead(t, source = 'ui') {
    const d = this.duration;
    this.playhead = Math.max(0, Math.min(Number.isFinite(t) ? t : 0, Math.max(0, d)));
    this.emit('playhead', source);
  }

  lock(reason) { this.locked = reason; this.emit('lock'); }
  unlock() {
    this.locked = null;
    this.emit('lock');
    const fns = this.#afterUnlock.splice(0);
    for (const fn of fns) { try { fn(); } catch (e) { console.error(e); } }
  }
  whenUnlocked(fn) { if (this.locked) this.#afterUnlock.push(fn); else fn(); }

  /** Splits a media object from the main process into project fields + runtime fields. */
  ingestMedia(m) {
    const rt = {};
    const clean = {};
    for (const [k, v] of Object.entries(m)) (RUNTIME_KEYS.includes(k) ? rt : clean)[k] = v;
    this.setRuntime(m.id, rt);
    return clean;
  }
  rt(id) { return this.runtime.get(id) || {}; }
  setRuntime(id, patch) {
    const cur = this.runtime.get(id) || {};
    this.runtime.set(id, { ...cur, ...patch });
    this.emit('media', id);
  }

  /** The file the preview should play for a media item (a proxy when the original can't play). */
  playable(m) {
    if (!m || m.missing) return null;
    const rt = this.rt(m.id);
    if (rt.proxyPath) return rt.proxyPath;
    return m.needsProxy ? null : m.path;
  }
}

export const store = new Store();
