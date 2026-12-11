// AI assistant end-to-end test without spending anything: the real app talks to a local
// stand-in for the Claude API that streams back the same event format. Checks the key
// flow in Settings, the request Emberline sends, tool execution (real silence removal
// with FFmpeg), live action chips, that the whole AI edit is one Undo, and a second request
// that uses the music library (a local stand-in too), slow-motion options and separated sound.
// Run: node tests/ai.test.mjs
const KEY = 'sk-ant-test-00000000000000000000';
import { _electron as electron } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { runFFmpeg } from '../src/main/ffmpeg.js';
import { startFakeMusic } from './fixtures/fake-music.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'tests', 'out');
fs.mkdirSync(OUT, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ember-ai-'));
const f = (n) => path.join(tmp, n);
const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? `  — ${info}` : ''}`); };

// ------------------------------------------------------------ stand-in Claude API
const requests = [];
const sse = (res, events) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  res.end();
};
const message = (blocks, stop) => {
  const ev = [{ type: 'message_start', message: { id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1200, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }];
  blocks.forEach((b, i) => {
    if (b.type === 'text') {
      ev.push({ type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } });
      for (const part of b.text.match(/.{1,12}/gs)) ev.push({ type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: part } });
    } else {
      ev.push({ type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
      ev.push({ type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
    }
    ev.push({ type: 'content_block_stop', index: i });
  });
  ev.push({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 180 } });
  ev.push({ type: 'message_stop' });
  return ev;
};
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (req.method === 'GET' && req.url.startsWith('/v1/models/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', created_at: '2026-01-01T00:00:00Z' }));
      return;
    }
    if (req.method === 'POST' && req.url.startsWith('/v1/messages')) {
      const json = JSON.parse(body);
      requests.push({ headers: req.headers, body: json });
      const last = json.messages.at(-1);
      const hasResult = Array.isArray(last.content) && last.content.some((c) => c.type === 'tool_result');
      const asked = json.messages.findLast((m) => m.role === 'user' && m.content.some((c) => c.type === 'text')).content.map((c) => c.text || '').join('\n');
      if (/cinematic music/.test(asked)) return musicScenario(res, json, asked, hasResult && last.content);
      if (!hasResult) {
        sse(res, message([
          { type: 'text', text: 'I\'ll find the pauses and cut them out.' },
          { type: 'tool_use', id: 'toolu_01', name: 'remove_silences', input: { min_silence: 0.6, padding: 0.1 } },
          { type: 'tool_use', id: 'toolu_02', name: 'apply_look', input: { clip_ids: 'all', preset: 'warm' } },
          { type: 'tool_use', id: 'toolu_03', name: 'propose_generation', input: { kind: 'text_to_video', prompt: 'Drone shot over a beach at sunset', placement: 'append', reason: 'A closing shot' } },
        ], 'tool_use'));
      } else {
        sse(res, message([{ type: 'text', text: '\n\nDone! I removed the silent pause and gave it a **warm** look.' }], 'end_turn'));
      }
      return;
    }
    res.writeHead(404); res.end('{}');
  });
});
// Second request: search the library, then separate the voice, slow-mo the middle and add the track.
function musicScenario(res, json, asked, results) {
  if (!results) {
    sse(res, message([{ type: 'tool_use', id: 'toolu_10', name: 'search_music', input: { query: 'cinematic epic' } }], 'tool_use'));
  } else if (results[0].tool_use_id === 'toolu_10') {
    const { tracks } = JSON.parse(results[0].content);
    musicSeen.push(tracks);
    const pick = tracks.find((t) => !t.used_before);
    const clipId = /Main video track[^\n]*\n\s+- #1 id=(\S+),/.exec(asked)[1];
    sse(res, message([
      { type: 'text', text: 'Found a good track.' },
      { type: 'tool_use', id: 'toolu_11', name: 'detach_audio', input: { clip_id: clipId } },
      { type: 'tool_use', id: 'toolu_12', name: 'set_speed_range', input: { start: 1, end: 3, speed: 0.5, smooth: 'flow', slowmo_audio: 'mute' } },
      { type: 'tool_use', id: 'toolu_13', name: 'add_music', input: { track_id: pick.track_id, volume: 0.6 } },
    ], 'tool_use'));
  } else {
    sse(res, message([{ type: 'text', text: '\n\nAdded slow motion and music.' }], 'end_turn'));
  }
}
const musicSeen = [];

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// ------------------------------------------------------------ app
await runFFmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=6', '-f', 'lavfi', '-i', "aevalsrc='if(between(t,2,3.5),0,0.4*sin(2*PI*440*t))':s=48000:d=6",
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', f('Talking.mp4')]);
await runFFmpeg(['-f', 'lavfi', '-i', 'sine=f=200:d=30', '-c:a', 'libmp3lame', '-q:a', '6', f('tone.mp3')]);
const music = await startFakeMusic(f('tone.mp3'));
const app = await electron.launch({
  executablePath: require('electron'), args: [ROOT],
  env: { ...process.env, ...music.env, EMBERLINE_DATA_DIR: f('data'), EMBERLINE_USER_DIR: f('user'), EMBERLINE_CLAUDE_BASE_URL: base },
});
const page = await app.firstWindow();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.waitForSelector('.welcome-modal', { timeout: 20000 });
await page.click('.welcome-modal .btn:has-text("Add key")');
await page.waitForSelector('#set-claude input');
await page.fill('#set-claude input', 'API keys → Create key → copy it');
await page.click('#set-claude .btn.primary:has-text("Save")');
await page.waitForSelector('#set-claude .status-line.bad');
const refused = await page.textContent('#set-claude .status-line');
check('Text without a key is refused with a clear message', /isn't a Claude API key/.test(refused) && !fs.existsSync(f('data/secrets.bin')), refused.trim());
// The kind of paste that broke it: the key copied together with text around it (with arrows).
await page.fill('#set-claude input', `Your new key → ${KEY}\nKeep it safe → you won't see it again`);
await page.click('#set-claude .btn.primary:has-text("Save")');
await page.waitForSelector('#set-claude .status-line:has-text("Key saved")', { timeout: 10000 });
const keyShown = await page.textContent('#set-claude .status-line');
check('Only the key is kept from a messy paste, shown masked', keyShown.includes('sk-ant-…0000') && !keyShown.includes(KEY), keyShown.trim());
const secretsRaw = fs.readFileSync(f('data/secrets.bin'));
check('The key is stored encrypted on disk', !secretsRaw.toString('latin1').includes('sk-ant-test'));
await page.keyboard.press('Escape');
await page.waitForSelector('.modal-back', { state: 'detached' });

