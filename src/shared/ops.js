// Edit operations. Every change to a project — from the timeline UI or from the
// AI assistant — goes through these functions, so behavior is identical either way.
// Each op mutates the project it is given and returns a short result object.
// Ops throw Error with a plain-language message on bad input.

import {
  uid, r3, clamp, layout, clipDur, sourceTime, MIN_CLIP, DEFAULT_IMAGE_DURATION,
  TRANSITION_IDS, normalizeClip, defaultText,
} from './model.js';
import { makeLook, LOOK_PRESETS } from './looks.js';
import { TEXT_PRESETS, CAPTION_STYLES, FONTS } from './text.js';

const num = (v, name) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`"${name}" must be a number`);
  return n;
};

function mainClip(p, clipId) {
  const i = p.main.findIndex((c) => c.id === clipId);
  if (i < 0) throw new Error(`No clip with id "${clipId}" on the main track`);
  return [p.main[i], i];
}

function mediaOf(p, mediaId) {
  const m = p.media[mediaId];
  if (!m) throw new Error(`No media with id "${mediaId}" in the library`);
  return m;
}

const sourceMax = (m) => (m.kind === 'image' ? 3600 : m.duration);

export const SLOWMO_AUDIO = ['normal', 'mute', 'slow'];
export const SMOOTHING = ['blend', 'flow', 'off'];
const oneOf = (v, list, name) => {
  if (!list.includes(v)) throw new Error(`"${name}" must be one of: ${list.join(', ')}`);
  return v;
};

// ---------- media ----------

export function addMedia(p, media) {
  p.media[media.id] = media;
  return { mediaId: media.id };
}

export function deleteMedia(p, { mediaId }) {
  mediaOf(p, mediaId);
  delete p.media[mediaId];
  const before = p.main.length + p.audio.length;
  p.main = p.main.filter((c) => c.mediaId !== mediaId);
  p.audio = p.audio.filter((a) => a.mediaId !== mediaId);
  return { removedClips: before - p.main.length - p.audio.length };
}

// ---------- main track ----------

export function insertClip(p, { mediaId, index, atTime, in: inPt, out: outPt }) {
  const m = mediaOf(p, mediaId);
  if (m.kind === 'audio') throw new Error('Audio files go on the music/audio track — use add_audio instead');
  const max = sourceMax(m);
  const a = clamp(inPt != null ? num(inPt, 'in') : 0, 0, Math.max(0, max - MIN_CLIP));
  const defOut = m.kind === 'image' ? DEFAULT_IMAGE_DURATION : max;
  const b = clamp(outPt != null ? num(outPt, 'out') : a + defOut, a + MIN_CLIP, max);
  const clip = normalizeClip({ id: uid('clip'), mediaId, in: r3(a), out: r3(b) });
  let at = p.main.length;
  if (index != null) at = clamp(Math.round(num(index, 'index')), 0, p.main.length);
  else if (atTime != null) {
    const t = num(atTime, 'atTime');
    const lay = layout(p);
    at = p.main.length;
    for (const e of lay.entries) {
      if (t <= e.start + 0.05) { at = e.index; break; }
      if (t < e.end - 0.05) {
        splitAt(p, { time: t });
        at = e.index + 1;
        break;
      }
    }
  }
  p.main.splice(at, 0, clip);
  return { clipId: clip.id, index: at };
}

/** Splits the main-track clip under `time` into two. */
export function splitAt(p, { time }) {
  const t = num(time, 'time');
  const lay = layout(p);
  const e = lay.entries.find((x) => t > x.start + Math.max(x.tIn, MIN_CLIP) && t < x.end - MIN_CLIP);
  if (!e) return { split: false, reason: 'no clip under that time (or too close to a clip edge)' };
  const c = e.clip;
  const s = r3(sourceTime(e, t));
  const b = { ...structuredClone(c), id: uid('clip'), in: s, transition: null, fadeIn: 0 };
  c.out = s;
  c.fadeOut = 0;
  p.main.splice(e.index + 1, 0, b);
  return { split: true, leftId: c.id, rightId: b.id };
}

