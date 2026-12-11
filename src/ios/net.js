// Internet access on iPhone/iPad. Claude and Openverse allow requests straight from the app's
// web view; other sites (Incompetech, Higgsfield, download links) go through iOS itself.
import { nativeCall, toBase64 as b64 } from './native.js';

const DIRECT = /^https:\/\/(api\.anthropic\.com|api\.openverse\.org)\//i;

function headerObject(h) {
  if (!h) return {};
  if (typeof Headers !== 'undefined' && h instanceof Headers) return Object.fromEntries(h.entries());
  if (Array.isArray(h)) return Object.fromEntries(h);
  return { ...h };
}

/** fetch() for any site. */
export async function netFetch(input, init = {}) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (DIRECT.test(url)) return fetch(input, init);
  const headers = headerObject(init.headers);
  const method = (init.method || 'GET').toUpperCase();
  // Higgsfield's optional "listen for server messages" stream isn't needed: say so, and it's skipped.
  if (method === 'GET' && /text\/event-stream/i.test(headers.accept || headers.Accept || '')) return new Response(null, { status: 405 });
  if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const body = init.body == null ? undefined : typeof init.body === 'string' ? init.body : String(init.body);
  const r = await nativeCall('request', { url, method, headers, body, timeoutMs: 120000 });
  const noBody = r.status === 204 || r.status === 304 || method === 'HEAD';
  return new Response(noBody ? null : r.body, { status: r.status, headers: r.headers });
}

/** Downloads url into file. Returns { size, type }. */
export async function downloadToFile(url, file, { headers = {}, timeoutMs = 120000 } = {}) {
  const r = await nativeCall('download', { url, path: file, headers, timeoutMs });
  if (r.status >= 400) throw Object.assign(new Error(`Download failed (${r.status})`), { status: r.status });
  return { size: r.size, type: r.type || '' };
}

/** Sends a file's bytes to url (e.g. a signed upload link). Returns { ok, status, text }. */
export async function uploadFile(url, file, { method = 'PUT', headers = {} } = {}) {
  const r = await nativeCall('upload', { url, path: file, method, headers });
  return { ok: r.status >= 200 && r.status < 300, status: r.status, text: r.body || '' };
}

export const toBase64 = b64;
