// Internet access that works differently per device. On the PC these are plain web requests.
// The iPhone/iPad app swaps this file for one that goes through iOS directly, because some
// sites (Incompetech, Higgsfield) don't accept requests made from inside an app's web view.
import fsp from 'node:fs/promises';
import path from 'node:path';

/** fetch() for any site. */
export const netFetch = (url, init) => fetch(url, init);

/** Downloads url into file (written whole, so a half download never looks finished). Returns { size, type }. */
export async function downloadToFile(url, file, { headers = {}, timeoutMs = 120000 } = {}) {
  const r = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw Object.assign(new Error(`Download failed (${r.status})`), { status: r.status });
  const type = r.headers.get('content-type') || '';
  const bytes = new Uint8Array(await r.arrayBuffer());
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(`${file}.part`, bytes);
  await fsp.rename(`${file}.part`, file);
  return { size: bytes.length, type };
}

/** Sends a file's bytes to url (e.g. a signed upload link). Returns { ok, status, text }. */
export async function uploadFile(url, file, { method = 'PUT', headers = {} } = {}) {
  const r = await fetch(url, { method, headers, body: await fsp.readFile(file) });
  return { ok: r.ok, status: r.status, text: await r.text().catch(() => '') };
}

/** Base64 of some bytes. */
export const toBase64 = (bytes) => Buffer.from(bytes).toString('base64');
