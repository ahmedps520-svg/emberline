// Emberline project model: the single source of truth for timeline math.
// Used by the renderer (UI + preview), by the exporter and by the AI assistant,
// so preview, AI edits and final export always agree.

export const PROJECT_VERSION = 1;
export const MIN_CLIP = 0.05; // seconds
export const DEFAULT_IMAGE_DURATION = 5;

export const uid = (prefix = 'id') =>
  `${prefix}_${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-3)}`;

export const r3 = (x) => Math.round(x * 1000) / 1000;
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export const RESOLUTIONS = {
  '1080p': { width: 1920, height: 1080, label: '1080p Landscape (16:9)' },
  '4k': { width: 3840, height: 2160, label: '4K Landscape (16:9)' },
  '720p': { width: 1280, height: 720, label: '720p Landscape (16:9)' },
  vertical: { width: 1080, height: 1920, label: 'Vertical 1080×1920 (9:16)' },
  square: { width: 1080, height: 1080, label: 'Square 1080×1080 (1:1)' },
  portrait45: { width: 1080, height: 1350, label: 'Portrait 1080×1350 (4:5)' },
};

export const TRANSITIONS = [
  { id: 'fade', label: 'Crossfade' },
  { id: 'fadeblack', label: 'Dip to black' },
  { id: 'fadewhite', label: 'Dip to white' },
  { id: 'wipeleft', label: 'Wipe left' },
  { id: 'wiperight', label: 'Wipe right' },
  { id: 'slideleft', label: 'Slide left' },
  { id: 'slideright', label: 'Slide right' },
  { id: 'circleopen', label: 'Circle open' },
  { id: 'zoomin', label: 'Zoom in' },
];
export const TRANSITION_IDS = TRANSITIONS.map((t) => t.id);

export function createProject(name = 'Untitled project') {
  return {
    version: PROJECT_VERSION,
    id: uid('prj'),
    name,
    settings: { width: 1920, height: 1080, fps: 30 },
    media: {},
    main: [],
    audio: [],
    texts: [],
    captions: { enabled: false, style: 'bold', position: 'bottom', maxWords: 5, uppercase: false, highlight: '#FFD23F' },
  };
}

/** Makes an older or partial project safe to use (fills defaults). */
export function normalizeProject(p) {
  const base = createProject(p?.name);
  const out = { ...base, ...p };
  out.settings = { ...base.settings, ...(p?.settings || {}) };
  out.captions = { ...base.captions, ...(p?.captions || {}) };
  out.media = p?.media || {};
  out.main = (p?.main || []).map(normalizeClip);
  out.audio = (p?.audio || []).map((a) => ({ volume: 1, fadeIn: 0, fadeOut: 0, muted: false, duck: false, ...a }));
  out.texts = (p?.texts || []).map((t) => ({ ...defaultText(), ...t }));
  return out;
}

export function normalizeClip(c) {
  return {
    speed: 1, volume: 1, muted: false, look: null, transition: null, fadeIn: 0, fadeOut: 0,
    slowmoAudio: 'normal', // sound in slow motion: 'normal' (real-time), 'mute' or 'slow' (slowed with the video)
    smooth: 'blend', // slow-motion smoothing: 'blend' (motion blur), 'flow' (optical flow, export) or 'off'
    ...c,
  };
}

export function defaultText() {
  return {
    id: uid('txt'), text: 'Your title', start: 0, duration: 3,
    preset: 'title', x: 0.5, y: 0.5, size: 0.085, color: '#FFFFFF',
    font: 'Segoe UI', weight: 800, italic: false, align: 'center',
    bg: null, stroke: 0, shadow: true, anim: 'fade', uppercase: false,
  };
}

/** Duration of a main-track clip on the timeline (after speed). */
export function clipDur(c) {
  const speed = c.speed > 0 ? c.speed : 1;
  return Math.max(0, (c.out - c.in) / speed);
}

/**
 * Lays out the magnetic main track. A transition on clip i overlaps it with
 * clip i-1 by `tIn` seconds. Never more than two clips overlap.
 */