export function deleteClip(p, { clipId }) {
  const [, i] = mainClip(p, clipId);
  p.main.splice(i, 1);
  if (i === 0 && p.main[0]) p.main[0].transition = null;
  return { deleted: clipId };
}

/**
 * Ripple-deletes a range of the timeline: cuts the main track, closes the gap,
 * and shifts text overlays. Music clips starting after the range move left;
 * music that spans the cut keeps playing (it is never chopped).
 */
export function deleteRange(p, { start, end }) {
  let a = num(start, 'start'), b = num(end, 'end');
  if (b < a) [a, b] = [b, a];
  if (b - a < 0.01) throw new Error('Range is too short to delete');
  splitAt(p, { time: a });
  splitAt(p, { time: b });
  const lay = layout(p);
  const kill = new Set();
  for (const e of lay.entries) {
    const mid = (e.start + e.end) / 2;
    if (mid > a && mid < b) kill.add(e.clip.id);
  }
  const removedSec = lay.entries.filter((e) => kill.has(e.clip.id)).reduce((s, e) => s + e.dur, 0);
  p.main = p.main.filter((c) => !kill.has(c.id));
  if (p.main[0]) p.main[0].transition = null;
  const d = b - a;
  // texts: shift / trim / drop
  p.texts = p.texts.flatMap((x) => {
    const xs = x.start, xe = x.start + x.duration;
    if (xe <= a) return [x];
    if (xs >= b) return [{ ...x, start: r3(xs - d) }];
    if (xs >= a && xe <= b) return [];
    const ns = xs < a ? xs : a;
    const ne = xe > b ? xe - d : a;
    return ne - ns > 0.1 ? [{ ...x, start: r3(ns), duration: r3(ne - ns) }] : [];
  });
  for (const m of p.audio) if (m.start >= b) m.start = r3(m.start - d);
  return { removedClips: kill.size, removedSeconds: r3(removedSec) };
}

export function trimClip(p, { clipId, in: inPt, out: outPt }) {
  const [c] = mainClip(p, clipId);
  const m = mediaOf(p, c.mediaId);
  const max = sourceMax(m);
  let a = inPt != null ? num(inPt, 'in') : c.in;
  let b = outPt != null ? num(outPt, 'out') : c.out;
  a = clamp(a, 0, max);
  b = clamp(b, 0, max);
  if (b - a < MIN_CLIP) throw new Error(`Clip would be too short (in ${r3(a)}s, out ${r3(b)}s)`);
  c.in = r3(a); c.out = r3(b);
  return { clipId, in: c.in, out: c.out, duration: r3(clipDur(c)) };
}

export function moveClip(p, { clipId, toIndex }) {
  const [c, i] = mainClip(p, clipId);
  p.main.splice(i, 1);
  const j = clamp(Math.round(num(toIndex, 'toIndex')), 0, p.main.length);
  p.main.splice(j, 0, c);
  if (p.main[0]) p.main[0].transition = null;
  return { clipId, index: j };
}

export function updateClip(p, { clipId, speed, volume, muted, fadeIn, fadeOut, slowmoAudio, smooth }) {
  const [c] = mainClip(p, clipId);
  const m = p.media[c.mediaId];
  if (speed != null) {
    if (m?.kind === 'image') throw new Error('Images have no speed — trim them to change how long they show');
    c.speed = r3(clamp(num(speed, 'speed'), 0.1, 10));
  }
  if (slowmoAudio != null) c.slowmoAudio = oneOf(slowmoAudio, SLOWMO_AUDIO, 'slowmoAudio');
  if (smooth != null) c.smooth = oneOf(smooth, SMOOTHING, 'smooth');
  if (volume != null) c.volume = r3(clamp(num(volume, 'volume'), 0, 4));
  if (muted != null) c.muted = !!muted;
  const dur = clipDur(c);
  if (fadeIn != null) c.fadeIn = r3(clamp(num(fadeIn, 'fadeIn'), 0, dur / 2));
  if (fadeOut != null) c.fadeOut = r3(clamp(num(fadeOut, 'fadeOut'), 0, dur / 2));
  return { clipId, speed: c.speed, volume: c.volume, muted: c.muted, fadeIn: c.fadeIn, fadeOut: c.fadeOut, slowmoAudio: c.slowmoAudio, smooth: c.smooth };
}