await page.evaluate((p) => window.__ember.ctx.importFiles([p]), f('Talking.mp4'));
await page.waitForFunction(() => window.__ember.store.project.main.length === 1);
const before = await page.evaluate(() => window.__ember.store.duration);

await page.fill('.chat-input', 'cut the silences and make it warm');
await page.keyboard.press('Enter');
await page.waitForSelector('.msg.assistant .msg-foot .undo-link', { timeout: 60000 });
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(OUT, 'ai-1-done.png') });

const after = await page.evaluate(() => ({ d: window.__ember.store.duration, clips: window.__ember.store.project.main.length, look: window.__ember.store.project.main.every((c) => c.look?.preset === 'warm'), locked: window.__ember.store.locked }));
check('AI removed the 1.5s silence (minus padding)', Math.abs(before - after.d - 1.3) < 0.2, `${before.toFixed(2)}s → ${after.d.toFixed(2)}s`);
check('AI applied the look to every clip', after.look && after.clips === 2, JSON.stringify(after));
check('Editor is unlocked after the AI finishes', !after.locked);
const chips = await page.$$eval('.msg.assistant .action', (els) => els.map((e) => e.textContent));
check('Each AI action shows as a chip', chips.length === 2, chips.join(' | '));
const cards = await page.$$eval('.msg.assistant .proposal', (els) => els.map((e) => e.textContent));
check('A suggested Higgsfield generation shows as a card with a price button (nothing runs by itself)', cards.length === 1 && /Drone shot/.test(cards[0]) && /Check price/.test(cards[0]), cards.join(' | '));
const text = await page.$$eval('.msg.assistant .msg-body', (els) => els.map((e) => e.textContent).join(' || '));
check('Claude\'s reply streams into the chat', /removed the silent pause/.test(text), JSON.stringify(text));
const cost = await page.textContent('.msg.assistant .msg-foot');
check('Cost of the request is shown', /\$\d/.test(cost), cost.trim());

