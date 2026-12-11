// The AI assistant: Claude (Opus) turns plain-English requests into real edit operations.
// It works on a copy of the project; the editor applies the result as one undoable step.
import Anthropic from '@anthropic-ai/sdk';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { getSecret, getSettings } from './settings.js';
import { detectSilence, grabFrame, analyze } from './media.js';
import { pickMusic, downloadTrack, markUsed } from './music.js';
import { whisperStatus, transcribe } from './captions.js';
import { CACHE_DIR } from './paths.js';
import { toBase64 } from './net.js';
import * as ops from '../shared/ops.js';
import { layout, summarizeProject, timelineTime, entriesAt, sourceTime, r3, TRANSITION_IDS } from '../shared/model.js';
import { LOOK_PRESETS, LOOK_PARAMS } from '../shared/looks.js';
import { TEXT_PRESETS, CAPTION_STYLES, TEXT_ANIMS } from '../shared/text.js';

const MODEL = 'claude-opus-5-5';
// Opus 5.5 pricing per million tokens (input / output / cache read / cache write).
const PRICE = { in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5 };
const MAX_STEPS = 30;

/** A Claude client that only ever sends your key to Anthropic. (The SDK would otherwise also obey
 *  ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN from the environment.) EMBERLINE_CLAUDE_BASE_URL is for tests. */
export function claudeClient(apiKey, opts = {}) {
  const base = globalThis.process?.env?.EMBERLINE_CLAUDE_BASE_URL || 'https://api.anthropic.com';
  return new Anthropic({ apiKey, authToken: null, baseURL: base, dangerouslyAllowBrowser: true, ...opts });
}

const SYSTEM = `You are the built-in editing assistant of Emberline, a desktop video editor. The user describes edits in plain English; you make them happen by calling the editing tools. You are working directly on their real project.

How the editor works:
- Times are in seconds on the timeline unless a tool says "source". The main video track is magnetic: clips play back to back, so deleting or speeding up a clip moves everything after it.
- A transition on a clip blends it with the clip before it (the two overlap).
- Text overlays and the music/audio track sit at absolute timeline times. Auto-captions are generated from transcripts and stay in sync automatically.
- Every turn you receive the current editor state (clips, ids, times, playhead, selection). Clip ids can change after splits, so re-read the state (get_timeline) after structural edits before using ids again.
- "This clip"/"this part" usually means the selection or the playhead position given in the state.

Working style:
- Just do the edit with the tools — don't ask for permission for normal edits (everything is undoable with one click). Ask a short question only when the request is genuinely ambiguous.
- Plan multi-step edits, execute them, then check the result with get_timeline when it matters.
- To understand what is in the footage, use view_frames; for what is said, use get_transcript (needs a transcript first).
- Speed: 0.5 = half speed slow-motion, 2 = double speed. Typical slow-mo is 0.5 or 0.4.
- Slow motion: the clip's own sound keeps playing at normal speed by default (slowmo_audio "normal") — never slow the sound down unless the user asks ("slow"); use "mute" when music should carry the moment. Slow motion is smoothed automatically with motion blur (smooth "blend"); use "flow" (optical flow: the smoothest, but it makes the export slower) when the user wants it extra smooth. Footage filmed at a high frame rate needs no smoothing.
- detach_audio separates a clip's sound from its picture (it moves to the audio track); use it when the user wants to edit sound and picture separately.
- Music: you cannot make music. Use the built-in free library: search_music with a description of the mood/genre/instruments (e.g. "cinematic epic orchestral", "chill lofi beats"), then add_music with a track_id from the results. Every search returns a fresh, varied mix: pick the track that best fits the video's mood and length, and prefer used_before=false so the user doesn't keep hearing the same songs. When asked for a different track, search again and choose one you haven't used in this conversation. To swap music, delete the old music clip first. With speech in the video keep duck on and volume about 0.5–0.8. Use monetized_only=true if the user mentions ads, monetizing or a business. Mention the title and artist in your summary; credits are saved automatically with exports.
- "Cinematic look" → apply_look preset "cinematic" (often with set_transition "fade" between clips). Be tasteful.
- For "cut the silences" use remove_silences. For filler words like "um", use get_transcript and delete_range for those words.
- Finish with a short, friendly summary of what you changed (1–3 sentences, plain language, no jargon, no tool names). The user is not technical.

AI generation (Higgsfield) costs the user money/credits. You can NEVER start a generation. Use propose_generation to suggest one: the editor shows the user a card with the exact price, and it only runs if they click Generate. Never claim a generation happened.

Reference:
- Look presets: ${Object.entries(LOOK_PRESETS).map(([k, v]) => `${k} (${v.label})`).join(', ')}. Fine-tune numbers (all -1..1, except fade/split/vignette/grain 0..1): ${LOOK_PARAMS.map((p) => p.key).join(', ')}; letterbox = aspect ratio of cinematic bars (e.g. 2.39) or 0; bw = black & white.
- Transitions: ${TRANSITION_IDS.join(', ')} (or "none").
- Text presets: ${Object.entries(TEXT_PRESETS).map(([k, v]) => `${k} (${v.label})`).join(', ')}. Text animations: ${TEXT_ANIMS.map((a) => a.id).join(', ')}. Positions x,y are 0..1 of the frame (0.5,0.5 = center; y 0.85 = near bottom). size is the text height as a fraction of frame height (0.04 small – 0.12 huge).
- Caption styles: ${Object.keys(CAPTION_STYLES).join(', ')}.`;

