// Media library service: reads files with FFprobe, builds thumbnails, filmstrips,
// waveforms and (when the preview can't play a format) a lightweight proxy copy.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { runFFmpeg, probe, h264Args, makeQueue } from './ffmpeg.js';
import { CACHE_DIR } from './paths.js';
import { uid } from '../shared/model.js';

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff', '.heic', '.avif']);
const OK_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1']);
const OK_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_s24le', 'pcm_f32le', 'pcm_u8']);
const OK_PIX = new Set(['yuv420p', 'yuvj420p']);
const STRIP_FRAMES = 8;

const heavy = makeQueue(2);
let hevcPlayable = false;
export function setPlaybackSupport({ hevc }) { hevcPlayable = !!hevc; }

const allowed = new Set();
/** Only files the user imported (plus app caches) may be streamed to the preview. */
export function allowPath(p) { if (p) allowed.add(path.resolve(p)); }
export function isAllowed(p) { return allowed.has(path.resolve(p)) || path.resolve(p).startsWith(CACHE_DIR); }

const exists = (p) => fsp.access(p).then(() => true, () => false);

/** A short, stable name for some text (two 32-bit FNV-1a hashes). */
function hashKey(text) {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193 + 2 * i + 1) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

async function cacheDirFor(file) {
  const st = await fsp.stat(file);
  const dir = path.join(CACHE_DIR, hashKey(`${path.resolve(file)}|${st.size}|${Math.round(st.mtimeMs)}`));
  await fsp.mkdir(dir, { recursive: true });
  return dir;
}

const rate = (s) => { const [a, b] = String(s || '0/1').split('/').map(Number); return b ? a / b : 0; };

/** Probes a file and returns a media library entry (fast). */
export async function analyze(file, extra = {}) {
  const abs = path.resolve(file);
  if (!(await exists(abs))) throw new Error(`File not found: ${abs}`);
  const info = await probe(abs);
  const streams = info.streams || [];
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const a = streams.find((s) => s.codec_type === 'audio');
  const ext = path.extname(abs).toLowerCase();
  const duration = Number(info.format?.duration) || Number(v?.duration) || Number(a?.duration) || 0;
  let kind;
  if (IMAGE_EXT.has(ext) || (v && !a && duration < 0.1 && ext !== '.gif')) kind = 'image';
  else if (v) kind = 'video';
  else if (a) kind = 'audio';
  else throw new Error('This file has no video, audio or image data');
  const fmt = info.format?.format_name || '';
  let needsProxy = false;
  if (kind === 'video') {
    const codecOk = OK_VIDEO.has(v.codec_name) || (v.codec_name === 'hevc' && hevcPlayable);
    const pixOk = OK_PIX.has(v.pix_fmt) || (v.codec_name === 'hevc' && hevcPlayable);
    const containerOk = /mp4|mov|webm/.test(fmt) && !(fmt.includes('matroska') && !/vp8|vp9|av1/.test(v.codec_name));
    const audioOk = !a || OK_AUDIO.has(a.codec_name);
    needsProxy = !(codecOk && pixOk && containerOk && audioOk) || ext === '.gif';
  } else if (kind === 'audio') {
    needsProxy = !OK_AUDIO.has(a.codec_name) || !/mp3|mp4|mov|wav|ogg|flac|webm|aac|matroska/.test(fmt);
  } else if (kind === 'image') {
    needsProxy = ['.tif', '.tiff', '.heic'].includes(ext);
  }
  const width = v?.width || 0;
  const height = v?.height || 0;
  const rotation = Number(v?.side_data_list?.find((d) => d.rotation != null)?.rotation || v?.tags?.rotate || 0);
  const rotated = Math.abs(rotation) % 180 === 90;
  return {
    id: uid('med'),
    name: path.basename(abs),
    path: abs,
    kind,
    duration: kind === 'image' ? null : Math.round(duration * 1000) / 1000,
    width: rotated ? height : width,
    height: rotated ? width : height,
    fps: v ? Math.round(rate(v.avg_frame_rate || v.r_frame_rate) * 100) / 100 : null,
    hasAudio: !!a,
    codec: v?.codec_name || a?.codec_name,
    needsProxy,
    status: needsProxy ? 'proxy' : 'ready',
    source: 'import',
    ...extra,
  };
}

