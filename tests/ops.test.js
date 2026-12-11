import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, layout, entriesAt, deriveCaptions, summarizeProject } from '../src/shared/model.js';
import * as ops from '../src/shared/ops.js';
import { buildLut, lutToCube, makeLook } from '../src/shared/looks.js';

function sample() {
  const p = createProject('t');
  ops.addMedia(p, { id: 'm1', kind: 'video', name: 'a.mp4', duration: 10, width: 1920, height: 1080, hasAudio: true });
  ops.addMedia(p, { id: 'm2', kind: 'video', name: 'b.mp4', duration: 8, width: 1280, height: 720, hasAudio: false });
  ops.addMedia(p, { id: 'i1', kind: 'image', name: 'c.png', width: 800, height: 800 });
  ops.addMedia(p, { id: 'au', kind: 'audio', name: 'song.mp3', duration: 60 });
  ops.insertClip(p, { mediaId: 'm1' });
  ops.insertClip(p, { mediaId: 'm2' });
  ops.insertClip(p, { mediaId: 'i1' });
  return p;
}

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test('layout is magnetic and sums durations', () => {
  const p = sample();
  const lay = layout(p);
  assert.equal(lay.entries.length, 3);
  near(lay.entries[1].start, 10);
  near(lay.mainEnd, 23);
});

test('split, speed and ripple delete keep timeline consistent', () => {
  const p = sample();
  assert.equal(ops.splitAt(p, { time: 4 }).split, true);
  assert.equal(p.main.length, 4);
  near(p.main[0].out, 4); near(p.main[1].in, 4);
  ops.setSpeedRange(p, { start: 2, end: 6, speed: 0.5 });
  // [0-2]@1 + [2-4]@0.5 (4s) + [4-6]@0.5 (4s) + [6-10]@1 + 8 + 5
  near(layout(p).mainEnd, 2 + 4 + 4 + 4 + 8 + 5);
  ops.addText(p, { text: 'hi', start: 20, duration: 2 });
  ops.addAudio(p, { mediaId: 'au', start: 25 });
  const r = ops.deleteRange(p, { start: 0, end: 2 });
  assert.equal(r.removedClips, 1);
  near(layout(p).mainEnd, 4 + 4 + 4 + 8 + 5);
  near(p.texts[0].start, 18);
  near(p.audio[0].start, 23);
});

test('transitions overlap clips and entriesAt returns both', () => {
  const p = sample();
  ops.setTransition(p, { clipIds: 'all', type: 'fade', duration: 1 });
  const lay = layout(p);
  near(lay.entries[1].start, 9);
  near(lay.mainEnd, 21);
  assert.equal(entriesAt(lay, 9.5).length, 2);
  assert.equal(p.main[0].transition, null);
  assert.throws(() => ops.setTransition(p, { clipIds: 'all', type: 'explode' }));
});

test('insert at time splits the clip under the playhead', () => {
  const p = sample();
  const r = ops.insertClip(p, { mediaId: 'm2', atTime: 5 });
  assert.equal(r.index, 1);
  assert.equal(p.main.length, 5);
  near(p.main[0].out, 5);
});

test('looks: identity LUT is identity, presets build valid cube', () => {
  const lut = buildLut(makeLook('none'), 5);
  // corner (1,1,1) = white
  assert.deepEqual([...lut.slice(lut.length - 4)], [255, 255, 255, 255]);
  const cube = lutToCube(makeLook('cinematic'), 9);
  assert.equal(cube.trim().split('\n').length, 4 + 9 * 9 * 9);
  ops.setLook(sample(), { preset: 'noir', clipIds: 'all' });
  assert.throws(() => ops.setLook(sample(), { preset: 'banana' }));
});

test('captions follow the edit', () => {
  const p = sample();
  p.media.m1.transcript = { words: [
    { w: 'Hello', s: 0.5, e: 0.9 }, { w: 'there.', s: 1.0, e: 1.4 },
    { w: 'Second', s: 6.0, e: 6.5 }, { w: 'part', s: 6.6, e: 7.0 },
  ] };
  ops.setCaptions(p, { enabled: true });
  let caps = deriveCaptions(p);
  assert.equal(caps.length, 2);
  near(caps[1].start, 6.0);
  ops.deleteRange(p, { start: 2, end: 5 });
  caps = deriveCaptions(p);
  near(caps[1].start, 3.0);
  assert.match(summarizeProject(p), /Auto-captions: ON/);
});
