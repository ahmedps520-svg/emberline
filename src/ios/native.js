// The iOS side of Emberline (plugins/ember-native), as seen from JavaScript.
import { registerPlugin } from '@capacitor/core';

export const Native = registerPlugin('EmberNative');

/** Base64 ↔ bytes (files cross the bridge as base64). */
export function toBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromBase64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Errors from iOS file calls, shaped like Node's (code ENOENT for missing files). */
export async function nativeCall(method, args) {
  try {
    return await Native[method](args);
  } catch (e) {
    const err = new Error(e?.message || String(e));
    if (e?.code) err.code = e.code;
    throw err;
  }
}