export function layout(p) {
  const entries = [];
  let t = 0;
  let prevDur = 0;
  p.main.forEach((c, i) => {
    const dur = clipDur(c);
    let tIn = 0;
    if (i > 0 && c.transition && c.transition.type && c.transition.type !== 'none') {
      tIn = Math.max(0, Math.min(c.transition.duration ?? 0.5, dur * 0.5, prevDur * 0.5));
      tIn = r3(tIn);
    }
    const start = t - tIn;
    entries.push({ clip: c, index: i, start, end: start + dur, dur, tIn });
    t = start + dur;
    prevDur = dur;
  });
  const mainEnd = t;
  let duration = mainEnd;
  for (const a of p.audio) duration = Math.max(duration, a.start + Math.max(0, a.out - a.in));
  for (const x of p.texts) duration = Math.max(duration, x.start + x.duration);
  return { entries, mainEnd, duration };
}

/** Main-track entries visible at time t (0, 1, or 2 during a transition). */
export function entriesAt(lay, t) {
  const hits = [];
  for (const e of lay.entries) {
    if (t >= e.start && t < e.end) hits.push(e);
    if (e.start > t) break;
  }
  return hits;
}

/**
 * How a main-track clip's own sound plays (the preview and the export both use this):
 * 'stretch' follows the video speed (pitch kept), 'normal' plays in real time from the clip's
 * start (slow motion with normal-speed sound), 'none' is silent. len = timeline seconds it covers.
 */
export function clipSound(clip, dur) {
  const speed = clip.speed > 0 ? clip.speed : 1;
  if (speed > 0.999 || clip.slowmoAudio === 'slow') return { mode: 'stretch', len: dur };
  if (clip.slowmoAudio === 'mute') return { mode: 'none', len: 0 };
  return { mode: 'normal', len: Math.min(dur, clip.out - clip.in) };
}

/**
 * Slow motion needs in-between frames when the footage has fewer frames per second than the
 * slowed playback shows (30 fps at 0.5x in a 30 fps project needs 60). Footage filmed fast
 * enough (e.g. 120 fps) is already smooth. rate = source frames per second needed.
 */
export function slowmoSmoothing(clip, media, fps) {
  const speed = clip.speed > 0 ? clip.speed : 1;
  if (speed > 0.999 || media?.kind !== 'video' || clip.smooth === 'off') return null;
  const rate = fps / speed;
  if ((media.fps || 30) >= rate * 0.95) return null;
  return { mode: clip.smooth === 'flow' ? 'flow' : 'blend', rate: r3(rate) };
}

export function sourceTime(entry, t) {
  return entry.clip.in + (t - entry.start) * (entry.clip.speed || 1);
}

export function timelineTime(entry, s) {
  return entry.start + (s - entry.clip.in) / (entry.clip.speed || 1);
}

/** Fades for a main clip at timeline time t → 0..1 multiplier (fade to/from black). */
export function clipFadeAt(entry, t) {
  const c = entry.clip;
  const local = t - entry.start;
  let k = 1;
  if (c.fadeIn > 0) k = Math.min(k, clamp(local / c.fadeIn, 0, 1));
  if (c.fadeOut > 0) k = Math.min(k, clamp((entry.dur - local) / c.fadeOut, 0, 1));
  return k;
}

/** Builds caption lines on the timeline from media transcripts (always in sync with edits). */
export function deriveCaptions(p, lay = layout(p)) {
  const cap = p.captions || {};
  if (!cap.enabled) return [];
  const maxWords = clamp(Math.round(cap.maxWords || 5), 1, 12);
  const lines = [];
  for (const e of lay.entries) {
    const media = p.media[e.clip.mediaId];
    const words = media?.transcript?.words;
    if (!words?.length || e.clip.muted) continue;
    const visStart = e.start + e.tIn * 0.5;
    let cur = null;
    const flush = () => { if (cur?.words.length) lines.push(cur); cur = null; };
    for (const w of words) {
      if (w.e <= e.clip.in || w.s >= e.clip.out) continue;
      const ts = Math.max(visStart, timelineTime(e, Math.max(w.s, e.clip.in)));
      const te = Math.min(e.end, timelineTime(e, Math.min(w.e, e.clip.out)));
      if (te - ts < 0.02) continue;
      const word = { w: w.w.trim(), s: ts, e: te };
      if (!word.w) continue;
      const gap = cur ? ts - cur.end : 0;
      if (cur && (cur.words.length >= maxWords || gap > 0.6)) flush();
      if (!cur) cur = { start: ts, end: te, words: [] };
      cur.words.push(word);
      cur.end = te;
      if (/[.!?]$/.test(word.w)) flush();
    }
    flush();
  }
  // Hold each line until the next one starts when the gap is short (less flicker).
  for (let i = 0; i < lines.length - 1; i++) {
    const gap = lines[i + 1].start - lines[i].end;
    if (gap > 0 && gap < 0.35) lines[i].end = lines[i + 1].start;
  }
  return lines;
}