const num = { type: 'number' };
const str = { type: 'string' };
const ids = { description: 'Array of clip ids, or the string "all"', anyOf: [{ type: 'array', items: str }, { type: 'string', enum: ['all'] }] };
const T = (name, description, properties = {}, required = []) => ({
  name, description, eager_input_streaming: true,
  input_schema: { type: 'object', properties, required, additionalProperties: false },
});

const TOOLS = [
  T('get_timeline', 'Returns the current project state: media, clips with ids and timeline/source times, audio, texts, captions.'),
  T('split_clip', 'Split the main-track clip under a timeline time into two clips.', { time: num }, ['time']),
  T('delete_range', 'Ripple-delete a timeline range [start, end] from the main track (closes the gap; texts after it shift left).', { start: num, end: num }, ['start', 'end']),
  T('delete_clip', 'Delete a whole clip from the main track (ripple).', { clip_id: str }, ['clip_id']),
  T('trim_clip', 'Set a clip\'s source in/out points in SOURCE seconds (within the original file).', { clip_id: str, in: num, out: num }, ['clip_id']),
  T('move_clip', 'Move a clip to a new position (0 = first) on the main track.', { clip_id: str, to_index: num }, ['clip_id', 'to_index']),
  T('insert_media', 'Put a library video/image on the main track. Use index, or at_time to insert at a timeline time (splits the clip there). Optional source in/out.', { media_id: str, index: num, at_time: num, in: num, out: num }, ['media_id']),
  T('update_clip', 'Change a clip: speed (0.1–10), volume (0–4, 1 = normal), muted, fade_in / fade_out from/to black in seconds, and for slow motion: slowmo_audio (normal = real-time sound, mute, slow) and smooth (blend = motion blur, flow = optical flow, off).', { clip_id: str, speed: num, volume: num, muted: { type: 'boolean' }, fade_in: num, fade_out: num, slowmo_audio: { type: 'string', enum: ops.SLOWMO_AUDIO }, smooth: { type: 'string', enum: ops.SMOOTHING } }, ['clip_id']),
  T('set_speed_range', 'Change playback speed for a timeline range (splits at the edges). speed 0.5 = slow-motion, 2 = fast. Optional slowmo_audio / smooth for the slowed part.', { start: num, end: num, speed: num, slowmo_audio: { type: 'string', enum: ops.SLOWMO_AUDIO }, smooth: { type: 'string', enum: ops.SMOOTHING } }, ['start', 'end', 'speed']),
  T('detach_audio', 'Separate a video clip\'s sound from its picture: the sound moves to the audio track (normal speed) and the clip is muted, so later speed changes or picture edits don\'t affect it.', { clip_id: str }, ['clip_id']),
  T('search_music', 'Search the free music library (Incompetech + hundreds of thousands of Creative Commons tracks). Returns about 12 varied candidates: track_id, title, artist, seconds, mood/genre, license, used_before. Each call gives a fresh mix. Length defaults to fit the video.', { query: str, min_seconds: num, max_seconds: num, monetized_only: { type: 'boolean' } }, ['query']),
  T('add_music', 'Download a library track (track_id from search_music) and put it on the audio track from start to end (timeline seconds; default: the whole video) with gentle fades. duck=true lowers it under speech (default: on when the video has sound).', { track_id: str, start: num, end: num, volume: num, fade_in: num, fade_out: num, duck: { type: 'boolean' } }, ['track_id']),
  T('apply_look', 'Apply a color look/grade to clips. preset is one of the look presets; extra numbers fine-tune it.', {
    clip_ids: ids, preset: str,
    ...Object.fromEntries(LOOK_PARAMS.map((p) => [p.key, num])), letterbox: num, bw: { type: 'boolean' },
  }, ['clip_ids', 'preset']),
  T('set_transition', 'Set the transition INTO each listed clip from the clip before it (first clip has none). type "none" removes.', { clip_ids: ids, type: str, duration: num }, ['clip_ids', 'type']),
  T('add_text', 'Add a text overlay (title, label, lower third...).', {
    text: str, start: num, duration: num, preset: str, x: num, y: num, size: num, color: str, font: str, anim: str, bg: str, uppercase: { type: 'boolean' },
  }, ['text', 'start', 'duration']),
  T('update_text', 'Change a text overlay.', {
    text_id: str, text: str, start: num, duration: num, preset: str, x: num, y: num, size: num, color: str, font: str, anim: str, bg: str, uppercase: { type: 'boolean' },
  }, ['text_id']),
  T('delete_text', 'Remove a text overlay.', { text_id: str }, ['text_id']),
  T('add_audio', 'Put an audio file (music, voice-over) or a video\'s audio on the audio track at a timeline time. duck=true lowers it automatically under speech.', { media_id: str, start: num, in: num, out: num, volume: num, fade_in: num, fade_out: num, duck: { type: 'boolean' } }, ['media_id', 'start']),
  T('update_audio', 'Change an audio-track clip.', { audio_id: str, start: num, in: num, out: num, volume: num, fade_in: num, fade_out: num, muted: { type: 'boolean' }, duck: { type: 'boolean' } }, ['audio_id']),
  T('delete_audio', 'Remove an audio-track clip.', { audio_id: str }, ['audio_id']),
  T('find_silences', 'Find quiet stretches in the main track\'s audio. Returns timeline ranges. Defaults: min_silence 0.6s, threshold_db -35.', { min_silence: num, threshold_db: num }),
  T('remove_silences', 'Detect and ripple-delete silent stretches from clips that have audio, keeping a little padding (default 0.15s) so speech isn\'t clipped.', { min_silence: num, threshold_db: num, padding: num }),
  T('transcribe', 'Transcribe speech in the main-track media (runs locally, may take a minute). Needed for captions and get_transcript.', { media_ids: { type: 'array', items: str } }),
  T('get_transcript', 'Words spoken on the timeline with timeline times (requires transcribe first). Optional range.', { start: num, end: num }),
  T('set_captions', 'Turn auto-captions on/off and choose style/position. Requires a transcript.', { enabled: { type: 'boolean' }, style: str, position: { type: 'string', enum: ['bottom', 'middle', 'top'] }, max_words: num }, ['enabled']),
  T('view_frames', 'Look at what is on screen at up to 6 timeline times. Returns images.', { times: { type: 'array', items: num } }, ['times']),
  T('set_project', 'Change project settings: output size (e.g. 1080x1920 for vertical), fps, name.', { width: num, height: num, fps: num, name: str }),
  T('propose_generation', 'Suggest an AI generation with Higgsfield (costs credits). It is shown to the user with a price and only runs if THEY confirm. kind: text_to_video, image_to_video (animates the frame at source_time), text_to_image. placement: append, at_playhead, replace_clip (with clip_id).', {
    kind: { type: 'string', enum: ['text_to_video', 'image_to_video', 'text_to_image'] }, prompt: str, duration: num,
    aspect_ratio: str, source_time: num, placement: { type: 'string', enum: ['append', 'at_playhead', 'replace_clip', 'library'] }, clip_id: str, reason: str,
  }, ['kind', 'prompt']),
];