/**
 * Separates a clip's sound from its picture: the sound moves to the audio track (at normal
 * speed, starting where the clip starts) and the clip is muted. Speed changes to the clip no
 * longer affect it, and it can be moved, trimmed or deleted on its own.
 */
export function detachAudio(p, { clipId }) {
  const [c] = mainClip(p, clipId);
  const m = p.media[c.mediaId];
  if (m?.kind !== 'video' || !m.hasAudio) throw new Error('This clip has no sound to detach');
  if (c.muted) throw new Error('This clip is muted (or its sound was already detached) — unmute it first');
  const e = layout(p).entries.find((x) => x.clip.id === c.id);
  const len = Math.min(e.dur, c.out - c.in); // real-time sound for as long as the clip shows
  const item = {
    id: uid('aud'), mediaId: c.mediaId, start: r3(Math.max(0, e.start)), in: r3(c.in), out: r3(c.in + len),
    volume: c.volume, fadeIn: c.fadeIn, fadeOut: Math.min(c.fadeOut, len / 2), muted: false, duck: false, fromClip: c.id,
  };
  p.audio.push(item);
  c.muted = true;
  return { audioId: item.id, clipId, seconds: r3(len) };
}

/** Changes speed for a time range (splits clips at the range edges first). */
export function setSpeedRange(p, { start, end, speed, slowmoAudio, smooth }) {
  let a = num(start, 'start'), b = num(end, 'end');
  if (b < a) [a, b] = [b, a];
  const sp = clamp(num(speed, 'speed'), 0.1, 10);
  splitAt(p, { time: a });
  splitAt(p, { time: b });
  const lay = layout(p);
  const changed = [];
  for (const e of lay.entries) {
    const mid = (e.start + e.end) / 2;
    if (mid > a && mid < b && p.media[e.clip.mediaId]?.kind !== 'image') {
      e.clip.speed = r3(sp);
      if (slowmoAudio != null) e.clip.slowmoAudio = oneOf(slowmoAudio, SLOWMO_AUDIO, 'slowmoAudio');
      if (smooth != null) e.clip.smooth = oneOf(smooth, SMOOTHING, 'smooth');
      changed.push(e.clip.id);
    }
  }
  if (!changed.length) throw new Error('No video clips in that range');
  return { changedClips: changed, speed: r3(sp) };
}

function resolveClipIds(p, clipIds) {
  if (clipIds === 'all' || clipIds == null) return p.main.map((c) => c.id);
  const ids = Array.isArray(clipIds) ? clipIds : [clipIds];
  ids.forEach((id) => mainClip(p, id));
  return ids;
}

export function setLook(p, { clipIds, preset = 'none', ...overrides }) {
  if (!LOOK_PRESETS[preset]) throw new Error(`Unknown look "${preset}". Options: ${Object.keys(LOOK_PRESETS).join(', ')}`);
  const ids = resolveClipIds(p, clipIds);
  const hasOverrides = Object.values(overrides).some((v) => v != null);
  for (const id of ids) {
    const [c] = mainClip(p, id);
    c.look = preset === 'none' && !hasOverrides ? null : makeLook(preset, overrides);
  }
  return { clips: ids.length, preset };
}

export function setTransition(p, { clipIds, clipId, type, duration = 0.6 }) {
  const t = type || 'none';
  if (t !== 'none' && !TRANSITION_IDS.includes(t)) throw new Error(`Unknown transition "${t}". Options: none, ${TRANSITION_IDS.join(', ')}`);
  const ids = resolveClipIds(p, clipId ? [clipId] : clipIds);
  let n = 0;
  for (const id of ids) {
    const [c, i] = mainClip(p, id);
    if (i === 0) { c.transition = null; continue; }
    c.transition = t === 'none' ? null : { type: t, duration: r3(clamp(num(duration, 'duration'), 0.1, 3)) };
    n++;
  }
  return { transitions: n, type: t };
}

