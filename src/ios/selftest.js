// A check of the real app on an iPhone/iPad simulator, run by the cloud build (it launches the
// app with EMBER_SELFTEST=1). It makes a clip with FFmpeg, imports it, edits, exports and
// checks the result, then writes selftest.json into the app's Documents folder.
import * as ops from '../shared/ops.js';
import { createProject, layout } from '../shared/model.js';

export async function run({ info, handlers: h, startupErrors }) {
  const results = [];
  const step = async (name, fn) => {
    const t = Date.now();
    try { results.push({ name, ok: true, detail: (await fn()) ?? 'ok', ms: Date.now() - t }); }
    catch (e) { results.push({ name, ok: false, detail: String(e?.message || e), ms: Date.now() - t }); }
  };
  const P = await import('./paths.js');
  const { runFFmpeg, probe } = await import('./ffmpeg.js');
  const S = await import('../main/settings.js');
  const dir = `${P.CACHE_DIR}/selftest`;
  let clip, project;

  await step('Secure context and Web Crypto (needed to unlock synced keys)', () => {
    if (!window.isSecureContext || !crypto?.subtle) throw new Error(`secure=${window.isSecureContext} subtle=${!!crypto?.subtle}`);
  });
  await step('FFmpeg makes a clip with Apple\'s video encoder', async () => {
    const { mkdir } = await import('./fs.js');
    await mkdir(dir);
    await runFFmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=4', '-f', 'lavfi', '-i', 'sine=f=440:d=4',
      '-c:v', 'h264_videotoolbox', '-b:v', '4M', '-allow_sw', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', `${dir}/Test clip.mp4`]);
    const i = await probe(`${dir}/Test clip.mp4`);
    return `${i.streams.map((s) => s.codec_name).join('+')} ${Number(i.format.duration).toFixed(2)}s`;
  });
  await step('Import copies the clip into the Emberline folder and reads it', async () => {
    const [m] = await h['media:import']([`${dir}/Test clip.mp4`]);
    if (m.error) throw new Error(m.error);
    if (!m.path.startsWith(P.MEDIA_DIR)) throw new Error(`not in Media: ${m.path}`);
    if (m.kind !== 'video' || !m.hasAudio || Math.abs(m.duration - 4) > 0.2) throw new Error(JSON.stringify(m));
    clip = m;
    return `${m.width}x${m.height} ${m.duration}s ${m.codec}`;
  });
  await step('Thumbnails and waveform are made', async () => {
    const patch = await new Promise((resolve, reject) => {
      const off = window.ember.on('media:update', ({ id, patch: p }) => { if (id === clip.id && p.peaks) { off(); resolve(p); } });
      setTimeout(() => { off(); reject(new Error('timed out')); }, 60000);
      h['media:prepare']([clip]);
    });
    return patch.peaks.split('/').pop();
  });
  await step('Edit: two clips, slow motion, cinematic look, crossfade', async () => {
    project = createProject('Self test');
    ops.addMedia(project, clip);
    ops.insertClip(project, { mediaId: clip.id });
    ops.insertClip(project, { mediaId: clip.id });
    ops.setSpeedRange(project, { start: 1, end: 2, speed: 0.5 });
    ops.setLook(project, { clipIds: 'all', preset: 'cinematic' });
    ops.setTransition(project, { clipIds: 'all', type: 'fade', duration: 0.5 });
    return `${project.main.length} clips, ${layout(project).duration.toFixed(2)}s`;
  });
  await step('Export makes a real MP4 on the device', async () => {
    const { jobId } = await h['export:begin']();
    const outFile = `${P.EXPORTS_DIR}/Self test.mp4`;
    const res = await h['export:run']({ jobId, project, outFile, quality: 'draft', width: 1280, height: 720, fps: 30, overlay: null });
    const i = await probe(res.outFile);
    const want = layout(project).duration;
    const got = Number(i.format.duration);
    const v = i.streams.find((s) => s.codec_type === 'video');
    if (!v || !i.streams.some((s) => s.codec_type === 'audio') || Math.abs(got - want) > 0.3) throw new Error(`${got}s vs ${want}s, ${i.streams.map((s) => s.codec_name)}`);
    return `${v.width}x${v.height} ${v.codec_name}, ${got.toFixed(2)}s (timeline ${want.toFixed(2)}s)`;
  });
  await step('Project saves into Emberline/Projects and opens again', async () => {
    const r = await h['project:autosave']({ project, file: null, dirty: true });
    const back = await h['project:open'](r.file);
    const m = back.project.media[clip.id];
    if (back.project.main.length !== project.main.length || !m || m.missing) throw new Error(`${back.project.main.length} clips, media ${JSON.stringify(m)}`);
    return r.file.split('/').pop();
  });
  // (Skipped when testing on the PC, whose WebKit build can't draw video frames at all.)
  if (info.selfTest !== 'pc') await step('Preview shows the video', async () => {
    const { store, ctx } = window.__ember;
    store.load(project, null);
    await new Promise((r) => setTimeout(r, 300));
    ctx.seek(1);
    const gl = document.querySelector('canvas.gl');
    const probe = document.createElement('canvas');
    probe.width = 32; probe.height = 18;
    const g = probe.getContext('2d', { willReadFrequently: true });
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 250));
      g.drawImage(gl, 0, 0, 32, 18);
      const d = g.getImageData(0, 0, 32, 18).data;
      let lit = 0;
      for (let k = 0; k < d.length; k += 4) if (d[k] + d[k + 1] + d[k + 2] > 60) lit++;
      if (lit > 100) return `${lit}/576 pixels lit, ${gl.width}x${gl.height}`;
    }
    // Still black: report where the video got stuck, and try the same file in a plain video element.
    const { player } = window.__ember;
    const slot = (player.slots || []).find((s) => s.src);
    const v = (el) => el && `ready ${el.readyState}, net ${el.networkState}, err ${el.error ? el.error.code + ' ' + (el.error.message || '') : '-'}, ${el.videoWidth}x${el.videoHeight}, t ${el.currentTime.toFixed(2)}`;
    const url = slot?.src || window.ember.mediaUrl(project.media[project.main[0].mediaId].path);
    let range = '';
    try { const r = await fetch(url, { headers: { Range: 'bytes=0-1' } }); range = `${r.status} ${r.headers.get('content-type')}`; } catch (e) { range = 'fetch failed: ' + e.message; }
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const once = (el, ev, ms) => new Promise((r) => { el.addEventListener(ev, r, { once: true }); setTimeout(r, ms); });
    const lit = (src) => { try { g.clearRect(0, 0, 32, 18); g.drawImage(src, 0, 0, 32, 18); const d = g.getImageData(0, 0, 32, 18).data; let n = 0; for (let k = 0; k < d.length; k += 4) if (d[k] + d[k + 1] + d[k + 2] > 60) n++; return n; } catch (e) { return 'x:' + e.name; } };
    const glLit = (src) => {
      try {
        const c = document.createElement('canvas'); c.width = 32; c.height = 18;
        const x = c.getContext('webgl2'); const t = x.createTexture(); x.bindTexture(x.TEXTURE_2D, t);
        x.texImage2D(x.TEXTURE_2D, 0, x.RGBA, x.RGBA, x.UNSIGNED_BYTE, src);
        const fb = x.createFramebuffer(); x.bindFramebuffer(x.FRAMEBUFFER, fb); x.framebufferTexture2D(x.FRAMEBUFFER, x.COLOR_ATTACHMENT0, x.TEXTURE_2D, t, 0);
        const px = new Uint8Array(4 * 16); x.readPixels(src.videoWidth / 2 | 0, src.videoHeight / 2 | 0, 4, 4, x.RGBA, x.UNSIGNED_BYTE, px);
        let n = 0; for (let k = 0; k < px.length; k += 4) if (px[k] + px[k + 1] + px[k + 2] > 60) n++; return n + '/16';
      } catch (e) { return 'x:' + e.name; }
    };
    const tries = [];
    const note = (label, value, el) => tries.push(`${label}=${value}(r${el.readyState})`);
    const el = document.createElement('video');
    el.playsInline = true; el.muted = true; el.preload = 'auto'; el.src = url;
    await once(el, 'loadedmetadata', 6000);
    note('meta', lit(el), el);
    await once(el, 'loadeddata', 3000); note('data', lit(el), el);
    await wait(1000); note('1s', lit(el), el);
    el.currentTime = 1; await once(el, 'seeked', 3000); note('seek', lit(el), el);
    await wait(500); note('seek+.5', lit(el), el); note('gl', glLit(el), el);
    try { const b = await createImageBitmap(el); note('bitmap', lit(b), el); } catch (e) { note('bitmap', 'x:' + e.name, el); }
    try { const f = new VideoFrame(el); note('frame', lit(f), el); f.close(); } catch (e) { note('frame', 'x:' + e.name, el); }
    try { await Promise.race([el.play(), wait(3000)]); } catch (e) { note('play', 'x:' + e.name, el); }
    await wait(700); note('playing', lit(el), el); note('glPlaying', glLit(el), el);
    if (el.requestVideoFrameCallback) { await Promise.race([new Promise((r) => el.requestVideoFrameCallback(r)), wait(2000)]); note('rvfc', lit(el), el); }
    el.pause();
    Object.assign(el.style, { position: 'fixed', left: '0', top: '0', width: '160px', height: '90px', zIndex: 99999 });
    document.body.append(el);
    el.currentTime = 2; await once(el, 'seeked', 3000); await wait(500); note('inPage', lit(el), el);
    el.remove();
    throw new Error(`still black after 15 s. Status: ${player.status || '-'}. Audio: ${player.ac?.state || 'none'}. Preview video: ${v(slot?.el) || 'none'}. Range ${range}. Tries: ${tries.join(' ')}`);
  });
  await step('Keys are kept in the Keychain', async () => {
    S.setSecret('selftestKey', 'kept');
    await new Promise((r) => setTimeout(r, 500));
    const { Native } = await import('./native.js');
    const v = JSON.parse((await Native.keychainGet({ key: 'secrets' })).value || '{}');
    S.setSecret('selftestKey', null);
    if (v.selftestKey !== 'kept') throw new Error('not saved');
  });
  await step('A wrong pairing code is refused', async () => {
    try { await h['sync:pair']('hello'); } catch (e) { return e.message.slice(0, 40); }
    throw new Error('accepted');
  });
  await step('Music library search (internet)', async () => {
    const r = await h['music:search']({ query: 'cinematic' });
    const sources = [...new Set(r.tracks.map((t) => t.provider))];
    if (!r.tracks.length) throw new Error(r.note || 'no tracks');
    return `${r.tracks.length} tracks from ${sources.join(', ')}`;
  });
  await step('Editor screen started without errors', async () => {
    await new Promise((r) => setTimeout(r, 1500));
    const n = document.querySelectorAll('#app *').length;
    if (n < 50) throw new Error(`only ${n} elements`);
    if (startupErrors.length) throw new Error(startupErrors.join(' | '));
    return `${n} elements, ${innerWidth}x${innerHeight}`;
  });

  // Leave the editor showing the test project, so the cloud build's screenshot shows the preview.
  try {
    document.querySelectorAll('.modal-back').forEach((m) => m.remove());
    window.__ember.store.load(project, null);
    await new Promise((r) => setTimeout(r, 300));
    window.__ember.ctx.seek(1);
    await new Promise((r) => setTimeout(r, 1500));
  } catch { /* the report matters more than the picture */ }

  const report = { device: info.device, version: info.version, at: new Date().toISOString(), passed: results.filter((r) => r.ok).length, total: results.length, results };
  const { writeFile } = await import('./fs.js');
  await writeFile(`${info.documents}/selftest.json`, JSON.stringify(report, null, 2));
  console.log(`EMBERLINE SELFTEST ${report.passed}/${report.total}`);
}
