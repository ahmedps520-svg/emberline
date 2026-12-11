// Downloads whisper.cpp on first run (~160 MB) and transcribes a spoken test clip.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze, detectSilence } from '../../src/main/media.js';
import { transcribe } from '../../src/main/captions.js';

const here = path.dirname(fileURLToPath(import.meta.url));

test('transcribes speech into timed words and finds the pause', { timeout: 900000 }, async () => {
  const media = await analyze(path.join(here, '..', 'fixtures', 'speech.wav'));
  assert.equal(media.kind, 'audio');
  let last = '';
  const t = await transcribe(media, (p) => { const s = `${p.stage} ${Math.round((p.progress || 0) * 100)}%`; if (s !== last && /100%|0%/.test(s)) console.log(s); last = s; });
  const text = t.words.map((w) => w.w).join(' ').toLowerCase();
  console.log('language:', t.language, '| words:', t.words.length, '|', text);
  assert.ok(text.includes('welcome') && text.includes('captions'), text);
  for (const w of t.words) assert.ok(w.e > w.s && w.s >= 0);
  const sil = await detectSilence(media, 0, media.duration, { noiseDb: -40, minDuration: 1.5 });
  console.log('silences:', JSON.stringify(sil));
  assert.ok(sil.some((s) => s.e - s.s > 2), 'the 2.5s pause should be detected');
});

