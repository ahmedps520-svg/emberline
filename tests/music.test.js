// Music library: search, licenses, variety for the AI, downloads, previews and credits.
// Runs against a local stand-in for Incompetech/Openverse (tests/fixtures/fake-music.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startFakeMusic } from './fixtures/fake-music.mjs';

// Sandbox folders first: Emberline's code reads them when it loads, so it's imported only after this.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ember-music-'));
Object.assign(process.env, { EMBERLINE_DATA_DIR: path.join(dir, 'data'), EMBERLINE_USER_DIR: path.join(dir, 'user') });
const { runFFmpeg } = await import('../src/main/ffmpeg.js');
const mp3 = path.join(dir, 'tone.mp3');
await runFFmpeg(['-f', 'lavfi', '-i', 'sine=f=330:d=30', '-c:a', 'libmp3lame', '-q:a', '6', mp3]);
const fake = await startFakeMusic(mp3);
Object.assign(process.env, fake.env);
const M = await import('../src/main/music.js');
const { analyze } = await import('../src/main/media.js');
const ops = await import('../src/shared/ops.js');
const { createProject } = await import('../src/shared/model.js');
test.after(() => { fake.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('search: mood words find matching music from both sources, never no-derivatives licenses', async () => {
  const r = await M.searchMusic({ query: 'Cinematic' });
  assert.ok(r.tracks.length >= 20, `got ${r.tracks.length}`);
  assert.ok(r.more);
  const inc = r.tracks.filter((t) => t.provider === 'Incompetech');
  const ov = r.tracks.filter((t) => t.provider !== 'Incompetech');
  assert.ok(inc.length >= 6 && ov.length >= 10);
  assert.ok(inc.every((t) => t.title.startsWith('Score')), 'cinematic search should rank the film-score tracks first: ' + inc.map((t) => t.title));
  assert.ok(r.tracks.every((t) => !/ND/.test(t.license)), 'no-derivatives licenses must be hidden');
  assert.ok(fake.hits.some((h) => h.startsWith('/ov/?') && h.includes('license_type=modification')));
  // The two sources are interleaved, not one block after the other.
  assert.equal(r.tracks[0].provider, 'Incompetech');
  assert.notEqual(r.tracks[1].provider, 'Incompetech');
});

test('search filters: monetized-only and length', async () => {
  const r = await M.searchMusic({ query: 'chill', commercialOnly: true });
  assert.ok(r.tracks.length > 5);
  assert.ok(r.tracks.every((t) => t.commercial), 'monetized-only must hide non-commercial licenses');
  assert.ok(fake.hits.some((h) => h.includes('license_type=commercial%2Cmodification')));
  const short = await M.searchMusic({ query: 'chill', length: 'short' });
  assert.ok(short.tracks.length > 0 && short.tracks.every((t) => t.seconds <= 75), short.tracks.map((t) => t.seconds).join());
  const page2 = await M.searchMusic({ query: 'chill', page: 2 });
  assert.ok(page2.tracks.length > 0);
});

test('AI picks: a different mix every time, tracks used before go last', async () => {
  const seen = new Set();
  const calls = [];
  for (let i = 0; i < 4; i++) {
    const picks = await M.pickMusic({ query: 'cinematic', minSec: 30 });
    assert.equal(picks.length, 12);
    picks.forEach((p) => seen.add(p.track_id));
    calls.push(picks.map((p) => p.track_id).join());
  }
  assert.equal(new Set(calls).size, 4, 'each search should return a different mix');
  assert.ok(seen.size >= 25, `only ${seen.size} different tracks across 4 searches`);
  const picks = await M.pickMusic({ query: 'cinematic', minSec: 30, count: 30 });
  for (const p of picks.slice(0, 5)) M.markUsed(p.track_id);
  const again = await M.pickMusic({ query: 'cinematic', minSec: 30, count: 30 });
  const firstUsed = again.findIndex((p) => p.used_before);
  if (firstUsed >= 0) assert.ok(again.slice(firstUsed).every((p) => p.used_before), 'used tracks must come after fresh ones');
  assert.ok(again.slice(0, 10).every((p) => !p.used_before));
  assert.ok(again.every((p) => p.seconds >= 30 && p.title && p.artist && typeof p.ok_for_monetized_videos === 'boolean'));
});

test('download once, preview only shown tracks, credits for export', async () => {
  const r = await M.searchMusic({ query: 'epic' });
  const inc = r.tracks.find((t) => t.provider === 'Incompetech');
  const ov = r.tracks.find((t) => t.provider !== 'Incompetech' && !t.commercial);
  const a = await M.downloadTrack(inc.id);
  assert.ok(a.file.includes(path.join('user', 'Music Library', 'Incompetech')), a.file);
  assert.ok(fs.statSync(a.file).size > 10000);
  const before = fake.hits.length;
  const again = await M.downloadTrack(inc.id);
  assert.equal(again.file, a.file);
  assert.equal(fake.hits.length, before, 'second download should reuse the saved file');
  const b = await M.downloadTrack(ov.id);
  await assert.rejects(M.downloadTrack('inc:nope.mp3'), /Unknown music track/);

  // Preview: streams with seeking support, but only for tracks the panel was shown.
  const pr = await M.previewResponse(inc.id, 'bytes=0-999');
  assert.equal(pr.status, 206);
  assert.equal((await pr.arrayBuffer()).byteLength, 1000);
  assert.equal((await M.previewResponse('inc:secret.mp3')).status, 404);

  // Credits: one entry per library track, non-commercial ones called out.
  const p = createProject();
  for (const d of [a, b]) {
    const media = await analyze(d.file, { source: 'library', name: d.credit.title, credit: d.credit });
    assert.equal(media.kind, 'audio');
    ops.addMedia(p, media);
    ops.addMusic(p, { mediaId: media.id, end: 10 });
  }
  const text = M.musicCredits(p);
  assert.ok(text.includes(`"${inc.title}" Kevin MacLeod (incompetech.com)`));
  assert.ok(text.includes(ov.title));
  assert.ok(text.includes('non-commercial use only') && text.includes(`- "${ov.title}"`));
  p.audio.forEach((x) => { x.muted = true; });
  assert.equal(M.musicCredits(p), null, 'muted music needs no credit');
});