/** "1:05.3" — or, precise, "1:05.27" (hundredths of a second, for the playhead readout). */
export function fmtTime(t, precise = false) {
  if (!Number.isFinite(t)) t = 0;
  const unit = precise ? 100 : 10;
  const n = Math.round(Math.abs(t) * unit); // round first, so 0.9999 shows as 0:01.0
  const m = Math.floor(n / (60 * unit));
  const s = Math.floor(n / unit) % 60;
  return `${t < 0 ? '-' : ''}${m}:${String(s).padStart(2, '0')}.${String(n % unit).padStart(precise ? 2 : 1, '0')}`;
}

/** Compact, human-and-AI-readable description of the project state. */
export function summarizeProject(p, extra = {}) {
  const lay = layout(p);
  const lines = [];
  lines.push(`Project "${p.name}" — ${p.settings.width}x${p.settings.height} @ ${p.settings.fps}fps, total length ${r3(lay.duration)}s.`);
  const media = Object.values(p.media);
  lines.push(`Media library (${media.length}):`);
  for (const m of media) {
    const bits = [`id=${m.id}`, m.kind, `"${m.name}"`];
    if (m.duration) bits.push(`${r3(m.duration)}s`);
    if (m.width) bits.push(`${m.width}x${m.height}`);
    if (m.kind === 'video') bits.push(m.hasAudio ? 'has audio' : 'no audio');
    if (m.transcript) bits.push(`transcribed (${m.transcript.words.length} words)`);
    if (m.source === 'higgsfield') bits.push('AI-generated');
    lines.push(`  - ${bits.join(', ')}`);
  }
  lines.push(`Main video track (${lay.entries.length} clips, magnetic — clips play back to back):`);
  for (const e of lay.entries) {
    const c = e.clip;
    const m = p.media[c.mediaId];
    const bits = [
      `#${e.index + 1} id=${c.id}`,
      `timeline ${r3(e.start)}–${r3(e.end)}s`,
      `source "${m?.name ?? '?'}" ${r3(c.in)}–${r3(c.out)}s`,
    ];
    if (c.speed !== 1) bits.push(`speed ${c.speed}x`);
    if (c.speed < 1) bits.push(`slow-mo sound ${c.slowmoAudio === 'mute' ? 'muted' : c.slowmoAudio === 'slow' ? 'slowed' : 'normal speed'}`, `smoothing ${c.smooth}`);
    if (c.muted) bits.push('muted'); else if (c.volume !== 1) bits.push(`volume ${c.volume}`);
    if (c.look) bits.push(`look ${c.look.preset || 'custom'}`);
    if (c.transition) bits.push(`transition-in ${c.transition.type} ${e.tIn}s`);
    if (c.fadeIn) bits.push(`fade-in ${c.fadeIn}s`);
    if (c.fadeOut) bits.push(`fade-out ${c.fadeOut}s`);
    lines.push(`  - ${bits.join(', ')}`);
  }
  lines.push(`Audio/music track (${p.audio.length}):`);
  for (const a of p.audio) {
    const m = p.media[a.mediaId];
    const from = a.fromClip ? `, detached sound of clip ${a.fromClip}` : m?.credit ? `, library music by ${m.credit.artist} (track ${m.credit.trackId})` : '';
    lines.push(`  - id=${a.id} "${m?.name ?? '?'}" at ${r3(a.start)}–${r3(a.start + a.out - a.in)}s (source ${r3(a.in)}–${r3(a.out)}s), volume ${a.volume}${a.duck ? ', ducks under speech' : ''}${a.muted ? ', muted' : ''}${from}`);
  }
  lines.push(`Text overlays (${p.texts.length}):`);
  for (const t of p.texts) {
    lines.push(`  - id=${t.id} "${t.text}" ${r3(t.start)}–${r3(t.start + t.duration)}s, preset ${t.preset}, pos (${t.x}, ${t.y})`);
  }
  lines.push(`Auto-captions: ${p.captions.enabled ? `ON (style ${p.captions.style})` : 'off'}.`);
  if (extra.playhead != null) lines.push(`Playhead: ${r3(extra.playhead)}s.`);
  if (extra.selection) lines.push(`Selected: ${extra.selection}.`);
  return lines.join('\n');
}
