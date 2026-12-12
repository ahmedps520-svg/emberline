// Syncing between devices: project library, media copies, conflict copies and the locked keys file.
// Runs in a sandbox folder that stands in for iCloud Drive\Emberline.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ember-sync-'));
process.env.EMBERLINE_DATA_DIR = path.join(root, 'data');
process.env.EMBERLINE_USER_DIR = path.join(root, 'iCloudDrive', 'Emberline');
process.env.EMBERLINE_SYNC = '1';
const USER = process.env.EMBERLINE_USER_DIR;

const L = await import('../src/main/library.js');
const K = await import('../src/main/keysync.js');
const S = await import('../src/main/settings.js');
const { createProject } = await import('../src/shared/model.js');
const { ensureDirs } = await import('../src/main/paths.js');
ensureDirs();

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

/** A device's settings storage, kept in memory. */
const memoryStore = () => { const box = {}; return { box, loadSettings: () => box.settings, saveSettings: (s) => { box.settings = structuredClone(s); }, loadSecrets: () => box.secrets, saveSecrets: (s) => { box.secrets = structuredClone(s); } }; };

test('imported clips are copied into Emberline/Media once, and stored relative to the folder', async () => {
  const outside = path.join(root, 'Desktop', 'clip.mp4');
  fs.mkdirSync(path.dirname(outside), { recursive: true });
  fs.writeFileSync(outside, 'video-bytes');
  const copy = await L.bringIntoLibrary(outside);
  assert.equal(copy, path.join(USER, 'Media', 'clip.mp4'));
  assert.equal(await L.bringIntoLibrary(outside), copy, 'same file is not copied twice');
  assert.equal(await L.bringIntoLibrary(copy), copy, 'files already in the folder stay put');
  fs.writeFileSync(outside, 'a different clip with the same name');
  assert.equal(await L.bringIntoLibrary(outside), path.join(USER, 'Media', 'clip (2).mp4'));

  const p = createProject();
  p.media = { a: { id: 'a', path: copy, kind: 'video' }, b: { id: 'b', path: outside, kind: 'video' } };
  const stored = L.toStored(p);
  assert.equal(stored.media.a.rel, 'Media/clip.mp4');
  assert.equal(stored.media.b.rel, undefined, 'files outside the folder keep their full path');
  // On another device the folder is somewhere else: the relative path is what counts.
  stored.media.a.path = '/private/var/mobile/Emberline/Media/clip.mp4';
  const back = await L.fromStored(stored);
  assert.equal(back.media.a.path, copy);
  assert.equal(back.media.a.missing, false);
});

test('projects save into Emberline/Projects, follow their name, and pick up changes from other devices', async () => {
  const p = createProject();
  p.name = 'Beach day';
  const file = await L.newProjectFile(p.name);
  assert.equal(file, path.join(USER, 'Projects', 'Beach day.ember'));
  assert.equal(await L.writeProject(file, p), null);
  assert.equal(await L.checkForUpdate(file), null, 'our own save is not an update');

  p.name = 'Beach day final';
  const renamed = await L.matchFileName(file, p.name);
  assert.equal(path.basename(renamed), 'Beach day final.ember');
  assert.ok(!fs.existsSync(file));
  await L.writeProject(renamed, p);
  assert.deepEqual((await L.listProjects()).map((x) => x.name), ['Beach day final']);

  // The iPhone saves a newer version.
  const theirs = JSON.parse(fs.readFileSync(renamed, 'utf8'));
  Object.assign(theirs, { savedAt: Date.now() + 1000, savedBy: 'iPhone', name: 'Edited on the phone' });
  fs.writeFileSync(renamed, JSON.stringify(theirs));
  const upd = await L.checkForUpdate(renamed);
  assert.equal(upd.by, 'iPhone');
  assert.equal(upd.project.name, 'Edited on the phone');
  assert.equal(await L.checkForUpdate(renamed), null, 'reported once');

  // Both devices change it: ours is saved, theirs is kept as a copy.
  theirs.savedAt += 5000; theirs.name = 'Phone again';
  fs.writeFileSync(renamed, JSON.stringify(theirs));
  p.name = 'Beach day final';
  const kept = await L.writeProject(renamed, p);
  assert.match(path.basename(kept), /^Beach day final \(from iPhone, .+\)\.ember$/);
  assert.equal(JSON.parse(fs.readFileSync(kept, 'utf8')).name, 'Phone again');
  assert.equal(JSON.parse(fs.readFileSync(renamed, 'utf8')).savedBy, 'PC');
});

