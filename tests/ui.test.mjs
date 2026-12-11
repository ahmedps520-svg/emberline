// End-to-end UI test: launches the real Emberline window in a sandbox folder, imports
// generated clips, edits, plays the preview, saves, and exports an MP4 through the UI.
// Run: npm run test:ui   (screenshots go to tests/out)
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { runFFmpeg, probe } from '../src/main/ffmpeg.js';
import { startFakeMusic } from './fixtures/fake-music.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'tests', 'out');
fs.mkdirSync(OUT, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ember-ui-'));
const f = (n) => path.join(tmp, n);
const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? `  — ${info}` : ''}`); };

console.log('Making test media…');
await runFFmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=6', '-f', 'lavfi', '-i', "aevalsrc='if(between(t,2,3.5),0,0.4*sin(2*PI*440*t))':s=48000:d=6",
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', f('Beach walk.mp4')]);
await runFFmpeg(['-f', 'lavfi', '-i', 'mandelbrot=s=1280x720:r=25', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f('City lights.mp4')]);
await runFFmpeg(['-f', 'lavfi', '-i', 'testsrc=s=800x600', '-frames:v', '1', f('Photo.png')]);
await runFFmpeg(['-f', 'lavfi', '-i', 'sine=f=220:d=20', '-c:a', 'libmp3lame', '-q:a', '5', f('Music.mp3')]);

const music = await startFakeMusic(f('Music.mp3')); // stand-in for the online music library
const app = await electron.launch({
  executablePath: require('electron'),
  args: [ROOT],
  env: { ...process.env, ...music.env, EMBERLINE_DATA_DIR: f('data'), EMBERLINE_USER_DIR: f('user') },
});
const errors = [];
const page = await app.firstWindow();
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.setViewportSize?.({ width: 1600, height: 960 }).catch(() => {});
await page.waitForSelector('.welcome-modal', { timeout: 20000 });
await page.waitForTimeout(600);
await page.screenshot({ path: path.join(OUT, '1-welcome.png') });
check('Welcome screen shows on first run', true);
await page.click('.welcome-modal .modal-foot .primary');
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(OUT, '2-empty.png') });

const E = (fn, arg) => page.evaluate(fn, arg);

// ------------------------------------------------------------ import
await E((paths) => window.__ember.ctx.importFiles(paths), [f('Beach walk.mp4'), f('City lights.mp4'), f('Photo.png'), f('Music.mp3')]);
await page.waitForFunction(() => {
  const { store } = window.__ember;
  const media = Object.values(store.project.media);
  return media.length === 4 && media.every((m) => m.kind === 'audio' || store.rt(m.id).thumb);
}, null, { timeout: 60000 });
let s = await E(() => { const p = window.__ember.store.project; return { main: p.main.length, audio: p.audio.length, dur: window.__ember.store.duration, w: p.settings.width, h: p.settings.height }; });
check('Import puts clips on the timeline', s.main === 3 && s.audio === 1, JSON.stringify(s));
check('Project format follows the first clip (720p)', s.w === 1280 && s.h === 720, `${s.w}x${s.h}`);
await page.waitForTimeout(1500);
await page.screenshot({ path: path.join(OUT, '3-imported.png') });

// ------------------------------------------------------------ preview renders real pixels
await E(() => window.__ember.ctx.seek(1));
await page.waitForTimeout(1200);
const px = await E(() => {
  const c = document.querySelector('canvas.gl');
  const g = document.createElement('canvas'); g.width = 32; g.height = 18;
  const x = g.getContext('2d'); x.drawImage(c, 0, 0, 32, 18);
  const d = x.getImageData(0, 0, 32, 18).data; let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
  return sum / (d.length / 4) / 3;
});
check('Preview shows the video frame', px > 20, `avg brightness ${px.toFixed(1)}`);

// ------------------------------------------------------------ playback
const t0 = await E(() => window.__ember.store.playhead);
await page.keyboard.press('Space');
await page.waitForTimeout(1500);
await page.keyboard.press('Space');
const t1 = await E(() => window.__ember.store.playhead);
check('Space plays and pauses the preview', t1 - t0 > 0.8, `${t0.toFixed(2)} → ${t1.toFixed(2)}`);

// ------------------------------------------------------------ editing through the UI
await E(() => window.__ember.ctx.seek(2.5));
await page.keyboard.press('s');
s = await E(() => window.__ember.store.project.main.length);
check('S splits the clip at the playhead', s === 4, `${s} clips`);
await page.keyboard.press('Control+z');
s = await E(() => window.__ember.store.project.main.length);
check('Ctrl+Z undoes the split', s === 3);
await page.keyboard.press('Control+Shift+z');
s = await E(() => window.__ember.store.project.main.length);
check('Ctrl+Shift+Z redoes it', s === 4);

// Looks panel: apply Cinematic to all clips
await page.click('.rail-btn[data-panel="looks"]');
await E(() => window.__ember.store.select(null));
await page.waitForTimeout(500);
await page.click('.look-tile:has-text("Cinematic")');
s = await E(() => window.__ember.store.project.main.every((c) => c.look?.preset === 'cinematic'));
check('Looks panel grades every clip', s);
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(OUT, '4-looks.png') });

// Transitions panel
await page.click('.rail-btn[data-panel="transitions"]');
await page.click('.trans-tile:has-text("Crossfade")');
s = await E(() => window.__ember.store.project.main.slice(1).every((c) => c.transition?.type === 'fade'));
check('Transitions panel adds crossfades', s);

// Text panel: add a title
await page.click('.rail-btn[data-panel="text"]');
await E(() => window.__ember.ctx.seek(0.5));
await page.click('.text-preset >> nth=0');
s = await E(() => ({ n: window.__ember.store.project.texts.length, sel: window.__ember.store.selection?.type }));
check('Text preset adds a title and opens its properties', s.n === 1 && s.sel === 'text', JSON.stringify(s));
await page.fill('textarea.text-edit', 'Summer Trip');
await page.locator('textarea.text-edit').blur();
s = await E(() => window.__ember.store.project.texts[0].text);
check('Typing in Properties changes the title', s === 'Summer Trip', s);

// Select first clip on the timeline and slow it down via Properties
await page.click('.item.clip >> nth=0', { position: { x: 30, y: 40 } });
await page.waitForSelector('.rt-pane.inspector .segmented button:has-text("0.5×")');
await page.click('.rt-pane.inspector .segmented button:has-text("0.5×")');
s = await E(() => window.__ember.store.project.main[0].speed);
check('Clip speed buttons work (slow motion)', s === 0.5, `speed ${s}`);
await page.waitForSelector('#insp-slowmo');
const slowUi = await page.textContent('#insp-slowmo');
check('Slowed clips show sound and smoothness choices', /Normal speed/.test(slowUi) && /Motion blur/.test(slowUi) && /Optical flow/.test(slowUi), slowUi.slice(0, 120));
const clip0 = () => E(() => { const c = window.__ember.store.project.main[0]; return { smooth: c.smooth, slowmoAudio: c.slowmoAudio, muted: c.muted }; });
check('Slow motion is smoothed with motion blur and keeps real-time sound by default', JSON.stringify(await clip0()) === JSON.stringify({ smooth: 'blend', slowmoAudio: 'normal', muted: false }));
await page.click('#insp-slowmo button:has-text("Optical flow")');
await page.waitForFunction(() => window.__ember.store.project.main[0].smooth === 'flow');
await page.waitForFunction(() => /longer for this clip/.test(document.querySelector('#insp-slowmo')?.textContent), null, { timeout: 3000 }).catch(() => {}); // Properties redraws on the next frame
const flowHint = await page.textContent('#insp-slowmo');
check('Optical flow can be picked, and says it makes the export slower', /longer for this clip/.test(flowHint), flowHint.match(/the export takes[^.]*/)?.[0]);
await page.screenshot({ path: path.join(OUT, '5-slowmo.png') });
await page.click('#insp-slowmo button:has-text("Muted")');
await page.click('#insp-slowmo button:has-text("Motion blur")');
await page.waitForFunction(() => window.__ember.store.project.main[0].smooth === 'blend');
check('Sound during slow motion can be muted', (await clip0()).slowmoAudio === 'mute');
await page.click('#insp-slowmo button:has-text("Normal speed")');

await page.click('#detach-audio');
s = await E(() => { const p = window.__ember.store.project; const a = p.audio.find((x) => x.fromClip); return { muted: p.main[0].muted, voice: !!a, sel: window.__ember.store.selection?.type, len: a && a.out - a.in, clipLen: p.main[0].out - p.main[0].in }; });
check('“Separate audio from video” moves the sound to its own track', s.muted && s.voice && s.sel === 'audio' && Math.abs(s.len - s.clipLen) < 0.05, JSON.stringify(s));
check('Separated sound is labelled in Properties', /Sound from a video clip/.test(await page.textContent('.rt-pane.inspector')));
await page.waitForTimeout(600);
await page.screenshot({ path: path.join(OUT, '5-edited.png') });

// ------------------------------------------------------------ music library
await page.click('.rail-btn[data-panel="music"]');
await page.waitForFunction(() => document.querySelectorAll('.music-list .track').length >= 10, null, { timeout: 20000 });
const rows = await page.$$eval('.music-list .track', (els) => els.map((e) => ({ title: e.querySelector('b').textContent, badge: e.querySelector('.license-badge').textContent, src: e.querySelector('.src').textContent })));
check('Music panel opens with cinematic tracks from both sources', rows.some((r) => r.src === 'Incompetech') && rows.some((r) => r.src === 'Jamendo') && rows[0].title.startsWith('Score'), `${rows.length} tracks`);
check('Each track shows whether it can be used in monetized videos', rows.every((r) => /Monetize OK|Non-commercial/.test(r.badge)));
await page.click('.mood-chips .chip:has-text("Chill")');
await page.waitForFunction(() => document.querySelector('.mood-chips .chip.on')?.textContent === 'Chill' && document.querySelectorAll('.music-list .track').length >= 10);
await page.click('.music-list .track >> nth=0 >> .play-btn');
await page.waitForFunction(() => parseFloat(document.querySelector('.track.playing .track-progress i')?.style.width || '0') > 0, null, { timeout: 15000 });
check('Tracks can be previewed before adding', music.hits.some((h) => /mp3-royaltyfree|files/.test(h)));
await page.screenshot({ path: path.join(OUT, '6-music.png') });
await page.click('.music-list .track >> nth=0 >> .play-btn'); // stop
const nAudio = await E(() => window.__ember.store.project.audio.length);
await page.click('.music-list .track >> nth=1 >> .add-music');
await page.waitForFunction((n) => window.__ember.store.project.audio.length === n + 1, nAudio, { timeout: 30000 });
s = await E(() => { const p = window.__ember.store.project; const a = p.audio.at(-1); const m = p.media[a.mediaId]; return { credit: m.credit, sel: window.__ember.store.selection?.id === a.id, duck: a.duck, file: m.path }; });
check('Add downloads the track to the Music Library and puts it on the timeline', !!s.credit && s.sel && s.file.startsWith(f('user/Music Library')) && fs.existsSync(s.file), s.file);
check('Music ducks under the separated voice', s.duck === true);
const added = s.credit;
await page.waitForSelector('.rt-pane.inspector .credit-box');
check('Properties shows the music credit with a copy button', (await page.textContent('.credit-box')).includes(s.credit.attribution.split('\n')[0]) && !!(await page.$('.rt-pane.inspector button:has-text("Copy credit")')));
check('The added track is marked as used', (await page.$$('.music-list .used-badge')).length >= 1);

// ------------------------------------------------------------ assistant without a key
await page.click('.rt-tab:has-text("Assistant")');
await page.fill('.chat-input', 'cut the silences');
await page.keyboard.press('Enter');
await page.waitForSelector('.msg.assistant .btn:has-text("Open settings")', { timeout: 5000 });
check('Assistant asks for the Claude key when none is saved', true);
await page.screenshot({ path: path.join(OUT, '6-assistant.png') });

// ------------------------------------------------------------ AI Studio (not connected)
await page.click('.rail-btn[data-panel="vfx"]');
await page.waitForSelector('.hf-connect', { timeout: 15000 });
check('AI Studio offers to connect Higgsfield', true);
const lit = await page.$$eval('.rail-btn.on', (els) => els.map((e) => e.dataset.panel));
check('Only the open panel is highlighted in the sidebar', lit.length === 1 && lit[0] === 'vfx', lit.join(','));
await page.screenshot({ path: path.join(OUT, '7-ai-studio.png') });

// ------------------------------------------------------------ settings
await page.click('.topbar .icon-btn[title="Settings"]');
await page.waitForSelector('.settings .set-card');
await page.waitForTimeout(800);
await page.screenshot({ path: path.join(OUT, '8-settings.png') });
check('Settings window opens', true);
await page.keyboard.press('Escape');
await page.waitForSelector('.modal-back', { state: 'detached' });

// ------------------------------------------------------------ save + export through the real buttons
const projFile = f('user/Projects/Test.ember');
const outFile = f('user/Exports/Test export.mp4');
await app.evaluate(({ dialog }, files) => {
  dialog.showSaveDialog = async (_w, opts) => ({ canceled: false, filePath: /ember/.test(JSON.stringify(opts.filters)) ? files.proj : files.out });
}, { proj: projFile, out: outFile });
// Projects save themselves into Emberline/Projects (named after the project).
await page.waitForFunction(() => !window.__ember.store.dirty && window.__ember.store.file, null, { timeout: 10000 });
const autoFile = await page.evaluate(() => window.__ember.store.file);
const saved = JSON.parse(fs.readFileSync(autoFile, 'utf8'));
check('The project saves itself into the Projects folder', path.dirname(autoFile) === f('user/Projects') && saved.main.length === 4 && saved.savedBy === 'PC', path.basename(autoFile));
check('Media inside the Emberline folder is stored relative to it (works on every device)', Object.values(saved.media).some((m) => m.rel === 'Music Library/Jamendo/chill track 0 - Artist 0.mp3'));
// "Save a copy…" asks where.
await page.keyboard.press('Control+Shift+s');
await page.waitForFunction((f) => window.__ember.store.file === f, projFile, { timeout: 10000 });
check('Save a copy… writes the project where you choose', fs.existsSync(projFile));

await page.click('.export-btn');
await page.waitForSelector('.export-form');
await page.screenshot({ path: path.join(OUT, '9-export-dialog.png') });
await page.click('.modal-foot .primary:has-text("Export")');
await page.waitForSelector('.export-done', { timeout: 240000 });
await page.screenshot({ path: path.join(OUT, '10-export-done.png') });
const info = await probe(outFile);
const v = info.streams.find((x) => x.codec_type === 'video');
const a = info.streams.find((x) => x.codec_type === 'audio');
const expected = await E(() => window.__ember.store.duration);
const got = Number(info.format.duration);
check('Export makes a real MP4 with video + audio', !!v && !!a, `${v?.width}x${v?.height} ${v?.codec_name}/${a?.codec_name}`);
check('Exported length matches the timeline', Math.abs(got - expected) < 0.25, `${got.toFixed(2)}s vs ${expected.toFixed(2)}s`);
const creditsFile = f('user/Exports/Test export - music credits.txt');
const credits = fs.existsSync(creditsFile) ? fs.readFileSync(creditsFile, 'utf8') : '';
check('Music credits are saved next to the export', credits.includes(added.attribution) && /paste these/.test(credits), credits.split('\n')[2]);
check('The finished-export window points to the credits', !!(await page.$('.modal-foot button:has-text("Open music credits")')));
await page.keyboard.press('Escape');

// ------------------------------------------------------------ autosave → restore after restart
await page.waitForTimeout(2000);
await app.close();
const app2 = await electron.launch({ executablePath: require('electron'), args: [ROOT], env: { ...process.env, EMBERLINE_DATA_DIR: f('data'), EMBERLINE_USER_DIR: f('user') } });
const page2 = await app2.firstWindow();
await page2.waitForFunction(() => window.__ember?.store.project.main.length > 0, null, { timeout: 20000 });
s = await page2.evaluate(() => ({ clips: window.__ember.store.project.main.length, text: window.__ember.store.project.texts[0]?.text }));
check('Your session comes back after closing and reopening', s.clips === 4 && s.text === 'Summer Trip', JSON.stringify(s));
await page2.waitForTimeout(1500);
await page2.screenshot({ path: path.join(OUT, '11-restored.png') });
await app2.close();
music.close();

const real = errors.filter((e) => !/Autofill|DevTools/.test(e));
check('No errors in the window', real.length === 0, real.slice(0, 5).join(' | '));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots: ${OUT}`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
