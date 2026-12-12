// Everything the editor UI can ask for, shared by the PC app and the iPhone/iPad app.
// Each device passes in its own "host" for the parts that differ: windows and file pickers,
// opening files, and sending events to the UI.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, CACHE_DIR, RENDER_DIR, PROJECTS_DIR, EXPORTS_DIR, GENERATED_DIR, USER_DIR, SYNCED, COPY_IMPORTS, DEVICE_NAME } from './paths.js';
import { hasNvenc, runFFmpeg } from './ffmpeg.js';
import { analyze, prepare, allowPath, isAllowed, grabFrame, exportSegment, setPlaybackSupport, detectSilence } from './media.js';
import { exportProject } from './exporter.js';
import { getSettings, updateSettings, setSecret, secretStatus, getSecret, onSecretChange } from './settings.js';
import { HiggsfieldService } from './higgsfield.js';
import { Assistant, claudeClient } from './assistant.js';
import { whisperStatus, ensureWhisper, transcribe } from './captions.js';
import { searchMusic, downloadTrack, markUsed, musicCredits, MOOD_LIST } from './music.js';
import { bringIntoLibrary, readProject, writeProject, newProjectFile, matchFileName, checkForUpdate, listProjects, fromStored, toStored } from './library.js';
import { pushKeys, pullKeys, pairingCode, pairWith, isPaired, ensurePairingKey } from './keysync.js';
import { uid } from '../shared/model.js';

const AUTOSAVE = path.join(DATA_DIR, 'autosave.json');
const SECRET_NAMES = new Set(['anthropicApiKey', 'hfApiKeyId', 'hfApiKeySecret']);
const SHARED_SECRETS = new Set([...SECRET_NAMES, 'hfOAuth']);
export const EXTERNAL_OK = /^https:\/\/([a-z0-9-]+\.)*(higgsfield\.ai|anthropic\.com|claude\.com|incompetech\.com|jamendo\.com|openverse\.org|ccmixter\.org|freesound\.org|wikimedia\.org|creativecommons\.org)(\/|$)/i;

const exists = (f) => fsp.access(f).then(() => true, () => false);
const hasContent = (p) => p && (p.main?.length || p.texts?.length || Object.keys(p.media || {}).length);

/**
 * host: {
 *   send(channel, payload), version,
 *   pickMedia(), pickProject(), pickSaveProject(name), pickSaveExport(name, dir), pickLocate(name),
 *   reveal(file), openFile(file), openFolder(dir), openExternal(url), qrSvg(text) (PC), canPairByScan (iPhone/iPad)
 * }
 */
