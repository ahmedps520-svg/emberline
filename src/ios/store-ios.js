// iPhone/iPad storage: settings as a file on the device, secrets in the iOS Keychain.
// Writes are queued so they land in the order they were made.
import fsp from './fs.js';
import { nativeCall } from './native.js';
import { DATA_DIR } from './paths.js';

const SETTINGS_FILE = `${DATA_DIR}/settings.json`;
let queue = Promise.resolve();
const later = (fn, what) => { queue = queue.then(fn).catch((e) => console.error(what, e)); };

export const iosStore = {
  async loadSettings() { try { return JSON.parse(await fsp.readFile(SETTINGS_FILE, 'utf8')); } catch { return null; } },
  saveSettings(s) { const text = JSON.stringify(s, null, 2); later(() => fsp.writeFile(SETTINGS_FILE, text), 'settings'); },
  async loadSecrets() { const r = await nativeCall('keychainGet', { key: 'secrets' }); try { return r.value ? JSON.parse(r.value) : null; } catch { return null; } },
  saveSecrets(s) { const value = JSON.stringify(s); later(() => nativeCall('keychainSet', { key: 'secrets', value }), 'keychain'); },
};
