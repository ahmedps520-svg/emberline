// Emberline on iPhone/iPad. Starts the shared engine (the same code the PC app runs in its
// main process) inside the app, and gives the editor UI the same `window.ember` bridge, so
// the editor code is identical on every device.
import { Capacitor } from '@capacitor/core';
import { Native, nativeCall } from './native.js';

const listeners = new Map();
const clone = (v) => (v === undefined ? v : structuredClone(v));
function emit(channel, payload) {
  for (const cb of listeners.get(channel) || []) {
    try { cb(clone(payload)); } catch (e) { console.error(`event ${channel}`, e); }
  }
}

// Problems during start-up are kept for the self-test (and shown in the console).
const startupErrors = [];
addEventListener('error', (e) => startupErrors.push(String(e.message || e)));
addEventListener('unhandledrejection', (e) => startupErrors.push(String(e.reason?.message || e.reason)));

let previewUrl = () => null;

async function freeName(dir, name, ext) {
  const safe = String(name || 'Video').replace(/[\\/:*?"<>|]+/g, '').trim() || 'Video';
  for (let i = 1; i < 500; i++) {
    const f = `${dir}/${safe}${i === 1 ? '' : ` ${i}`}${ext}`;
    try { await nativeCall('stat', { path: f }); } catch { return f; }
  }
  return `${dir}/${safe} ${Date.now()}${ext}`;
}

const ready = (async () => {
  const info = await Native.info();
  const folder = await Native.restoreFolder().catch(() => ({ path: null }));
  globalThis.__emberPaths = {
    data: `${info.library}/Application Support/Emberline`,
    cache: `${info.caches}/Emberline`,
    user: folder.path || `${info.documents}/Emberline`,
    synced: !!folder.path,
    device: info.device,
  };
  // Loaded only now: these read the folders above when they start.
  const P = await import('./paths.js');
  for (const d of P.ALL_DIRS) await nativeCall('mkdir', { path: d }).catch(() => {});
  const { initSettings, getSecret, getSettings } = await import('../main/settings.js');
  const { iosStore } = await import('./store-ios.js');
  await initSettings(iosStore);
  const { createHandlers } = await import('../main/handlers.js');
  const { newProjectFile } = await import('../main/library.js');
  previewUrl = (await import('../main/music.js')).previewUrl;

  const core = createHandlers({
    send: emit,
    version: `${info.version} (${info.build})`,
    pickMedia: async () => (await Native.pickMedia()).paths || [],
    pickProject: async () => null, // projects are listed in the Open menu
    pickSaveProject: (name) => newProjectFile(name),
    pickSaveExport: (name) => freeName(P.EXPORTS_DIR, name, '.mp4'),
    pickLocate: async () => (await Native.pickFile()).paths?.[0] || null,
    reveal: (file) => Native.share({ path: file }),
    openFile: (file) => Native.share({ path: file }), // Save Video, AirDrop, Messages…
    openFolder: (dir) => Native.openURL({ url: `shareddocuments://${encodeURI(dir)}` }),
    openExternal: (url) => Native.openURL({ url }),
    canPairByScan: true,
  });
  const h = core.handlers;

  // Only on iPhone/iPad.
  h['sync:scanAndPair'] = async () => {
    let code;
    try { code = (await Native.scanQR()).code; } catch (e) {
      if (e?.code !== 'UNAVAILABLE') throw e;
      code = prompt('Scanning isn\'t available here. Paste the pairing code instead:') || null;
    }
    return code ? h['sync:pair'](code) : null;
  };
  h['sync:chooseFolder'] = async () => !!(await Native.pickFolder()).path;
  const connect = h['hf:connect'];
  h['hf:connect'] = async () => {
    if (getSettings().higgsfieldMode !== 'apikey' && !getSecret('hfOAuth')?.tokens) await core.syncKeysNow();
    if (getSettings().higgsfieldMode !== 'apikey' && !getSecret('hfOAuth')?.tokens) {
      throw new Error('Connect Higgsfield in Emberline on your PC — the sign-in comes over to this device by itself once it\'s linked (Settings → Link to your PC).');
    }
    return connect();
  };
  h['app:close'] = async () => true;

  core.shareKeysNow();
  setInterval(() => core.syncKeysNow(), 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) core.syncKeysNow(); });

  if (info.selfTest) {
    import('./selftest.js').then((m) => m.run({ info, handlers: h, startupErrors })).catch((e) => console.error('self-test', e));
  }
  return core;
})();
ready.catch((e) => { startupErrors.push(`start-up: ${e.message}`); console.error('Emberline start-up failed', e); });

window.ember = {
  async invoke(channel, ...args) {
    const core = await ready;
    const fn = core.handlers[channel];
    if (!fn) throw new Error(`Blocked call: ${channel}`);
    return clone(await fn(...clone(args)));
  },
  on(channel, cb) {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(cb);
    return () => listeners.get(channel).delete(cb);
  },
  pathForFile: () => null,
  mediaUrl: (file) => Capacitor.convertFileSrc(file),
  musicPreviewUrl: (id) => previewUrl(id) || '',
  platform: 'ios',
};