// What Emberline sent to Claude
const r0 = requests[0];
check('Uses Claude Opus 5.5', r0.body.model === 'claude-opus-5-5');
check('Adaptive thinking + effort set', r0.body.thinking?.type === 'adaptive' && !!r0.body.output_config?.effort, JSON.stringify({ t: r0.body.thinking, e: r0.body.output_config }));
check('Server-side fallbacks are enabled', r0.body.fallbacks === 'default' && /server-side-fallback-2026-07-01/.test(r0.headers['anthropic-beta'] || ''), r0.headers['anthropic-beta']);
check('Streams with eager tool input', r0.body.stream === true && r0.body.tools.every((t) => t.eager_input_streaming === true));
const sentKey = r0.headers['x-api-key'] || String(r0.headers.authorization || '').replace(/^Bearer /, '');
check('Your key goes only in the auth header, nothing else attached', sentKey === KEY && !(r0.headers['x-api-key'] && r0.headers.authorization) && !JSON.stringify(r0.body).includes('sk-ant-test'), r0.headers['x-api-key'] ? 'x-api-key' : 'Authorization: Bearer');
const r1 = requests[1];
const tr = r1.body.messages.at(-1).content;
check('Tool results go back to Claude', tr.length === 3 && tr.every((c) => c.type === 'tool_result' && !c.is_error), JSON.stringify(tr).slice(0, 160));
check('Conversation history is append-only', JSON.stringify(r1.body.messages.slice(0, 2)) === JSON.stringify(r0.body.messages.concat([r1.body.messages[1]]).slice(0, 2)));

await page.keyboard.press('Control+z');
const undone = await page.evaluate(() => ({ d: window.__ember.store.duration, look: window.__ember.store.project.main[0].look }));
check('One Ctrl+Z undoes the whole AI edit', Math.abs(undone.d - before) < 0.01 && !undone.look, JSON.stringify(undone));

// ------------------------------------------------------------ music, slow motion, separated sound
const n0 = requests.length;
await page.fill('.chat-input', 'make 0:01-0:03 slow-mo, keep my voice separate and add cinematic music');
await page.keyboard.press('Enter');
await page.waitForFunction((n) => document.querySelectorAll('.msg.assistant .msg-foot .undo-link').length >= n, 2, { timeout: 60000 });
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(OUT, 'ai-2-music.png') });
const tools = requests[n0].body.tools.map((t) => t.name);
check('The AI can search and add library music, and separate sound', ['search_music', 'add_music', 'detach_audio'].every((t) => tools.includes(t)));
const speedTool = requests[n0].body.tools.find((t) => t.name === 'set_speed_range');
check('Slow-motion sound and smoothness are AI options', !!speedTool.input_schema.properties.slowmo_audio && !!speedTool.input_schema.properties.smooth);
const picks = musicSeen[0] || [];
check('Music search gives the AI a varied list with licenses', picks.length === 12 && new Set(picks.map((t) => t.artist)).size > 3 && picks.every((t) => t.track_id && typeof t.ok_for_monetized_videos === 'boolean'), `${picks.length} tracks`);
const st = await page.evaluate(() => {
  const p = window.__ember.store.project;
  return {
    clips: p.main.map((c) => ({ speed: c.speed, muted: c.muted, smooth: c.smooth, slowmoAudio: c.slowmoAudio })),
    audio: p.audio.map((a) => ({ fromClip: !!a.fromClip, duck: a.duck, volume: a.volume, credit: p.media[a.mediaId]?.credit?.trackId, file: p.media[a.mediaId]?.path })),
  };
});
const slow = st.clips.find((c) => c.speed === 0.5);
check('Middle part is slowed, smoothed with optical flow, sound muted there', st.clips.length === 3 && slow?.smooth === 'flow' && slow?.slowmoAudio === 'mute', JSON.stringify(st.clips));
const voice = st.audio.find((a) => a.fromClip);
const bg = st.audio.find((a) => a.credit);
check('Voice was separated onto the audio track', !!voice && st.clips.every((c) => c.muted), JSON.stringify(st.audio));
check('The chosen library track was downloaded and added, ducking under the voice', !!bg && bg.duck && bg.volume === 0.6 && bg.credit === picks.find((t) => !t.used_before)?.track_id && fs.existsSync(bg.file) && bg.file.startsWith(f('user')), JSON.stringify(bg));
const chips2 = await page.$$eval('.msg.assistant', (els) => [...els.at(-1).querySelectorAll('.action')].map((e) => e.textContent.trim()));
check('Each step shows in the chat, including the song name', chips2.length === 3 && chips2.some((c) => /Added music “.+” by /.test(c)), chips2.join(' | '));
const used = JSON.parse(fs.readFileSync(f('data/music/used.json'), 'utf8'));
check('The track is remembered as used, so the next search prefers others', !!used[bg.credit]);
await page.keyboard.press('Control+z');
const undone2 = await page.evaluate(() => ({ clips: window.__ember.store.project.main.length, audio: window.__ember.store.project.audio.length }));
check('One Ctrl+Z undoes the music edit too', undone2.clips === 1 && undone2.audio === 0, JSON.stringify(undone2));

check('No errors in the window', errors.length === 0, errors.join(' | '));
await app.close();
server.close();
music.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed.`);
process.exit(failed ? 1 : 0);