export function createHandlers(host) {
  const { send } = host;

  const hf = new HiggsfieldService({
    onJob: (job) => send('hf:job', job),
    onResultFile: async (job, file) => {
      allowPath(file);
      const media = await analyze(file, { source: 'higgsfield', prompt: job.prompt || '', name: path.basename(file) });
      send('hf:result', { job, media });
      prepareMedia(media);
    },
  });

  /** Makes a file playable in the editor (thumbnails, waveform, preview copy). */
  function prepareMedia(m) { allowPath(m.path); prepare(m, (patch) => send('media:update', { id: m.id, patch })); }
  const assistant = new Assistant({ emit: (ev) => send('ai:event', ev), prepareMedia });

  /** Downloads a library track and turns it into media with its credit attached. */
  async function libraryMedia(trackId) {
    const { file, credit } = await downloadTrack(trackId);
    const media = await analyze(file, { source: 'library', name: credit.title, credit });
    prepareMedia(media);
    await markUsed(trackId);
    return media;
  }

  /** Saves the music credits (required by the licenses) next to an export that uses library music. */
  async function writeCredits(p, outFile) {
    const text = musicCredits(p);
    if (!text) return null;
    const file = outFile.replace(/\.[^.\\/]+$/, '') + ' - music credits.txt';
    await fsp.writeFile(file, text);
    return file;
  }

  const allowProjectMedia = (p) => { for (const m of Object.values(p.media || {})) if (!m.missing) allowPath(m.path); };

  function addRecent(file) {
    const list = [file, ...getSettings().recentProjects.filter((f) => f !== file)].slice(0, 8);
    updateSettings({ recentProjects: list });
  }

  async function writeJsonAtomic(file, data) {
    await fsp.writeFile(`${file}.tmp`, JSON.stringify(data));
    await fsp.rename(`${file}.tmp`, file);
  }

  /** Copies an image Higgsfield can't take (bmp, tif, heic…) to PNG first. */
  async function hfSafeFile(file) {
    if (/\.(png|jpe?g|webp|mp4|mov)$/i.test(file)) return file;
    const out = path.join(CACHE_DIR, 'frames', `${uid('conv')}.png`);
    await fsp.mkdir(path.dirname(out), { recursive: true });
    await runFFmpeg(['-i', file, '-frames:v', '1', out]);
    allowPath(out);
    return out;
  }

  // Keys you change here go to your other devices (when paired); theirs come back on a timer.
  let pushTimer = 0;
  onSecretChange(({ name, fromSync, local }) => {
    if (SHARED_SECRETS.has(name) && !fromSync && !local) { clearTimeout(pushTimer); pushTimer = setTimeout(() => pushKeys().catch(() => {}), 500); }
    if (fromSync || local) send('secrets:changed', secretStatus());
  });
  async function syncKeysNow() {
    try { return { ok: true, changed: await pullKeys() }; } catch (e) { return { ok: false, error: e.message }; }
  }

  const exportJobs = new Map();

  const handlers = {
    'app:info': async () => ({
      version: host.version,
      device: DEVICE_NAME,
      nvenc: await hasNvenc(),
      whisper: whisperStatus(),
      dirs: { projects: PROJECTS_DIR, exports: EXPORTS_DIR, generated: GENERATED_DIR, library: USER_DIR },
      synced: SYNCED,
    }),
    'app:playback': async ({ hevc }) => { setPlaybackSupport({ hevc }); return true; },

    'dialog:openMedia': async () => host.pickMedia(),
    'dialog:openProject': async () => host.pickProject(),
    'dialog:saveProject': async (name) => host.pickSaveProject(name),
    'dialog:saveExport': async (name) => {
      const dir = getSettings().exportFolder || EXPORTS_DIR;
      await fsp.mkdir(dir, { recursive: true }).catch(() => {});
      const file = await host.pickSaveExport(name, dir);
      if (file) updateSettings({ exportFolder: path.dirname(file) });
      return file;
    },

    'media:import': async (paths) => {
      const out = [];
      for (const f of paths || []) {
        try {
          const file = COPY_IMPORTS ? await bringIntoLibrary(f) : f;
          const m = await analyze(file);
          out.push(m);
          prepareMedia(m);
        } catch (e) {
          out.push({ error: e.message, name: path.basename(f) });
        }
      }
      return out;
    },
    'media:prepare': async (list) => {
      for (const m of list || []) if (m?.path && (await exists(m.path))) prepareMedia(m);
      return true;
    },
    'media:frame': async ({ media, time, maxWidth }) => {
      if (!isAllowed(media.path)) throw new Error('Unknown media');
      const out = path.join(CACHE_DIR, 'frames', `${uid('frame')}.png`);
      await fsp.mkdir(path.dirname(out), { recursive: true });
      await grabFrame(media, time || 0, out, { maxWidth: maxWidth || 0 });
      return out;
    },
    'media:segment': async ({ media, in: a, out: b }) => {
      if (!isAllowed(media.path)) throw new Error('Unknown media');
      const out = path.join(CACHE_DIR, 'frames', `${uid('seg')}.mp4`);
      await fsp.mkdir(path.dirname(out), { recursive: true });
      await exportSegment(media, a, b, out);
      return out;
    },
    'media:silences': async ({ media, in: a, out: b, noiseDb, minDuration }) => {
      if (!isAllowed(media.path)) throw new Error('Unknown media');
      return detectSilence(media, a, b, { noiseDb, minDuration });
    },
    'media:locate': async ({ name }) => {
      const f = await host.pickLocate(name);
      if (!f) return null;
      const m = await analyze(COPY_IMPORTS ? await bringIntoLibrary(f) : f);
      prepareMedia(m);
      return m;
    },

    'project:save': async ({ project, file }) => {
      await writeProject(file, project);
      addRecent(file);
      return file;
    },
    'project:open': async (file) => {
      const p = await readProject(file);
      allowProjectMedia(p);
      addRecent(file);
      return { project: p, file };
    },
    /**
     * Saves your work as you go: into its project file (making one in Emberline/Projects the
     * first time), plus a note of which project was open, for next time.
     */
    'project:autosave': async ({ project, file, dirty }) => {
      let f = file;
      let keptAs = null;
      if (!f && hasContent(project)) f = await newProjectFile(project.name);
      if (f) {
        f = await matchFileName(f, project.name);
        keptAs = await writeProject(f, project);
        if (keptAs) send('project:conflict', { keptAs: path.basename(keptAs, '.ember') });
      }
      await writeJsonAtomic(AUTOSAVE, { project: toStored(project), file: f, dirty: !f && !!dirty, at: Date.now() });
      if (f && f !== file) addRecent(f);
      return { file: f, saved: !!f };
    },
    'project:restore': async () => {
      let saved;
      try { saved = JSON.parse(await fsp.readFile(AUTOSAVE, 'utf8')); } catch { return null; }
      try {
        // The project file may have been changed on another device since: open the newest.
        if (saved.file && (await exists(saved.file))) {
          const p = await readProject(saved.file);
          allowProjectMedia(p);
          return { project: p, file: saved.file, dirty: false };
        }
        const p = await fromStored(saved.project);
        allowProjectMedia(p);
        return { project: p, file: null, dirty: !!saved.dirty };
      } catch { return null; }
    },
    'project:recent': async () => (await listProjects()).map((x) => x.file),
    'project:list': async () => listProjects(),
    /** The newer version of the open project, if another device saved it (and you have no unsaved changes). */
    'project:poll': async ({ file, dirty }) => {
      if (!file || dirty) return null;
      const r = await checkForUpdate(file);
      if (r) allowProjectMedia(r.project);
      return r;
    },

    'export:begin': async () => {
      const jobId = uid('exp');
      const dir = path.join(RENDER_DIR, jobId);
      await fsp.mkdir(dir, { recursive: true });
      exportJobs.set(jobId, { dir, abort: new AbortController() });
      return { jobId };
    },
    'export:frame': async ({ jobId, name, data }) => {
      const job = exportJobs.get(jobId);
      if (!job || !/^ov_\d+\.png$/.test(name)) throw new Error('Bad export frame');
      await fsp.writeFile(path.join(job.dir, name), data instanceof Uint8Array ? data : new Uint8Array(data));
      return true;
    },
    'export:run': async ({ jobId, project, outFile, quality, gpu, width, height, fps, overlay }) => {
      const job = exportJobs.get(jobId);
      if (!job) throw new Error('Unknown export job');
      if (overlay && !overlay.every((s) => /^ov_\d+\.png$/.test(s.file))) throw new Error('Bad overlay list');
      try {
        const p = await fromStored(toStored(project));
        const res = await exportProject(p, { jobDir: job.dir, outFile, quality, gpu, width, height, fps, overlay }, {
          signal: job.abort.signal,
          onProgress: (progress) => send('export:progress', { jobId, progress }),
        });
        let credits = null;
        try { credits = await writeCredits(p, outFile); } catch { /* the video itself is fine */ }
        return { ...res, credits };
      } finally {
        exportJobs.delete(jobId);
        fsp.rm(job.dir, { recursive: true, force: true }).catch(() => {});
      }
    },
    'export:cancel': async (jobId) => {
      const job = exportJobs.get(jobId);
      if (job) {
        job.abort.abort();
        exportJobs.delete(jobId);
        fsp.rm(job.dir, { recursive: true, force: true }).catch(() => {});
      }
      return true;
    },

    'settings:get': async () => ({ settings: getSettings(), secrets: secretStatus(), whisper: whisperStatus(), nvenc: await hasNvenc(), sync: { synced: SYNCED, paired: isPaired(), folder: USER_DIR, scan: !!host.canPairByScan } }),
    'settings:update': async (patch) => {
      const before = getSettings().higgsfieldMode;
      const s = updateSettings(patch);
      if (s.higgsfieldMode !== before) hf.models.clear();
      return s;
    },
    'secrets:set': async ({ name, value }) => {
      if (!SECRET_NAMES.has(name)) throw new Error('Unknown setting');
      setSecret(name, typeof value === 'string' ? value.trim() : null);
      return secretStatus();
    },
    'secrets:testClaude': async () => {
      const apiKey = getSecret('anthropicApiKey');
      if (!apiKey) return { ok: false, message: 'No key saved yet.' };
      try {
        const client = claudeClient(apiKey, { maxRetries: 1 });
        const m = await client.models.retrieve('claude-opus-5-5');
        return { ok: true, message: `Connected — ${m.display_name || 'Claude Opus 5.5'} is ready.` };
      } catch (e) {
        const status = e?.status;
        if (status === 401) return { ok: false, message: 'That key was rejected. Copy it again from console.anthropic.com.' };
        if (status === 403 || status === 404) return { ok: false, message: 'This key cannot use Claude Opus 5.5. Check your Anthropic Console plan.' };
        return { ok: false, message: `Could not reach Claude: ${e.message}` };
      }
    },

    /** The pairing code your iPhone/iPad scans to get your keys (shown on the PC). */
    'sync:pairing': async () => {
      if (!SYNCED) return { synced: false };
      ensurePairingKey();
      await pushKeys().catch(() => {});
      return { synced: true, svg: await host.qrSvg(pairingCode()), folder: USER_DIR };
    },
    'sync:pair': async (code) => { const changed = await pairWith(code); return { changed, secrets: secretStatus() }; },
    'sync:keys': async () => syncKeysNow(),

    'ai:run': async (args) => assistant.run(args),
    'ai:cancel': async () => { assistant.cancel(); return true; },
    'ai:reset': async (projectId) => { assistant.reset(projectId); return true; },

    'hf:status': async () => hf.status(),
    'hf:connect': async () => hf.connect(),
    'hf:disconnect': async () => hf.disconnect(),
    'hf:models': async (type) => hf.listModels(type),
    'hf:quote': async (req) => {
      const inputs = [];
      for (const inp of req.inputs || []) {
        if (!inp?.file || !isAllowed(inp.file)) throw new Error('That file is not part of this project.');
        inputs.push({ role: String(inp.role), file: await hfSafeFile(inp.file) });
      }
      return hf.quote({ ...req, inputs });
    },
    'hf:generate': async ({ quoteId, confirmed }) => hf.generate(quoteId, confirmed),
    'hf:jobs': async () => hf.listJobs(),

    'captions:status': async () => whisperStatus(),
    'captions:install': async () => {
      await ensureWhisper((p) => send('captions:progress', p));
      return whisperStatus();
    },
    'captions:transcribe': async ({ media }) => {
      if (!isAllowed(media.path)) throw new Error('Unknown media');
      if (!whisperStatus().installed) throw new Error('Auto-captions are not set up yet.');
      return transcribe(media, (p) => send('captions:progress', { ...p, mediaId: media.id }));
    },

    'music:moods': async () => MOOD_LIST,
    'music:search': async (q) => searchMusic(q || {}),
    'music:add': async ({ trackId }) => libraryMedia(String(trackId || '')),

    'shell:reveal': async (file) => { if (file && (await exists(file))) await host.reveal(file); return true; },
    'shell:open': async (file) => {
      if (file && (await exists(file)) && (/\.(mp4|mov|png|jpg|webm)$/i.test(file) || / - music credits\.txt$/i.test(file))) await host.openFile(file);
      return true;
    },
    'shell:openFolder': async (which) => {
      const dirs = { projects: PROJECTS_DIR, exports: getSettings().exportFolder || EXPORTS_DIR, generated: GENERATED_DIR, library: USER_DIR };
      if (dirs[which]) await host.openFolder(dirs[which]);
      return true;
    },
    'shell:external': async (url) => { if (EXTERNAL_OK.test(String(url))) await host.openExternal(url); return true; },
  };

  return {
    handlers,
    stop() { for (const job of exportJobs.values()) job.abort.abort(); },
    /** Start-up and every so often: bring in keys changed on your other devices. */
    syncKeysNow,
    /** At start-up: brings in newer keys, then shares this device's (including ones saved before syncing existed). */
    shareKeysNow: () => pushKeys().catch(() => false),
  };
}
