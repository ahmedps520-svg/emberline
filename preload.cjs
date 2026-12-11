// The only bridge between the editor UI and the rest of the app. The UI can call just
// these named actions — it never gets Node.js, file system or key access directly.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const INVOKE = new Set([
  'app:info', 'app:playback', 'app:close',
  'dialog:openMedia', 'dialog:openProject', 'dialog:saveProject', 'dialog:saveExport',
  'media:import', 'media:prepare', 'media:frame', 'media:segment', 'media:silences', 'media:locate',
  'project:save', 'project:open', 'project:autosave', 'project:restore', 'project:recent', 'project:list', 'project:poll',
  'sync:pairing', 'sync:pair', 'sync:keys',
  'export:begin', 'export:frame', 'export:run', 'export:cancel',
  'settings:get', 'settings:update', 'secrets:set', 'secrets:testClaude',
  'ai:run', 'ai:cancel', 'ai:reset',
  'hf:status', 'hf:connect', 'hf:disconnect', 'hf:models', 'hf:quote', 'hf:generate', 'hf:jobs',
  'captions:status', 'captions:install', 'captions:transcribe',
  'music:moods', 'music:search', 'music:add',
  'shell:reveal', 'shell:open', 'shell:openFolder', 'shell:external',
]);
const EVENTS = new Set(['media:update', 'export:progress', 'ai:event', 'hf:job', 'hf:result', 'captions:progress', 'app:close-request', 'project:conflict', 'secrets:changed']);

contextBridge.exposeInMainWorld('ember', {
  invoke(channel, ...args) {
    if (!INVOKE.has(channel)) return Promise.reject(new Error(`Blocked call: ${channel}`));
    return ipcRenderer.invoke(channel, ...args);
  },
  on(channel, cb) {
    if (!EVENTS.has(channel)) throw new Error(`Blocked event: ${channel}`);
    const h = (_e, data) => cb(data);
    ipcRenderer.on(channel, h);
    return () => ipcRenderer.removeListener(channel, h);
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
});