// ---------- text ----------

function applyTextProps(x, props) {
  if (props.preset != null) {
    const pr = TEXT_PRESETS[props.preset];
    if (!pr) throw new Error(`Unknown text preset "${props.preset}". Options: ${Object.keys(TEXT_PRESETS).join(', ')}`);
    const { label, ...vals } = pr;
    Object.assign(x, { tracking: 0, glow: false, italic: false }, vals, { preset: props.preset });
  }
  if (props.text != null) x.text = String(props.text).slice(0, 500);
  if (props.start != null) x.start = r3(Math.max(0, num(props.start, 'start')));
  if (props.duration != null) x.duration = r3(clamp(num(props.duration, 'duration'), 0.1, 36000));
  for (const k of ['x', 'y']) if (props[k] != null) x[k] = r3(clamp(num(props[k], k), 0, 1));
  if (props.size != null) x.size = r3(clamp(num(props.size, 'size'), 0.01, 0.4));
  if (props.color != null) x.color = String(props.color);
  if (props.bg !== undefined) x.bg = props.bg ? String(props.bg) : null;
  if (props.font != null) x.font = FONTS.includes(props.font) ? props.font : String(props.font);
  if (props.weight != null) x.weight = clamp(Math.round(num(props.weight, 'weight') / 100) * 100, 100, 900);
  if (props.anim != null) x.anim = String(props.anim);
  if (props.align != null) x.align = ['left', 'center', 'right'].includes(props.align) ? props.align : 'center';
  if (props.uppercase != null) x.uppercase = !!props.uppercase;
  if (props.shadow != null) x.shadow = !!props.shadow;
  if (props.stroke != null) x.stroke = clamp(num(props.stroke, 'stroke'), 0, 0.3);
  return x;
}

export function addText(p, props = {}) {
  const x = defaultText();
  applyTextProps(x, { preset: props.preset || 'title', ...props });
  p.texts.push(x);
  return { textId: x.id };
}

export function updateText(p, { textId, ...props }) {
  const x = p.texts.find((t) => t.id === textId);
  if (!x) throw new Error(`No text with id "${textId}"`);
  applyTextProps(x, props);
  return { textId };
}

export function deleteText(p, { textId }) {
  const n = p.texts.length;
  p.texts = p.texts.filter((t) => t.id !== textId);
  if (p.texts.length === n) throw new Error(`No text with id "${textId}"`);
  return { deleted: textId };
}

// ---------- audio / music ----------

export function addAudio(p, { mediaId, start = 0, in: inPt, out: outPt, volume = 1, fadeIn = 0, fadeOut = 0, duck = false }) {
  const m = mediaOf(p, mediaId);
  if (m.kind === 'image') throw new Error('Images cannot go on the audio track');
  if (m.kind === 'video' && !m.hasAudio) throw new Error('That video has no audio');
  const a = clamp(inPt != null ? num(inPt, 'in') : 0, 0, m.duration - MIN_CLIP);
  const b = clamp(outPt != null ? num(outPt, 'out') : m.duration, a + MIN_CLIP, m.duration);
  const item = {
    id: uid('aud'), mediaId, start: r3(Math.max(0, num(start, 'start'))), in: r3(a), out: r3(b),
    volume: r3(clamp(num(volume, 'volume'), 0, 4)), fadeIn: r3(Math.max(0, num(fadeIn, 'fadeIn'))),
    fadeOut: r3(Math.max(0, num(fadeOut, 'fadeOut'))), muted: false, duck: !!duck,
  };
  p.audio.push(item);
  return { audioId: item.id };
}

/**
 * Puts a music track on the audio track, trimmed to fit: from `start` to `end` on the timeline
 * (default: to the end of the video), with gentle fades. Ducks under speech when the video has sound.
 */
