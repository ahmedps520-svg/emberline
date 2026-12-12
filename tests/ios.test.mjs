// The iPhone/iPad app, tested on this PC. The app's web code is built exactly as for the phone,
// except that its iOS side is a stand-in (tests/fake-ios) using real files and the real FFmpeg.
// It runs in WebKit (the engine inside Safari and every iOS app) and checks:
//  • the in-app self-test (import, edit, export, save, Keychain…), the same one the cloud build
//    runs on the iPhone simulator;
//  • that the PC and the phone share projects, clips and keys through one iCloud Drive folder;
//  • the editor on iPhone and iPad screen sizes (screenshots go to tests/out).
// Run: npm run test:ios
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { webkit } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'tests', 'out');
fs.mkdirSync(OUT, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ember-ios-'));
const ICLOUD = path.join(tmp, 'iCloudDrive', 'Emberline');

// The PC, sharing the same "iCloud Drive" folder (set before any app code loads).
process.env.EMBERLINE_DATA_DIR = path.join(tmp, 'PC', 'data');
process.env.EMBERLINE_USER_DIR = ICLOUD;
process.env.EMBERLINE_SYNC = '1';

const { runFFmpeg } = await import('../src/main/ffmpeg.js');
const { ensureDirs } = await import('../src/main/paths.js');
const S = await import('../src/main/settings.js');
const K = await import('../src/main/keysync.js');
const L = await import('../src/main/library.js');
const { analyze } = await import('../src/main/media.js');
const { buildIosWeb } = await import('../scripts/build-ios-web.mjs');
const { startFakeIOS } = await import('./fake-ios/server.mjs');

const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? `  — ${info}` : ''}`); };
const f = (n) => path.join(tmp, n);

/** WebKit as installed for Playwright (any build will do). */
function webkitExe() {
  const base = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  const dir = fs.existsSync(base) && fs.readdirSync(base).filter((d) => /^webkit-\d+$/.test(d)).sort().pop();
  const exe = dir && path.join(base, dir, 'Playwright.exe');
  return exe && fs.existsSync(exe) ? exe : undefined;
}

console.log('Building the iPhone app\'s web code…');
const www = await buildIosWeb({ outDir: f('www'), capacitorShim: path.join(ROOT, 'tests', 'fake-ios', 'capacitor-shim.js'), quiet: true });

console.log('Making test media…');
await runFFmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=5', '-f', 'lavfi', '-i', 'sine=f=330:d=5',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', f('Beach walk.mp4')]);
await runFFmpeg(['-f', 'lavfi', '-i', 'mandelbrot=s=1080x1920:r=30', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f('Phone video.mp4')]);

// ---------------------------------------------------------------- the PC makes a project and a key
ensureDirs();
const FAKE_KEY = `sk-ant-api03-${'t'.repeat(86)}AA`;
// Keys saved by an early version, before syncing existed (no change times), as on a real PC.
const pcStore = { box: { k: { anthropicApiKey: FAKE_KEY, hfOAuth: { tokens: { access_token: 'made-up', refresh_token: 'made-up' } } } }, loadSettings() { return this.box.s; }, saveSettings(s) { this.box.s = structuredClone(s); }, loadSecrets() { return this.box.k; }, saveSecrets(k) { this.box.k = structuredClone(k); } };
await S.initSettings(pcStore);
const pcClip = await analyze(await L.bringIntoLibrary(f('Beach walk.mp4')));
const { createProject } = await import('../src/shared/model.js');
const ops = await import('../src/shared/ops.js');
const pcProject = createProject('Made on PC');
ops.addMedia(pcProject, pcClip);
ops.insertClip(pcProject, { mediaId: pcClip.id });
const pcFile = await L.newProjectFile(pcProject.name);
await L.writeProject(pcFile, pcProject);
await K.ensurePairingKey();
await K.pushKeys();
const pairing = await K.pairingCode();
check('PC: project, clip and locked keys file are in iCloud Drive\\Emberline',
  fs.existsSync(pcFile) && fs.existsSync(path.join(ICLOUD, 'Media', 'Beach walk.mp4')) && fs.existsSync(K.KEYS_FILE),
  path.relative(tmp, pcFile));

// ---------------------------------------------------------------- iPhone and iPad
const browser = await webkit.launch({ executablePath: webkitExe() });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function openApp(dev, viewport, { selfTest = '' } = {}) {
  dev.state.selfTest = selfTest;
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); else if (/SELFTEST/.test(m.text())) console.log(`      ${m.text()}`); });
  page.on('dialog', (d) => d.dismiss());
  await page.goto(dev.url);
  await page.waitForFunction(() => window.__ember?.store && window.__ember.ctx.appInfo, null, { timeout: 30000 });
  return { ctx, page, errors };
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `ios-${name}.png`) });
const invoke = (page, ch, arg) => page.evaluate(([c, a]) => window.ember.invoke(c, a), [ch, arg]);
/** Nothing sticks out sideways (no sideways scrolling on a phone). */
const fits = (page) => page.evaluate(() => {
  const W = innerWidth;
  const over = [...document.querySelectorAll('#app *')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width && r.right > W + 1 && getComputedStyle(el).position !== 'fixed' && !el.closest('.rail, .tl-toolbar, .tl-scroll');
  }).map((el) => el.className || el.tagName).slice(0, 5);
  return { ok: document.documentElement.scrollWidth <= W && !over.length, over, W };
});

/** First run on a new device, as you'd do it: the welcome guide's three steps. */
async function setUpDevice(dev, page, label) {
  await page.waitForSelector('.welcome-modal .wstep', { timeout: 15000 });
  await page.waitForTimeout(400);
  await shot(page, `${label}-welcome`);
  await Promise.all([page.waitForNavigation(), page.click('.welcome-modal .wstep:nth-child(1) button')]);
  await page.waitForFunction(() => window.__ember?.store && window.__ember.ctx.appInfo, null, { timeout: 30000 });
  await page.waitForSelector('.welcome-modal .wstep:nth-child(1).done', { timeout: 15000 });
  const info = await invoke(page, 'app:info');
  check(`${label}: step 1 — uses the shared iCloud Drive › Emberline folder`, info.synced && dev.real(info.dirs.library) === ICLOUD, info.dirs.library);
  await page.click('.welcome-modal .wstep:nth-child(2) button');
  await page.waitForSelector('.welcome-modal .wstep:nth-child(2).done', { timeout: 15000 });
  await page.waitForTimeout(300);
  await shot(page, `${label}-welcome-done`);
  const st = await invoke(page, 'settings:get');
  check(`${label}: step 2 — scanning the PC's code brings the Claude key and Higgsfield sign-in over`, st.sync.paired && !!st.secrets.claudeKey && st.secrets.hfSignedIn, `${st.secrets.claudeKey || 'no key'}, Higgsfield ${st.secrets.hfSignedIn ? 'signed in' : 'missing'}`);
  await page.click('.welcome-modal .modal-foot .primary');
  await page.waitForTimeout(400);
  await page.click('button[title="Settings"]');
  await page.waitForSelector('#set-devices');
  await page.waitForTimeout(300);
  await page.$eval('#set-devices', (el) => el.scrollIntoView());
  await shot(page, `${label}-settings`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
}

