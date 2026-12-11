// Auto-captions with whisper.cpp — free, runs fully on this PC. The speech engine (~9 MB)
// and model (~148 MB) download once, the first time you ask for captions.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { TOOLS_DIR, CACHE_DIR } from './paths.js';
import { runFFmpeg } from './ffmpeg.js';

const WHISPER_DIR = path.join(TOOLS_DIR, 'whisper');
const MODEL_FILE = path.join(TOOLS_DIR, 'ggml-base.bin');
const MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin';
const RELEASES_API = 'https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=15';

function findExe(dir) {
  if (!fs.existsSync(dir)) return null;
  for (const name of fs.readdirSync(dir, { recursive: true })) {
    if (path.basename(String(name)).toLowerCase() === 'whisper-cli.exe') return path.join(dir, String(name));
  }
  return null;
}

export function whisperStatus() {
  return { installed: !!findExe(WHISPER_DIR) && fs.existsSync(MODEL_FILE), downloadMB: 160 };
}

async function download(url, dest, onProgress) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Emberline-Video-Editor' } });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}) for ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  let got = 0;
  const tmp = dest + '.part';
  const body = Readable.fromWeb(res.body);
  body.on('data', (c) => { got += c.length; if (total) onProgress?.(got / total); });
  await pipeline(body, fs.createWriteStream(tmp));
  fs.renameSync(tmp, dest);
}

/** Downloads whisper.cpp + model if needed. Official sources: GitHub ggml-org, Hugging Face ggerganov. */
export async function ensureWhisper(onProgress = () => {}) {
  fs.mkdirSync(TOOLS_DIR, { recursive: true });
  let exe = findExe(WHISPER_DIR);
  if (!exe) {
    onProgress({ stage: 'Downloading speech engine', progress: 0 });
    const rels = await (await fetch(RELEASES_API, { headers: { 'User-Agent': 'Emberline-Video-Editor' } })).json();
    const asset = rels.flatMap((r) => r.assets || []).find((a) => a.name === 'whisper-bin-x64.zip');
    if (!asset) throw new Error('Could not find the whisper.cpp Windows download on GitHub');
    const zip = path.join(TOOLS_DIR, 'whisper-bin-x64.zip');
    await download(asset.browser_download_url, zip, (p) => onProgress({ stage: 'Downloading speech engine', progress: p }));
    fs.mkdirSync(WHISPER_DIR, { recursive: true });
    await new Promise((res, rej) => execFile('tar', ['-xf', zip, '-C', WHISPER_DIR], { windowsHide: true }, (e) => (e ? rej(e) : res())));
    fs.rmSync(zip, { force: true });
    exe = findExe(WHISPER_DIR);
    if (!exe) throw new Error('The speech engine download did not contain whisper-cli.exe');
  }
  if (!fs.existsSync(MODEL_FILE)) {
    await download(MODEL_URL, MODEL_FILE, (p) => onProgress({ stage: 'Downloading speech model (148 MB)', progress: p }));
  }
  return { exe, model: MODEL_FILE };
}

/** Transcribes a media file → { language, words: [{ w, s, e }] } with source-time seconds. */
export async function transcribe(media, onProgress = () => {}) {
  const { exe, model } = await ensureWhisper(onProgress);
  const work = path.join(CACHE_DIR, `whisper_${media.id}`);
  fs.mkdirSync(work, { recursive: true });
  const wav = path.join(work, 'audio.wav');
  onProgress({ stage: 'Preparing audio', progress: 0 });
  await runFFmpeg(['-i', media.path, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
  const outBase = path.join(work, 'out');
  const threads = Math.max(2, Math.min(8, (await import('node:os')).cpus().length - 1));
  await new Promise((resolve, reject) => {
    const proc = spawn(exe, ['-m', model, '-f', wav, '-l', 'auto', '-ml', '1', '-sow', '-oj', '-of', outBase, '-t', String(threads), '-pp'], { cwd: path.dirname(exe), windowsHide: true });
    let err = '';
    const onData = (d) => {
      const s = String(d);
      err += s;
      const m = /progress\s*=\s*(\d+)%/.exec(s);
      if (m) onProgress({ stage: 'Listening to the audio', progress: Number(m[1]) / 100 });
    };
    proc.stderr.on('data', onData);
    proc.stdout.on('data', onData);
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Speech recognition failed: ${err.trim().split('\n').slice(-3).join(' ')}`))));
  });
  const json = JSON.parse(fs.readFileSync(outBase + '.json', 'utf8'));
  const words = [];
  for (const seg of json.transcription || []) {
    const text = (seg.text || '').trim();
    if (!text || /^\[.*\]$/.test(text) || /^\(.*\)$/.test(text)) continue; // skip [MUSIC], (laughs)…
    const s = (seg.offsets?.from ?? 0) / 1000, e = (seg.offsets?.to ?? 0) / 1000;
    if (e <= s) continue;
    // whisper sometimes emits bare punctuation as its own "word": glue it to the previous word
    if (/^[.,!?;:%)]+$/.test(text) && words.length) { words[words.length - 1].w += text; words[words.length - 1].e = e; continue; }
    words.push({ w: text, s: Math.round(s * 1000) / 1000, e: Math.round(e * 1000) / 1000 });
  }
  fs.rmSync(work, { recursive: true, force: true });
  return { language: json.result?.language || null, words };
}