function mapTimelineWords(p, start = -Infinity, end = Infinity) {
  const lay = layout(p);
  const out = [];
  for (const e of lay.entries) {
    const words = p.media[e.clip.mediaId]?.transcript?.words;
    if (!words) continue;
    for (const w of words) {
      if (w.e <= e.clip.in || w.s >= e.clip.out) continue;
      const ts = timelineTime(e, Math.max(w.s, e.clip.in));
      const te = timelineTime(e, Math.min(w.e, e.clip.out));
      if (te < start || ts > end) continue;
      out.push({ w: w.w, s: r3(ts), e: r3(te) });
    }
  }
  return out;
}

async function findSilences(p, { min_silence = 0.6, threshold_db = -35 } = {}) {
  const lay = layout(p);
  const ranges = [];
  for (const e of lay.entries) {
    const m = p.media[e.clip.mediaId];
    if (!m || m.kind !== 'video' && m.kind !== 'audio' || !m.hasAudio || e.clip.muted) continue;
    const sil = await detectSilence(m, e.clip.in, e.clip.out, { noiseDb: threshold_db, minDuration: min_silence });
    for (const s of sil) ranges.push({ start: r3(Math.max(e.start, timelineTime(e, s.s))), end: r3(Math.min(e.end, timelineTime(e, s.e))) });
  }
  return ranges.filter((r) => r.end - r.start > 0.05);
}

