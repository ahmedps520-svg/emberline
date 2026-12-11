// FFmpeg on iPhone/iPad (FFmpegKit, run by plugins/ember-native). Same functions as the PC's
// src/main/ffmpeg.js; videos are encoded with Apple's hardware encoder.
import { Native, nativeCall } from './native.js';

let seq = 0;

/** Runs ffmpeg. Resolves with its log text; rejects with a readable error. */
export async function runFFmpeg(args, { cwd, onProgress, signal, duration } = {}) {
  if (signal?.aborted) throw Object.assign(new Error('Stopped'), { cancelled: true });
  const id = `ff${++seq}`;
  let sub = null;
  if (onProgress && duration > 0) {
    sub = await Native.addListener('ffmpegProgress', (e) => { if (e.id === id) onProgress(Math.max(0, Math.min(1, e.time / duration))); });
  }
  const abort = () => { Native.ffmpegCancel({ id }).catch(() => {}); };
  signal?.addEventListener('abort', abort);
  try {
    const r = await nativeCall('ffmpeg', { id, args: ['-hide_banner', '-y', ...args], cwd: cwd || null });
    if (r.cancelled || signal?.aborted) throw Object.assign(new Error('Stopped'), { cancelled: true });
    if (r.returnCode !== 0) {
      const lines = String(r.output || '').trim().split('\n').filter((l) => l && !/^\s*(frame|size)=/.test(l));
      throw new Error(`FFmpeg failed: ${lines.slice(-3).join(' | ') || `code ${r.returnCode}`}`);
    }
    return r.output || '';
  } finally {
    sub?.remove();
    signal?.removeEventListener('abort', abort);
  }
}

export async function probe(file) {
  const r = await nativeCall('ffprobe', { args: ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file] });
  const out = String(r.output || '');
  const a = out.indexOf('{'), b = out.lastIndexOf('}');
  if (r.returnCode !== 0 || a < 0) throw new Error(`Could not read this file (${out.trim().split('\n').pop() || 'unknown format'})`);
  return JSON.parse(out.slice(a, b + 1));
}

export const hasNvenc = async () => false;

/** Limits how many heavy ffmpeg jobs run at once. */
export function makeQueue(limit = 2) {
  let active = 0;
  const waiting = [];
  const next = () => {
    if (active >= limit || !waiting.length) return;
    active++;
    const { fn, resolve, reject } = waiting.shift();
    fn().then(resolve, reject).finally(() => { active--; next(); });
  };
  return (fn) => new Promise((resolve, reject) => { waiting.push({ fn, resolve, reject }); next(); });
}

/** Apple's hardware H.264 encoder at a bitrate for the quality preset. */
export async function h264Args(q, { width = 1920, height = 1080, fps = 30 } = {}) {
  const bitsPerPixel = q.crf <= 17 ? 0.2 : q.crf <= 20 ? 0.12 : q.crf <= 23 ? 0.1 : 0.07;
  const kbps = Math.round(Math.max(1500, (width * height * fps * bitsPerPixel) / 1000));
  return { gpu: true, args: ['-c:v', 'h264_videotoolbox', '-b:v', `${kbps}k`, '-maxrate', `${Math.round(kbps * 1.5)}k`, '-bufsize', `${kbps * 2}k`, '-profile:v', 'high', '-allow_sw', '1'] };
}

/** Long filter graphs go in a file (FFmpeg 8 spelling). */
export async function filterGraphArgs(graph, jobDir) {
  const { writeFile } = await import('./fs.js');
  const file = `${jobDir}/graph.txt`;
  await writeFile(file, graph);
  return ['-/filter_complex', file];
}