async function openPcProject(page, label) {
  await page.click('button[title="Open project… (Ctrl+O)"]');
  await page.click('text=Made on PC');
  await page.waitForFunction(() => {
    const { store } = window.__ember;
    const media = Object.values(store.project.media);
    return store.project.name === 'Made on PC' && media.length >= 1 && media.every((m) => !m.missing && (m.kind === 'audio' || store.rt(m.id).thumb));
  }, null, { timeout: 30000 });
  check(`${label}: opens the project made on the PC, with its clip`, true);
}

// 1. The in-app self-test (what the cloud build runs on the iPhone simulator), on its own device.
{
  console.log('Running the in-app self-test…');
  const dev = await startFakeIOS({ root: f('selftest-device'), www, device: 'iPhone' });
  const report = path.join(dev.device, 'Documents', 'selftest.json');
  const { ctx, errors } = await openApp(dev, { width: 393, height: 852 }, { selfTest: 'pc' });
  const t0 = Date.now();
  while (!fs.existsSync(report) && Date.now() - t0 < 240000) await wait(500);
  const r = fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, 'utf8')) : { results: [], passed: 0, total: '?' };
  for (const x of r.results) check(`Self-test: ${x.name}`, x.ok, x.detail);
  check('Self-test: all passed', r.total === r.passed && r.total > 0, `${r.passed}/${r.total}`);
  if (errors.length) console.log('      page errors:', errors.slice(0, 5).join(' | '));
  await ctx.close();
  await dev.close();
}

