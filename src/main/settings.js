// Settings (plain, per device) and secrets (API keys, sign-in tokens). Where they're kept
// is up to each device's storage: on the PC, secrets are encrypted with Windows' DPAPI;
// on iPhone/iPad they live in the Keychain. They never go into the code or the editor UI.
import { EXPORTS_DIR } from './paths.js';

const DEFAULTS = {
  higgsfieldMode: 'account', // 'account' (MCP sign-in, uses your plan credits) | 'apikey'
  exportQuality: 'standard',
  exportGpu: true,
  exportFolder: EXPORTS_DIR,
  claudeEffort: 'medium',
  autoInsertGenerations: true,
  recentProjects: [],
  onboarded: false,
};

let storage = { saveSettings() {}, saveSecrets() {} }; // in-memory until initSettings (tests)
let settings = { ...DEFAULTS };
let secrets = {};
const listeners = new Set();

/** Loads settings and secrets from this device's storage. Call once at start-up. */
export async function initSettings(store) {
  storage = store;
  settings = { ...DEFAULTS, ...((await store.loadSettings()) || {}) };
  secrets = (await store.loadSecrets()) || {};
  // A paste saved before keys were checked may hold extra text around the key: keep just the key.
  const raw = secrets.anthropicApiKey;
  if (raw && raw !== findClaudeKey(raw)) {
    const key = findClaudeKey(raw);
    if (key) secrets.anthropicApiKey = key; else delete secrets.anthropicApiKey;
    try { await store.saveSecrets(secrets); } catch { /* still fixed for this session */ }
  }
}

export function getSettings() { return settings; }

export function updateSettings(patch) {
  for (const [k, v] of Object.entries(patch || {})) if (k in DEFAULTS) settings[k] = v;
  storage.saveSettings(settings);
  return settings;
}

/** The Claude API key inside whatever was pasted ("sk-ant-" + letters, digits, - and _), or null. */
export function findClaudeKey(text) {
  return String(text ?? '').match(/sk-ant-[A-Za-z0-9_-]{20,}/)?.[0] ?? null;
}

export function getSecret(name) { return secrets[name] ?? null; }

/** When each secret last changed (used to merge keys between your devices). */
export function secretTime(name) { return secrets._at?.[name] || 0; }

/**
 * Saves (or with null, removes) a secret. `at` and `fromSync` are for keys arriving from your
 * other devices: they keep the original change time and don't get sent straight back.
 * `local` changes stay on this device and keep the old change time, so a newer value from
 * another device still wins (a Higgsfield sign-in that failed here may be fine over there).
 */
export function setSecret(name, value, { at, fromSync = false, local = false } = {}) {
  if (name === 'anthropicApiKey' && value) {
    value = findClaudeKey(value);
    if (!value) throw new Error('That isn\'t a Claude API key. Copy just the key (it starts with sk-ant-) and paste it again.');
  }
  if (value === null || value === undefined || value === '') delete secrets[name];
  else secrets[name] = value;
  secrets._at = { ...secrets._at, [name]: at ?? (local ? secretTime(name) : Date.now()) };
  storage.saveSecrets(secrets);
  for (const cb of listeners) cb({ name, fromSync, local });
}

/** Calls cb({ name, fromSync, local }) whenever a secret changes. */
export function onSecretChange(cb) { listeners.add(cb); return () => listeners.delete(cb); }

const mask = (k) => (k ? `${k.slice(0, 7)}…${k.slice(-4)}` : null);

/** What the UI may know about secrets: only whether they exist (masked). */
export function secretStatus() {
  return {
    claudeKey: mask(secrets.anthropicApiKey),
    hfApiKey: secrets.hfApiKeyId ? mask(secrets.hfApiKeyId) : null,
    hfSignedIn: !!secrets.hfOAuth?.tokens,
  };
}
