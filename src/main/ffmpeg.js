// Small helpers around the bundled FFmpeg/FFprobe binaries.
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FFMPEG, FFPROBE } from './paths.js';

// Below this much free memory Windows starts swapping to disk and the whole PC can freeze, so
// FFmpeg is stopped first.
const MIN_FREE_MEMORY = Math.max(2 ** 30, os.totalmem() * 0.06);
export const LOW_MEMORY_MESSAGE = 'Emberline stopped this before your PC ran out of memory (it would have frozen). Close other apps, or export at a smaller size such as 1080p, and try again.';

/** Runs ffmpeg. Resolves with stderr text; rejects with a readable error. */
export function runFFmpeg(args, { cwd, onProgress, signal, duration, stdout, minFreeMemory = MIN_FREE_MEMORY } = {}) {
  return new Promise((resolve, reject) => {
    const full = ['-hide_banner', '-y', ...(onProgress ? ['-progress', 'pipe:1', '-nostats'] : []), ...args];
    const proc = spawn(FFMPEG, full, { cwd, windowsHide: true });
    // Rendering is background work: the editor and the rest of the PC stay responsive.
    try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not started */ }
    let lowMemory = false;
    const guard = setInterval(() => {
      if (os.freemem() >= minFreeMemory) return;
      lowMemory = true;
      try { proc.kill('SIGKILL'); } catch {}
    }, 1000);
    let err = '';
    let buf = '';
    proc.stderr.on('data', (d) => { err += d; if (err.length > 400_000) err = err.slice(-200_000); });
    if (stdout) proc.stdout.on('data', stdout);
    else proc.stdout.on('data', (d) => {
      if (!onProgress) return;
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line.trim());
        if (m && duration > 0) onProgress(Math.min(1, Number(m[1]) / 1e6 / duration));
      }
    });
    const onAbort = () => { try { proc.kill('SIGKILL'); } catch {} };
    signal?.addEventListener('abort', onAbort, { once: true });
    proc.on('error', (e) => { clearInterval(guard); reject(e); });
    proc.on('close', (code) => {
      clearInterval(guard);
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return reject(Object.assign(new Error('Cancelled'), { cancelled: true }));
      if (lowMemory) return reject(Object.assign(new Error(LOW_MEMORY_MESSAGE), { lowMemory: true }));
      if (code === 0) return resolve(err);
      const tail = err.trim().split('\n').slice(-6).join('\n');
      reject(new Error(`FFmpeg failed (code ${code}): ${tail}`));
    });
  });
}

export function probe(file) {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { windowsHide: true });
    let out = '', err = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) return reject(new Error(`Could not read this file (${err.trim().split('\n').pop() || 'unknown format'})`));
      try { resolve(JSON.parse(out)); } catch (e) { reject(e); }
    });
  });
}

let nvencPromise = null;
/** True if the NVIDIA hardware encoder works on this PC (checked once). */
export function hasNvenc() {
  nvencPromise ??= runFFmpeg(['-f', 'lavfi', '-i', 'color=s=320x240:d=0.2', '-c:v', 'h264_nvenc', '-f', 'null', '-'])
    .then(() => true, () => false);
  return nvencPromise;
}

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

/**
 * H.264 encoder settings for a quality preset { crf, preset, cq, nvPreset }: the NVIDIA encoder when
 * asked for and available, otherwise x264. (The iPhone/iPad app has its own version of this file
 * that uses Apple's hardware encoder.)
 */
export async function h264Args(q, { gpu = true } = {}) {
  if (gpu && (await hasNvenc())) {
    return { gpu: true, args: ['-c:v', 'h264_nvenc', '-preset', q.nvPreset || 'p6', '-tune', 'hq', '-rc', 'vbr', '-cq', String(q.cq), '-b:v', '0', '-profile:v', 'high'] };
  }
  return { gpu: false, args: ['-c:v', 'libx264', '-preset', q.preset, '-crf', String(q.crf), '-profile:v', 'high'] };
}

/** Arguments that hand FFmpeg a long filter graph: from a file, since Windows limits command length. */
export async function filterGraphArgs(graph, jobDir) {
  const file = path.join(jobDir, 'graph.txt');
  await fsp.writeFile(file, graph);
  return ['-filter_complex_script', file];
}