// 2. iPhone: link to the PC, open its project, add a clip, change a key — and the PC sees it all.
const phone = await startFakeIOS({ root: tmp, www, device: 'iPhone' });
phone.state.folder = ICLOUD;
phone.state.qr = pairing;
{
  console.log('iPhone…');
  const { ctx, page, errors } = await openApp(phone, { width: 393, height: 852 });
  await setUpDevice(phone, page, 'iPhone');
  await openPcProject(page, 'iPhone');
  await shot(page, 'iPhone-editor');
  let fit = await fits(page);
  check('iPhone: the editor fits the screen (no sideways scrolling)', fit.ok, JSON.stringify(fit));

  phone.state.pick = [f('Phone video.mp4')];
  await page.evaluate(() => window.__ember.ctx.importFiles());
  await page.waitForFunction(() => Object.keys(window.__ember.store.project.media).length === 2 && !window.__ember.store.dirty, null, { timeout: 60000 });
  await wait(500);
  const fromPhone = await L.readProject(pcFile);
  const phoneClip = Object.values(fromPhone.media).find((m) => m.name === 'Phone video.mp4');
  check('PC: sees the clip added on the iPhone (saved by iPhone, file in Emberline/Media)',
    fromPhone.savedBy === 'iPhone' && phoneClip && !phoneClip.missing && phoneClip.path === path.join(ICLOUD, 'Media', 'Phone video.mp4') && fs.existsSync(phoneClip.path),
    `${fromPhone.savedBy}, ${phoneClip?.path}`);

  const NEW_KEY = `sk-ant-api03-${'n'.repeat(86)}BB`;
  await invoke(page, 'secrets:set', { name: 'anthropicApiKey', value: NEW_KEY });
  await wait(1500);
  await K.pullKeys();
  check('PC: gets the Claude key changed on the iPhone', S.getSecret('anthropicApiKey') === NEW_KEY);

  // The PC changes the project; the open iPhone picks it up by itself.
  const p = await L.readProject(pcFile);
  p.name = 'Made on PC';
  p.main[0].volume = 0.42;
  await wait(1100);
  await L.writeProject(pcFile, p);
  const updated = await page.waitForFunction(() => window.__ember.store.project.main[0]?.volume === 0.42, null, { timeout: 15000 }).then(() => true, () => false);
  check('iPhone: an open project updates when the PC changes it', updated);
  await shot(page, 'iPhone-synced');

  await page.setViewportSize({ width: 852, height: 393 });
  await page.waitForTimeout(600);
  await shot(page, 'iPhone-landscape');
  fit = await fits(page);
  check('iPhone (sideways): the editor fits the screen', fit.ok, JSON.stringify(fit));
  check('iPhone: no errors on the page', !errors.length, errors.slice(0, 3).join(' | '));
  await ctx.close();
}

// 3. iPad (13-inch): link, open the same project, both ways round.
const ipad = await startFakeIOS({ root: tmp, www, device: 'iPad' });
ipad.state.folder = ICLOUD;
ipad.state.qr = pairing;
{
  console.log('iPad…');
  const { ctx, page, errors } = await openApp(ipad, { width: 1376, height: 1032 });
  await setUpDevice(ipad, page, 'iPad');
  await openPcProject(page, 'iPad');
  await page.waitForTimeout(800);
  await shot(page, 'iPad-landscape');
  let fit = await fits(page);
  check('iPad (landscape): the editor fits the screen', fit.ok, JSON.stringify(fit));
  await page.setViewportSize({ width: 1032, height: 1376 });
  await page.waitForTimeout(800);
  await shot(page, 'iPad-portrait');
  fit = await fits(page);
  check('iPad (portrait): the editor fits the screen', fit.ok, JSON.stringify(fit));
  check('iPad: no errors on the page', !errors.length, errors.slice(0, 3).join(' | '));
  await ctx.close();
}

console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
await browser.close();
await phone.close();
await ipad.close();
// Windows may still hold a file the servers had open for a moment.
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (e) { console.log(`(could not remove ${tmp}: ${e.code})`); }
process.exit(results.every((r) => r.ok) ? 0 : 1);
