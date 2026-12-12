// Moves your keys (Claude key, Higgsfield key and sign-in) between your devices through
// Emberline/Settings/keys.emberkeys in iCloud Drive. That file is locked (AES-256-GCM) with a
// random pairing key that never goes into iCloud: your PC shows it as a QR code once and
// your iPhone/iPad scans it. Without that code the file is useless to anyone.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { USER_DIR, SYNCED } from './paths.js';
import { getSecret, setSecret, secretTime } from './settings.js';

export const KEYS_FILE = path.join(USER_DIR, 'Settings', 'keys.emberkeys');
const SHARED = ['anthropicApiKey', 'hfApiKeyId', 'hfApiKeySecret', 'hfOAuth'];
const PREFIX = 'emberline-pair:1:';
const subtle = () => globalThis.crypto.subtle;

const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function cryptoKey() {
  const raw = getSecret('syncKey');
  if (!raw) return null;
  return subtle().importKey('raw', unb64u(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Makes the pairing key on the device that has none yet (the PC). */
export function ensurePairingKey() {
  if (!getSecret('syncKey')) setSecret('syncKey', b64u(globalThis.crypto.getRandomValues(new Uint8Array(32))));
}

/** The text in the QR code. */
export function pairingCode() { return getSecret('syncKey') ? PREFIX + getSecret('syncKey') : null; }

async function readFile() {
  const key = await cryptoKey();
  if (!key) return null;
  let box;
  try { box = JSON.parse(await fsp.readFile(KEYS_FILE, 'utf8')); } catch { return null; }
  try {
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.data));
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new Error('Your keys in iCloud are locked with a different pairing code. Scan the code from your PC again.');
  }
}

/** Brings in keys your other devices changed more recently. Returns the names that changed. */
export async function pullKeys() {
  if (!SYNCED) return [];
  const data = await readFile();
  const changed = [];
  for (const [name, e] of Object.entries(data?.keys || {})) {
    if (!SHARED.includes(name) || !(e.at > secretTime(name))) continue;
    setSecret(name, e.value ?? null, { at: e.at, fromSync: true });
    changed.push(name);
  }
  return changed;
}

/** Writes this device's keys to iCloud, keeping any newer ones from other devices. */
export async function pushKeys() {
  const key = SYNCED && (await cryptoKey());
  if (!key) return false;
  await pullKeys().catch(() => null);
  const keys = {};
  for (const name of SHARED) {
    // Keys saved before syncing existed have no change time: send them as the oldest possible.
    const at = secretTime(name) || (getSecret(name) != null ? 1 : 0);
    if (at) keys[name] = { value: getSecret(name), at };
  }
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify({ v: 1, keys }))));
  await fsp.mkdir(path.dirname(KEYS_FILE), { recursive: true });
  await fsp.writeFile(`${KEYS_FILE}.tmp`, JSON.stringify({ v: 1, iv: b64(iv), data: b64(data) }));
  await fsp.rename(`${KEYS_FILE}.tmp`, KEYS_FILE);
  return true;
}

/** Saves a scanned pairing code (iPhone/iPad) and brings in the keys. Returns the names received. */
export async function pairWith(code) {
  const raw = String(code || '').trim();
  if (!raw.startsWith(PREFIX) || unb64u(raw.slice(PREFIX.length)).length !== 32) throw new Error('That isn\'t an Emberline pairing code. Scan the code shown in Emberline on your PC (Settings → iPhone & iPad).');
  const before = getSecret('syncKey');
  setSecret('syncKey', raw.slice(PREFIX.length));
  try { return await pullKeys(); } catch (e) { setSecret('syncKey', before); throw e; }
}

export const isPaired = () => !!getSecret('syncKey');