export function addMusic(p, { mediaId, start = 0, end, volume = 0.8, fadeIn = 0.5, fadeOut = 2, duck }) {
  const m = mediaOf(p, mediaId);
  if (m.kind !== 'audio') throw new Error('Music must be an audio file');
  const at = Math.max(0, num(start, 'start'));
  const mainEnd = layout(p).mainEnd;
  const until = end != null ? num(end, 'end') : mainEnd > at + 1 ? mainEnd : at + m.duration;
  const len = clamp(until - at, MIN_CLIP, m.duration);
  const speech = p.main.some((c) => !c.muted && p.media[c.mediaId]?.hasAudio) || p.audio.some((a) => a.fromClip && !a.muted);
  const r = addAudio(p, {
    mediaId, start: at, in: 0, out: len, volume,
    fadeIn: Math.min(num(fadeIn, 'fadeIn'), len / 3), fadeOut: Math.min(num(fadeOut, 'fadeOut'), len / 3), duck: duck ?? speech,
  });
  return { ...r, start: r3(at), seconds: r3(len), ducks: duck ?? speech };
}

export function updateAudio(p, { audioId, start, in: inPt, out: outPt, volume, fadeIn, fadeOut, muted, duck }) {
  const a = p.audio.find((x) => x.id === audioId);
  if (!a) throw new Error(`No audio clip with id "${audioId}"`);
  const m = mediaOf(p, a.mediaId);
  if (start != null) a.start = r3(Math.max(0, num(start, 'start')));
  if (inPt != null) a.in = r3(clamp(num(inPt, 'in'), 0, a.out - MIN_CLIP));
  if (outPt != null) a.out = r3(clamp(num(outPt, 'out'), a.in + MIN_CLIP, m.duration));
  if (volume != null) a.volume = r3(clamp(num(volume, 'volume'), 0, 4));
  if (fadeIn != null) a.fadeIn = r3(Math.max(0, num(fadeIn, 'fadeIn')));
  if (fadeOut != null) a.fadeOut = r3(Math.max(0, num(fadeOut, 'fadeOut')));
  if (muted != null) a.muted = !!muted;
  if (duck != null) a.duck = !!duck;
  return { audioId };
}

export function deleteAudio(p, { audioId }) {
  const n = p.audio.length;
  p.audio = p.audio.filter((a) => a.id !== audioId);
  if (p.audio.length === n) throw new Error(`No audio clip with id "${audioId}"`);
  return { deleted: audioId };
}

// ---------- project ----------

export function setCaptions(p, { enabled, style, position, maxWords, highlight }) {
  if (enabled != null) p.captions.enabled = !!enabled;
  if (style != null) {
    if (!CAPTION_STYLES[style]) throw new Error(`Unknown caption style "${style}". Options: ${Object.keys(CAPTION_STYLES).join(', ')}`);
    p.captions.style = style;
  }
  if (position != null) p.captions.position = ['bottom', 'middle', 'top'].includes(position) ? position : 'bottom';
  if (maxWords != null) p.captions.maxWords = clamp(Math.round(num(maxWords, 'maxWords')), 1, 12);
  if (highlight != null) p.captions.highlight = String(highlight);
  return { ...p.captions };
}

export function setSettings(p, { width, height, fps, name }) {
  if (width != null) p.settings.width = clamp(Math.round(num(width, 'width') / 2) * 2, 128, 7680);
  if (height != null) p.settings.height = clamp(Math.round(num(height, 'height') / 2) * 2, 128, 7680);
  if (fps != null) p.settings.fps = clamp(Math.round(num(fps, 'fps')), 12, 60);
  if (name != null) p.name = String(name).slice(0, 120) || p.name;
  return { ...p.settings };
}

/** Replaces a clip's media (e.g. with an AI-restyled version) keeping its place and settings. */
export function replaceClipMedia(p, { clipId, mediaId, keepTiming = false }) {
  const [c] = mainClip(p, clipId);
  const m = mediaOf(p, mediaId);
  if (m.kind === 'audio') throw new Error('Cannot put an audio file on the video track');
  const oldDur = clipDur(c);
  c.mediaId = mediaId;
  c.in = 0;
  if (m.kind === 'image') { c.out = r3(oldDur); c.speed = 1; }
  else c.out = r3(keepTiming ? Math.min(m.duration, oldDur * c.speed) : m.duration);
  return { clipId, mediaId };
}
