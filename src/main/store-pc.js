// The PC's storage for settings (JSON) and secrets (encrypted with Windows DPAPI via Electron).
import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import { DATA_DIR } from './paths.js';

const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const SECRETS_FILE = path.join(DATA_DIR, 'secrets.bin');

export const pcStore = {
  loadSettings() {
    try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { return null; }
  },
  saveSettings(s) { fs.writeFileSync(SETTINGS_FILE, JSON.stringify(s, null, 2)); },
  loadSecrets() {
    if (!fs.existsSync(SECRETS_FILE) || !safeStorage.isEncryptionAvailable()) return null;
    try { return JSON.parse(safeStorage.decryptString(fs.readFileSync(SECRETS_FILE))); } catch { return null; }
  },
  saveSecrets(s) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows secure storage is not available, so keys cannot be saved safely.');
    fs.writeFileSync(SECRETS_FILE, safeStorage.encryptString(JSON.stringify(s)));
  },
};
