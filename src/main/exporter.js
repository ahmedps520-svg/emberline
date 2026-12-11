// Renders a project to MP4 with FFmpeg. The filter graph mirrors the preview exactly:
// same layout math (shared/model.js), same color LUTs (shared/looks.js) and the same
// text/caption overlay images drawn by the editor.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { layout, clipSound, slowmoSmoothing } from '../shared/model.js';
import { colorActive, lookKey, lutToCube, makeColorFn, vignetteAngle, letterboxBar } from '../shared/looks.js';
import { runFFmpeg, h264Args, filterGraphArgs } from './ffmpeg.js';

const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const f3 = (n) => Number(n).toFixed(3);
// Every clip is open at once during an export, so each picture decoder gets few threads: FFmpeg's
// default (one per CPU core) holds gigabytes of frames.
const DEC = ['-threads', '2'];
const hex = (rgb) => `0x${rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;

function atempoChain(speed) {
  const parts = [];
  let s = speed;
  while (s < 0.5) { parts.push('atempo=0.5'); s /= 0.5; }
  while (s > 100) { parts.push('atempo=100'); s /= 100; }
  if (Math.abs(s - 1) > 1e-3) parts.push(`atempo=${s.toFixed(5)}`);
  return parts;
}

export const QUALITY = {
  high: { crf: 17, preset: 'slow', cq: 18, label: 'High' },
  standard: { crf: 20, preset: 'medium', cq: 21, label: 'Standard' },
  draft: { crf: 26, preset: 'veryfast', cq: 27, label: 'Fast draft' },
};

/**
 * Plans the FFmpeg export of a project: inputs, filter graph, output streams, and the small files
 * (color LUTs, overlay list) to put in the job folder. File names in the graph are relative to it.
 * overlay: [{ file, duration }] PNG segments (already in jobDir) covering the whole timeline, or null.
 */
export function buildExportCommand(p, { width, height, fps, overlay = null }) {
  const lay = layout(p);
  const W = even(width || p.settings.width);
  const H = even(height || p.settings.height);
  const FPS = fps || p.settings.fps || 30;
  const total = lay.duration;
  if (!(total > 0.05)) throw new Error('Nothing to export yet — add some clips to the timeline first.');

  const inputs = [];
  const g = [];
  const addInput = (args) => { inputs.push(...args); return inputs.filter((x) => x === '-i').length - 1; };
  const AFMT = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';

  const files = {};
  const luts = new Map();
  const lutFor = (look) => {
    if (!colorActive(look)) return null;
    const k = lookKey(look);
    if (!luts.has(k)) {
      const name = `lut_${luts.size}.cube`;
      files[name] = lutToCube(look);
      luts.set(k, name);
    }
    return luts.get(k);
  };

  lay.entries.forEach((e, i) => {
    const c = e.clip;
    const m = p.media[c.mediaId];
    if (!m) throw new Error(`A clip points to missing media (${c.mediaId})`);
    const dur = e.dur;
    const speed = m.kind === 'image' ? 1 : c.speed || 1;
    const span = ['-ss', f3(c.in), '-t', f3(c.out - c.in + 0.25)];
    const idx = m.kind === 'image'
      ? addInput([...DEC, '-loop', '1', '-framerate', String(FPS), '-t', f3(dur + 1), '-i', m.path])
      : addInput([...DEC, '-an', ...span, '-i', m.path]);

    const vf = ['setpts=PTS-STARTPTS'];
    // Smoothing and color grading run at the smaller of the clip's size and the export size: there
    // they cost far less time and memory (FFmpeg keeps each clip's working frames until the end).
    const fit = `scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos`;
    const shrinkFirst = (m.width || W) * (m.height || H) > W * H;
    if (shrinkFirst) vf.push(fit);
    // Smooth slow motion: make the missing in-between frames.
    const sm = m.kind === 'video' ? slowmoSmoothing(c, m, FPS) : null;
    if (sm?.mode === 'flow') vf.push(`minterpolate=fps=${sm.rate}:mi_mode=mci:mc_mode=obmc:me_mode=bilat:scd=none`);
    else if (sm) vf.push(`framerate=fps=${sm.rate}:interp_start=0:interp_end=255:scene=100`);
    if (speed !== 1) vf.push(`setpts=PTS/${speed}`);
    vf.push(`fps=${FPS}`);
    const look = c.look;
    const lut = lutFor(look);
    if (lut) vf.push(`lut3d=file=${lut}`, 'format=yuv420p');
    if (!shrinkFirst) vf.push(fit);
    // Side bars get the graded black, as in the preview (which grades the whole frame).
    vf.push(`pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=${lut ? hex(makeColorFn(look)(0, 0, 0)) : 'black'}`, 'setsar=1');
    if (look?.vignette > 0) vf.push(`vignette=angle=${vignetteAngle(look.vignette).toFixed(4)}`);
    if (look?.grain > 0) vf.push(`noise=alls=${Math.round(look.grain * 28)}:allf=t`);
    const bar = letterboxBar(look, W, H);
    if (bar > 0) vf.push(`drawbox=x=0:y=0:w=iw:h=${bar}:color=black:t=fill`, `drawbox=x=0:y=ih-${bar}:w=iw:h=${bar}:color=black:t=fill`);
    vf.push('tpad=stop_mode=clone:stop_duration=2', `trim=duration=${f3(dur)}`, 'setpts=PTS-STARTPTS');
    if (c.fadeIn > 0) vf.push(`fade=t=in:st=0:d=${f3(c.fadeIn)}`);
    if (c.fadeOut > 0) vf.push(`fade=t=out:st=${f3(dur - c.fadeOut)}:d=${f3(c.fadeOut)}`);
    vf.push('format=yuv420p', 'settb=AVTB');
    g.push(`[${idx}:v]${vf.join(',')}[v${i}]`);

    const snd = clipSound(c, dur);
    if (m.kind === 'video' && m.hasAudio && !c.muted && c.volume > 0 && snd.mode !== 'none') {
      const af = ['asetpts=PTS-STARTPTS'];
      if (snd.mode === 'stretch') af.push(...atempoChain(speed));
      else af.push(`atrim=duration=${f3(snd.len)}`); // real-time sound, then silence while the slow motion finishes
      af.push(AFMT, `volume=${c.volume}`, 'apad', `atrim=duration=${f3(dur)}`, 'asetpts=PTS-STARTPTS');
      if (c.fadeIn > 0) af.push(`afade=t=in:st=0:d=${f3(Math.min(c.fadeIn, snd.len))}`);
      if (c.fadeOut > 0) af.push(`afade=t=out:st=${f3(Math.max(0, snd.len - c.fadeOut))}:d=${f3(Math.min(c.fadeOut, snd.len))}`);
      // The sound has its own input. Sharing one, FFmpeg decodes a clip's picture whenever the mix
      // reads its sound, and those frames wait in memory until the picture is needed: gigabytes at 4K.
      const ai = addInput(['-vn', ...span, '-i', m.path]);
      g.push(`[${ai}:a]${af.join(',')}[a${i}]`);
    } else {
      g.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${f3(dur)},${AFMT}[a${i}]`);
    }
  });

  let cv, ca;
  if (lay.entries.length) {
    cv = 'v0'; ca = 'a0';
    for (let i = 1; i < lay.entries.length; i++) {
      const e = lay.entries[i];
      if (e.tIn > 0) {
        g.push(`[${cv}][v${i}]xfade=transition=${e.clip.transition.type}:duration=${f3(e.tIn)}:offset=${f3(e.start)}[vx${i}]`);
        g.push(`[${ca}][a${i}]acrossfade=d=${f3(e.tIn)}:c1=tri:c2=tri[ax${i}]`);
      } else {
        g.push(`[${cv}][${ca}][v${i}][a${i}]concat=n=2:v=1:a=1[vx${i}][ax${i}]`);
      }
      cv = `vx${i}`; ca = `ax${i}`;
    }
    if (lay.mainEnd < total - 0.001) {
      g.push(`[${cv}]tpad=stop_mode=add:stop_duration=${f3(total - lay.mainEnd + 0.1)}:color=black,trim=duration=${f3(total)}[vpad]`);
      cv = 'vpad';
    }
    g.push(`[${ca}]apad,atrim=duration=${f3(total)}[apad]`);
    ca = 'apad';
  } else {
    g.push(`color=c=black:s=${W}x${H}:r=${FPS}:d=${f3(total)},format=yuv420p[vbase]`);
    g.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${f3(total)},${AFMT}[abase]`);
    cv = 'vbase'; ca = 'abase';
  }

  // Audio track. Sound separated from a video clip joins the main sound (music ducks under it);
  // music and voice-overs are mixed on top, optionally ducking under the main sound.
  const live = p.audio.filter((a) => !a.muted && a.volume > 0 && p.media[a.mediaId]);
  const voice = live.filter((a) => a.fromClip);
  const music = live.filter((a) => !a.fromClip);
  let n = 0;
  const track = (a) => {
    const m = p.media[a.mediaId];
    const len = a.out - a.in;
    const idx = addInput(['-vn', '-ss', f3(a.in), '-t', f3(len), '-i', m.path]);
    const af = ['asetpts=PTS-STARTPTS', AFMT, `volume=${a.volume}`];
    if (a.fadeIn > 0) af.push(`afade=t=in:st=0:d=${f3(Math.min(a.fadeIn, len))}`);
    if (a.fadeOut > 0) af.push(`afade=t=out:st=${f3(Math.max(0, len - a.fadeOut))}:d=${f3(Math.min(a.fadeOut, len))}`);
    const ms = Math.round(a.start * 1000);
    if (ms > 0) af.push(`adelay=delays=${ms}:all=1`);
    const label = `m${n++}`;
    g.push(`[${idx}:a]${af.join(',')}[${label}]`);
    return label;
  };
  if (voice.length) {
    const labels = voice.map(track);
    g.push(`[${ca}]${labels.map((l) => `[${l}]`).join('')}amix=inputs=${labels.length + 1}:duration=first:dropout_transition=0:normalize=0[avoice]`);
    ca = 'avoice';
  }
  const ducks = music.filter((a) => a.duck).length;
  if (music.length) {
    if (ducks) {
      g.push(`[${ca}]asplit=${ducks + 1}[amain]${Array.from({ length: ducks }, (_, k) => `[sc${k}]`).join('')}`);
      ca = 'amain';
    }
    let k = 0;
    const mixIn = [`[${ca}]`];
    music.forEach((a) => {
      const j = track(a).slice(1);
      if (a.duck) {
        g.push(`[m${j}][sc${k}]sidechaincompress=threshold=0.02:ratio=8:attack=20:release=400:makeup=1[md${j}]`);
        mixIn.push(`[md${j}]`);
        k++;
      } else mixIn.push(`[m${j}]`);
    });
    g.push(`${mixIn.join('')}amix=inputs=${mixIn.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.97[amix]`);
    ca = 'amix';
  }

  // Text + caption overlay (PNG segments drawn by the editor's own text renderer).
  if (overlay?.length) {
    const lines = ['ffconcat version 1.0'];
    for (const s of overlay) { lines.push(`file '${s.file}'`, `duration ${f3(s.duration)}`); }
    lines.push(`file '${overlay[overlay.length - 1].file}'`);
    files['overlay.ffconcat'] = lines.join('\n') + '\n';
    const idx = addInput([...DEC, '-f', 'concat', '-safe', '0', '-i', 'overlay.ffconcat']); // relative to the job folder
    g.push(`[${idx}:v]format=rgba,setpts=PTS-STARTPTS[ovl]`);
    g.push(`[${cv}][ovl]overlay=0:0:eof_action=pass:format=auto,format=yuv420p[vout]`);
    cv = 'vout';
  }

  return { inputs, graph: g.join(';\n'), maps: ['-map', `[${cv}]`, '-map', `[${ca}]`], files, total, W, H, FPS };
}

const exists = (f) => fsp.access(f).then(() => true, () => false);

export async function exportProject(p, opts, { onProgress, signal } = {}) {
  for (const c of p.main) {
    const m = p.media[c.mediaId];
    if (m && !(await exists(m.path))) throw new Error(`Source file is missing: ${m.path}`);
  }
  const cmd = buildExportCommand(p, opts);
  for (const [name, text] of Object.entries(cmd.files)) await fsp.writeFile(path.join(opts.jobDir, name), text);
  const q = QUALITY[opts.quality] || QUALITY.standard;
  const enc = await h264Args(q, { gpu: !!opts.gpu, width: cmd.W, height: cmd.H, fps: cmd.FPS });
  const args = [
    ...cmd.inputs,
    ...(await filterGraphArgs(cmd.graph, opts.jobDir)),
    ...cmd.maps,
    ...enc.args, '-pix_fmt', 'yuv420p', '-r', String(cmd.FPS),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-t', f3(cmd.total), '-movflags', '+faststart', opts.outFile,
  ];
  await fsp.mkdir(path.dirname(opts.outFile), { recursive: true });
  await runFFmpeg(args, { cwd: opts.jobDir, onProgress, signal, duration: cmd.total });
  return { outFile: opts.outFile, duration: cmd.total, gpu: enc.gpu };
}