export class Assistant {
  constructor({ emit, prepareMedia }) {
    this.emit = emit; // (event) => void, sent to the editor window
    this.prepareMedia = prepareMedia; // makes a new file playable in the editor
    this.threads = new Map(); // projectId -> messages
    this.abort = null;
    this.noUpdatesBeta = false;
  }

  reset(projectId) { this.threads.delete(projectId); }
  cancel() { this.abort?.abort(); }

  async run({ project, message, playhead, selection }) {
    const apiKey = getSecret('anthropicApiKey');
    if (!apiKey) throw new Error('Add your Claude API key in Settings first (gear icon, top right).');
    const client = claudeClient(apiKey, { maxRetries: 2 });
    const p = structuredClone(project);
    const thread = this.threads.get(p.id) || [];
    this.threads.set(p.id, thread);
    const startLen = thread.length; // a failed or stopped turn is removed again (the editor discards its edits too)
    thread.push({ role: 'user', content: [
      { type: 'text', text: `<editor_state>\n${summarizeProject(p, { playhead, selection })}\n</editor_state>` },
      { type: 'text', text: message },
    ] });
    const actions = [];
    const proposals = [];
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    this.abort = new AbortController();
    const signal = this.abort.signal;
    let jsonRetries = 0;
    const replies = []; // Claude's text, from each complete message (the stream is only for live display)
    let streamedAny = false;
    let finalText = '';

    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        const betas = ['server-side-fallback-2026-07-01'];
        if (!this.noUpdatesBeta) betas.push('thinking-display-updates-2026-08-18');
        const body = {
          model: MODEL, max_tokens: 32000, betas, fallbacks: 'default',
          thinking: this.noUpdatesBeta ? { type: 'adaptive' } : { type: 'adaptive', display: 'updates' },
          output_config: { effort: getSettings().claudeEffort || 'medium' },
          cache_control: { type: 'ephemeral' },
          system: SYSTEM, tools: TOOLS, messages: thread,
        };
        let msg;
        try {
          const stream = client.beta.messages.stream(body, { signal });
          let stepText = '';
          stream.on('text', (d) => {
            if (!stepText && streamedAny) this.emit({ type: 'text', delta: '\n\n' });
            stepText += d; streamedAny = true;
            this.emit({ type: 'text', delta: d });
          });
          stream.on('thinking', (d) => { if (d) this.emit({ type: 'note', delta: d }); });
          msg = await stream.finalMessage();
          jsonRetries = 0;
        } catch (err) {
          if (signal.aborted) throw Object.assign(new Error('Stopped'), { cancelled: true });
          if (err instanceof Anthropic.BadRequestError && !this.noUpdatesBeta && /display|beta|thinking/i.test(err.message)) { this.noUpdatesBeta = true; step--; continue; }
          if (err instanceof Anthropic.AuthenticationError) throw new Error('Claude rejected the API key. Check it in Settings.');
          if (err instanceof Anthropic.PermissionDeniedError) throw new Error('This Claude API key is not allowed to use Opus. Check your Anthropic Console plan.');
          if (err instanceof Anthropic.RateLimitError) throw new Error('Claude is rate-limiting this key right now. Wait a minute and try again.');
          if (err instanceof Anthropic.APIError) throw new Error(`Claude API error ${err.status ?? ''}: ${err.message}`);
          if (jsonRetries++ < 2) { step--; continue; } // unparseable tool input or dropped connection
          throw err;
        }
        const u = msg.usage || {};
        usage.input += u.input_tokens || 0; usage.output += u.output_tokens || 0;
        usage.cacheRead += u.cache_read_input_tokens || 0; usage.cacheWrite += u.cache_creation_input_tokens || 0;
        thread.push({ role: 'assistant', content: msg.content });
        const said = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
        if (said) replies.push(said);

        if (msg.stop_reason === 'refusal') { replies.push('Claude declined this request.'); break; }
        if (msg.stop_reason === 'pause_turn') continue;
        const toolUses = msg.content.filter((b) => b.type === 'tool_use');
        if (!toolUses.length) break;
        if (msg.stop_reason === 'max_tokens') {
          thread.push({ role: 'user', content: toolUses.map((t) => ({ type: 'tool_result', tool_use_id: t.id, is_error: true, content: 'Output was cut off; please retry with a shorter step.' })) });
          continue;
        }
        const results = [];
        for (const t of toolUses) {
          if (signal.aborted) throw Object.assign(new Error('Stopped'), { cancelled: true });
          let content, isError = false;
          try {
            if (!t.input || typeof t.input !== 'object' || Array.isArray(t.input)) throw new Error(JSON.stringify({ INVALID_JSON: JSON.stringify(t.input) }));
            const r = await this.exec(p, t.name, t.input, { playhead, actions, proposals });
            content = r;
          } catch (e) {
            isError = true;
            content = `Error: ${e.message}`;
            this.emit({ type: 'action', action: { tool: t.name, ok: false, label: `${t.name.replace(/_/g, ' ')} failed: ${e.message}` } });
          }
          results.push({ type: 'tool_result', tool_use_id: t.id, ...(isError ? { is_error: true } : {}), content: typeof content === 'string' ? content : content });
        }
        thread.push({ role: 'user', content: results });
      }
      if (thread[thread.length - 1].role === 'user') {
        // Ran out of steps mid-task: close the turn so the conversation stays valid.
        thread.push({ role: 'assistant', content: [{ type: 'text', text: 'I stopped here because the task took too many steps.' }] });
        replies.push('I stopped because this took too many steps — ask me to continue if needed.');
      }
    } catch (e) {
      thread.length = startLen;
      throw e;
    } finally {
      this.abort = null;
    }
    finalText = replies.join('\n\n');
    const cost = (usage.input * PRICE.in + usage.output * PRICE.out + usage.cacheRead * PRICE.cacheRead + usage.cacheWrite * PRICE.cacheWrite) / 1e6;
    return { project: p, actions, proposals, text: finalText, usage: { ...usage, cost } };
  }

  /** Executes one tool against the working copy. Returns tool_result content. */
  async exec(p, name, a, ctx) {
    const act = (label, extra = {}) => { const x = { tool: name, ok: true, label, ...extra }; ctx.actions.push(x); this.emit({ type: 'action', action: x, project: p }); };
    const ok = (o) => JSON.stringify(o);
    switch (name) {
      case 'get_timeline': return summarizeProject(p, { playhead: ctx.playhead });
      case 'split_clip': { const r = ops.splitAt(p, { time: a.time }); if (r.split) act(`Split at ${r3(a.time)}s`); return ok(r); }
      case 'delete_range': { const r = ops.deleteRange(p, a); act(`Cut ${r3(a.start)}s – ${r3(a.end)}s`); return ok(r); }
      case 'delete_clip': { const r = ops.deleteClip(p, { clipId: a.clip_id }); act('Deleted a clip'); return ok(r); }
      case 'trim_clip': { const r = ops.trimClip(p, { clipId: a.clip_id, in: a.in, out: a.out }); act('Trimmed a clip'); return ok(r); }
      case 'move_clip': { const r = ops.moveClip(p, { clipId: a.clip_id, toIndex: a.to_index }); act('Moved a clip'); return ok(r); }
      case 'insert_media': { const r = ops.insertClip(p, { mediaId: a.media_id, index: a.index, atTime: a.at_time, in: a.in, out: a.out }); act(`Added "${p.media[a.media_id]?.name}" to the timeline`); return ok(r); }
      case 'update_clip': {
        const r = ops.updateClip(p, { clipId: a.clip_id, speed: a.speed, volume: a.volume, muted: a.muted, fadeIn: a.fade_in, fadeOut: a.fade_out, slowmoAudio: a.slowmo_audio, smooth: a.smooth });
        act(a.speed != null ? `Speed ${a.speed}x` : a.muted != null ? (a.muted ? 'Muted a clip' : 'Unmuted a clip') : a.volume != null ? `Volume ${Math.round(a.volume * 100)}%` : a.slowmo_audio || a.smooth ? 'Adjusted slow motion' : 'Updated fades');
        return ok(r);
      }
      case 'set_speed_range': { const r = ops.setSpeedRange(p, { start: a.start, end: a.end, speed: a.speed, slowmoAudio: a.slowmo_audio, smooth: a.smooth }); act(`${a.speed < 1 ? 'Slow-motion' : 'Speed'} ${a.speed}x on ${r3(a.start)}–${r3(a.end)}s`); return ok(r); }
      case 'apply_look': {
        const { clip_ids, preset, ...rest } = a;
        const r = ops.setLook(p, { clipIds: clip_ids, preset, ...rest });
        act(`${LOOK_PRESETS[preset]?.label || preset} look on ${r.clips} clip${r.clips === 1 ? '' : 's'}`);
        return ok(r);
      }
      case 'set_transition': { const r = ops.setTransition(p, { clipIds: a.clip_ids, type: a.type, duration: a.duration }); act(a.type === 'none' ? 'Removed transitions' : `${a.type} transitions ×${r.transitions}`); return ok(r); }
      case 'add_text': { const r = ops.addText(p, a); act(`Added text “${a.text.slice(0, 30)}”`); return ok(r); }
      case 'update_text': { const { text_id, ...rest } = a; const r = ops.updateText(p, { textId: text_id, ...rest }); act('Updated text'); return ok(r); }
      case 'delete_text': { const r = ops.deleteText(p, { textId: a.text_id }); act('Removed text'); return ok(r); }
      case 'add_audio': { const r = ops.addAudio(p, { mediaId: a.media_id, start: a.start, in: a.in, out: a.out, volume: a.volume, fadeIn: a.fade_in, fadeOut: a.fade_out, duck: a.duck }); act(`Added "${p.media[a.media_id]?.name}" to the audio track`); return ok(r); }
      case 'update_audio': { const r = ops.updateAudio(p, { audioId: a.audio_id, start: a.start, in: a.in, out: a.out, volume: a.volume, fadeIn: a.fade_in, fadeOut: a.fade_out, muted: a.muted, duck: a.duck }); act('Updated audio'); return ok(r); }
      case 'delete_audio': { const r = ops.deleteAudio(p, { audioId: a.audio_id }); act('Removed audio'); return ok(r); }
      case 'find_silences': {
        this.emit({ type: 'status', text: 'Listening for silences…' });
        const ranges = await findSilences(p, a);
        return ok({ silences: ranges, totalSeconds: r3(ranges.reduce((s, r) => s + r.end - r.start, 0)) });
      }
      case 'remove_silences': {
        this.emit({ type: 'status', text: 'Listening for silences…' });
        const pad = a.padding ?? 0.15;
        const ranges = (await findSilences(p, a)).map((r) => ({ start: r.start + pad, end: r.end - pad })).filter((r) => r.end - r.start >= 0.1);
        let removed = 0;
        for (const r of ranges.sort((x, y) => y.start - x.start)) { ops.deleteRange(p, r); removed += r.end - r.start; }
        act(ranges.length ? `Removed ${ranges.length} silence${ranges.length === 1 ? '' : 's'} (${r3(removed)}s)` : 'No silences found');
        return ok({ removed: ranges.length, seconds: r3(removed) });
      }
      case 'transcribe': {
        if (!whisperStatus().installed) throw new Error('Auto-captions are not set up on this PC yet. Ask the user to click "Enable auto-captions" in the Text panel (one-time free download), then try again.');
        const targets = (a.media_ids?.length ? a.media_ids : [...new Set(p.main.map((c) => c.mediaId))])
          .map((id) => p.media[id]).filter((m) => m && m.hasAudio && !m.transcript);
        for (const m of targets) {
          this.emit({ type: 'status', text: `Transcribing ${m.name}…` });
          m.transcript = await transcribe(m, (pr) => this.emit({ type: 'status', text: `${pr.stage} ${Math.round((pr.progress || 0) * 100)}%` }));
        }
        act(targets.length ? `Transcribed ${targets.length} file${targets.length === 1 ? '' : 's'}` : 'Already transcribed');
        return ok({ transcribed: targets.map((m) => m.name) });
      }
      case 'get_transcript': {
        const words = mapTimelineWords(p, a.start ?? -Infinity, a.end ?? Infinity);
        if (!words.length) return 'No transcript for that range. Call transcribe first (or there is no speech there).';
        return words.slice(0, 4000).map((w) => `${w.s}-${w.e} ${w.w}`).join('\n');
      }
      case 'set_captions': {
        if (a.enabled && !Object.values(p.media).some((m) => m.transcript)) throw new Error('No transcript yet — call transcribe first.');
        const r = ops.setCaptions(p, { enabled: a.enabled, style: a.style, position: a.position, maxWords: a.max_words });
        act(a.enabled ? `Captions on (${r.style})` : 'Captions off');
        return ok(r);
      }
      case 'view_frames': {
        const lay = layout(p);
        const out = [];
        for (const t of (a.times || []).slice(0, 6)) {
          const e = entriesAt(lay, t).pop();
          if (!e) { out.push({ type: 'text', text: `${t}s: (no video here)` }); continue; }
          const m = p.media[e.clip.mediaId];
          const f = path.join(CACHE_DIR, `ai_frame_${Date.now()}_${Math.round(t * 1000)}.jpg`);
          await grabFrame(m, sourceTime(e, t), f, { maxWidth: 768 });
          out.push({ type: 'text', text: `Frame at timeline ${r3(t)}s (clip ${e.clip.id}):` });
          out.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: toBase64(await fsp.readFile(f)) } });
          await fsp.rm(f, { force: true });
        }
        return out;
      }
      case 'detach_audio': { const r = ops.detachAudio(p, { clipId: a.clip_id }); act('Separated a clip\'s sound from the picture'); return ok(r); }
      case 'search_music': {
        this.emit({ type: 'status', text: 'Browsing the music library…' });
        const videoLen = layout(p).mainEnd;
        const minSec = a.min_seconds ?? Math.max(20, Math.min(videoLen, 300));
        const tracks = await pickMusic({ query: a.query, minSec, maxSec: a.max_seconds ?? Math.max(420, minSec + 240), commercialOnly: !!a.monetized_only });
        if (!tracks.length) return 'No matching tracks. Try broader words, e.g. "cinematic", "upbeat", "piano", "chill".';
        return ok({ tracks });
      }
      case 'add_music': {
        this.emit({ type: 'status', text: 'Downloading the music…' });
        const { file, credit } = await downloadTrack(String(a.track_id));
        const media = await analyze(file, { source: 'library', name: credit.title, credit });
        this.prepareMedia?.(media);
        ops.addMedia(p, media);
        const r = ops.addMusic(p, { mediaId: media.id, start: a.start ?? 0, end: a.end, volume: a.volume ?? 0.8, fadeIn: a.fade_in ?? 0.5, fadeOut: a.fade_out ?? 2, duck: a.duck });
        await markUsed(credit.trackId);
        act(`Added music “${credit.title}” by ${credit.artist}`);
        return ok({ ...r, title: credit.title, artist: credit.artist, license: credit.license, ok_for_monetized_videos: credit.commercial });
      }
      case 'set_project': { const r = ops.setSettings(p, a); act(`Project ${r.width}×${r.height} @ ${r.fps}fps`); return ok(r); }
      case 'propose_generation': {
        const proposal = { ...a, id: `prop_${Date.now()}_${ctx.proposals.length}` };
        ctx.proposals.push(proposal);
        this.emit({ type: 'proposal', proposal });
        return 'Shown to the user as a card with the exact price. It runs ONLY if they click Generate — do not say it was generated. Tell them it is ready for their confirmation.';
      }
      default: throw new Error(`Unknown tool ${name}`);
    }
  }
}