test('keys travel locked: the phone gets them only with the pairing code, newest change wins', async () => {
  const pc = memoryStore();
  await S.initSettings(pc);
  S.setSecret('anthropicApiKey', 'sk-ant-api03-' + 'x'.repeat(40));
  S.setSecret('hfOAuth', { tokens: { access_token: 'tok-1', refresh_token: 'ref-1' } });
  K.ensurePairingKey();
  const code = K.pairingCode();
  assert.match(code, /^emberline-pair:1:[A-Za-z0-9_-]{43}$/);
  assert.equal(await K.pushKeys(), true);
  const onDisk = fs.readFileSync(K.KEYS_FILE, 'utf8');
  assert.ok(!onDisk.includes('sk-ant') && !onDisk.includes('tok-1'), 'nothing readable in iCloud');

  // The iPhone, before pairing, has nothing; a wrong code is refused.
  const phone = memoryStore();
  await S.initSettings(phone);
  assert.equal(S.getSecret('anthropicApiKey'), null);
  await assert.rejects(K.pairWith('hello'), /isn't an Emberline pairing code/);
  await assert.rejects(K.pairWith('emberline-pair:1:' + 'A'.repeat(43)), /different pairing code/);
  assert.equal(S.getSecret('syncKey'), null, 'a failed pairing leaves nothing behind');
  const got = await K.pairWith(code);
  assert.deepEqual(got.sort(), ['anthropicApiKey', 'hfOAuth']);
  assert.equal(S.getSecret('hfOAuth').tokens.refresh_token, 'ref-1');
  assert.ok(!('syncKey' in JSON.parse(fs.readFileSync(K.KEYS_FILE, 'utf8'))), 'the pairing key itself is never in iCloud');

  // Higgsfield refreshes its sign-in on the phone; the PC picks up the newer tokens.
  S.setSecret('hfOAuth', { tokens: { access_token: 'tok-2', refresh_token: 'ref-2' } }, { at: Date.now() + 10 });
  await K.pushKeys();
  await S.initSettings(pc);
  assert.deepEqual(await K.pullKeys(), ['hfOAuth']);
  assert.equal(S.getSecret('hfOAuth').tokens.refresh_token, 'ref-2');
  assert.match(S.getSecret('anthropicApiKey'), /^sk-ant-/);
  assert.deepEqual(await K.pullKeys(), [], 'nothing new the second time');
});

test('keys saved before syncing existed (no change time) still reach the phone', async () => {
  // Saved by an early version: values but no change times.
  const pc = memoryStore();
  pc.box.secrets = { anthropicApiKey: 'sk-ant-api03-' + 'o'.repeat(40), hfOAuth: { tokens: { access_token: 'old-a', refresh_token: 'old-r' } } };
  await S.initSettings(pc);
  K.ensurePairingKey();
  const code = K.pairingCode();
  assert.equal(await K.pushKeys(), true);
  const phone = memoryStore();
  await S.initSettings(phone);
  assert.deepEqual((await K.pairWith(code)).sort(), ['anthropicApiKey', 'hfOAuth']);
  assert.equal(S.getSecret('anthropicApiKey'), 'sk-ant-api03-' + 'o'.repeat(40));
  // Any real change on another device is newer than these.
  S.setSecret('anthropicApiKey', 'sk-ant-api03-' + 'n'.repeat(40));
  await K.pushKeys();
  await S.initSettings(pc);
  assert.ok((await K.pullKeys()).includes('anthropicApiKey'));
  assert.equal(S.getSecret('anthropicApiKey'), 'sk-ant-api03-' + 'n'.repeat(40));
});

test('a Higgsfield sign-in that fails on one device does not sign the others out', async () => {
  const pc = memoryStore();
  await S.initSettings(pc);
  S.setSecret('hfOAuth', { tokens: { access_token: 'a1', refresh_token: 'r1' } });
  K.ensurePairingKey();
  const code = K.pairingCode();
  await K.pushKeys();
  const phone = memoryStore();
  await S.initSettings(phone);
  await K.pairWith(code);
  const phoneTime = S.secretTime('hfOAuth');

  // The PC refreshes the shared sign-in (its old refresh token stops working everywhere)...
  await S.initSettings(pc);
  S.setSecret('hfOAuth', { tokens: { access_token: 'a2', refresh_token: 'r2' } }, { at: phoneTime + 10 });
  await K.pushKeys();
  // ...and the phone, still holding r1, fails to refresh: that is wiped on the phone only.
  await S.initSettings(phone);
  const seen = [];
  const off = S.onSecretChange((e) => seen.push(e));
  S.setSecret('hfOAuth', {}, { local: true });
  off();
  assert.deepEqual(seen, [{ name: 'hfOAuth', fromSync: false, local: true }], 'marked as this-device-only, so it is not sent');
  assert.equal(S.secretTime('hfOAuth'), phoneTime, 'keeps the old change time');
  // The PC's newer sign-in still wins on the phone, and the phone's next push doesn't undo it.
  assert.deepEqual(await K.pullKeys(), ['hfOAuth']);
  assert.equal(S.getSecret('hfOAuth').tokens.refresh_token, 'r2');
  await K.pushKeys();
  await S.initSettings(pc);
  await K.pullKeys();
  assert.equal(S.getSecret('hfOAuth').tokens.refresh_token, 'r2');
});