/** Builds thumbnails / filmstrip / waveform / proxy in the background, reporting patches. */
export async function prepare(media, onUpdate) {
  const dir = await cacheDirFor(media.path);
  const patch = {};
  const send = (p) => { Object.assign(patch, p); onUpdate({ ...p }); };
  const tasks = [];
  try {
    if (media.kind === 'image') {
      const thumb = path.join(dir, 'thumb.jpg');
      if (!(await exists(thumb))) await heavy(() => runFFmpeg(['-i', media.path, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', thumb]));
      send({ thumb });
      if (media.needsProxy) {
        const proxy = path.join(dir, 'proxy.png');
        if (!(await exists(proxy))) await heavy(() => runFFmpeg(['-i', media.path, '-frames:v', '1', proxy]));
        send({ proxyPath: proxy, status: 'ready' });
      }
      return patch;
    }
    if (media.kind === 'video') {
      tasks.push((async () => {
        const thumb = path.join(dir, 'thumb.jpg');
        const t = Math.min(1, media.duration * 0.1);
        if (!(await exists(thumb))) await heavy(() => runFFmpeg(['-ss', String(t), '-i', media.path, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', thumb]));
        send({ thumb });
        const strip = [];
        for (let i = 0; i < STRIP_FRAMES; i++) {
          const f = path.join(dir, `strip_${i}.jpg`);
          const at = (media.duration * (i + 0.5)) / STRIP_FRAMES;
          if (!(await exists(f))) await heavy(() => runFFmpeg(['-ss', at.toFixed(3), '-i', media.path, '-frames:v', '1', '-vf', 'scale=-2:72', '-q:v', '6', f]).catch(() => null));
          if (await exists(f)) strip.push(f);
        }
        send({ strip });
      })());
    }
    if (media.hasAudio) tasks.push(waveform(media, dir).then((peaksFile) => send({ peaks: peaksFile })).catch(() => null));
    if (media.needsProxy) tasks.push(makeProxy(media, dir, (pr) => onUpdate({ proxyProgress: pr })).then((proxyPath) => send({ proxyPath, status: 'ready', proxyProgress: 1 })));
    await Promise.all(tasks);
  } catch (e) {
    send({ status: 'error', error: e.message });
  }
  return patch;
}

async function waveform(media, dir) {
  const out = path.join(dir, 'peaks.json');
  if (await exists(out)) return out;
  const PER_SEC = 25, RATE = 2000, step = RATE / PER_SEC;
  // Low-rate mono samples into a file (iPhone FFmpeg can't stream to the app), then the loudest per slot.
  const raw = path.join(dir, 'peaks.raw');
  await heavy(() => runFFmpeg(['-i', media.path, '-vn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', raw]));
  const bytes = await fsp.readFile(raw);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength - (bytes.byteLength % 2));
  const peaks = [];
  let cur = 0, n = 0;
  for (let i = 0; i < view.byteLength; i += 2) {
    const v = Math.abs(view.getInt16(i, true));
    if (v > cur) cur = v;
    if (++n >= step) { peaks.push(Math.round((cur / 32768) * 255)); cur = 0; n = 0; }
  }
  await fsp.writeFile(out, JSON.stringify({ perSec: PER_SEC, peaks }));
  await fsp.rm(raw, { force: true });
  return out;
}

async function makeProxy(media, dir, onProgress) {
  if (media.kind === 'audio') {
    const out = path.join(dir, 'proxy.m4a');
    if (!(await exists(out))) await heavy(() => runFFmpeg(['-i', media.path, '-vn', '-c:a', 'aac', '-b:a', '192k', out + '.tmp.m4a'], { onProgress, duration: media.duration }));
    if (await exists(out + '.tmp.m4a')) await fsp.rename(out + '.tmp.m4a', out);
    return out;
  }
  const out = path.join(dir, 'proxy.mp4');
  if (await exists(out)) return out;
  const tmp = out + '.tmp.mp4';
  const { args: venc } = await h264Args({ crf: 22, preset: 'veryfast', cq: 23, nvPreset: 'p4' });
  await heavy(() => runFFmpeg([
    '-i', media.path, '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', "scale=-2:'min(1080,ih)':flags=bicubic,format=yuv420p", ...venc,
    '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-movflags', '+faststart', tmp,
  ], { onProgress, duration: media.duration }));
  await fsp.rename(tmp, out);
  return out;
}

/** Saves one video frame (or the image itself) as PNG/JPG. Returns the path. */
export async function grabFrame(media, time, outFile, { maxWidth = 0 } = {}) {
  const vf = maxWidth ? ['-vf', `scale='min(${maxWidth},iw)':-2`] : [];
  if (media.kind === 'image') await runFFmpeg(['-i', media.path, '-frames:v', '1', ...vf, outFile]);
  else await runFFmpeg(['-ss', Math.max(0, time).toFixed(3), '-i', media.path, '-frames:v', '1', ...vf, outFile]);
  return outFile;
}

/** Finds silent stretches in [inPt, outPt] of a file. Times are in source seconds. */
export async function detectSilence(media, inPt, outPt, { noiseDb = -35, minDuration = 0.5 } = {}) {
  if (!media.hasAudio) return [];
  const len = outPt - inPt;
  const log = await runFFmpeg(['-ss', inPt.toFixed(3), '-t', len.toFixed(3), '-i', media.path, '-vn',
    '-af', `silencedetect=noise=${noiseDb}dB:d=${minDuration}`, '-f', 'null', '-']);
  const out = [];
  let s = null;
  for (const line of log.split('\n')) {
    let m = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (m) { s = Math.max(0, Number(m[1])); continue; }
    m = /silence_end:\s*([\d.]+)/.exec(line);
    if (m && s != null) { out.push({ s: inPt + s, e: inPt + Math.min(len, Number(m[1])) }); s = null; }
  }
  if (s != null) out.push({ s: inPt + s, e: outPt });
  return out;
}

/** Cuts a piece of a clip to MP4 (used to send footage to Higgsfield for AI restyling). */
export async function exportSegment(media, inPt, outPt, outFile, { maxHeight = 1080 } = {}) {
  const { args: venc } = await h264Args({ crf: 18, preset: 'fast', cq: 20, nvPreset: 'p5' });
  await runFFmpeg(['-ss', inPt.toFixed(3), '-t', (outPt - inPt).toFixed(3), '-i', media.path,
    '-vf', `scale=-2:'min(${maxHeight},ih)',format=yuv420p`, ...venc, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outFile]);
  return outFile;
}
