// node:fs/promises for the iPhone/iPad app: the same calls the shared engine uses on the PC,
// done by iOS (plugins/ember-native).
import { nativeCall, toBase64, fromBase64 } from './native.js';

const encOf = (o) => (typeof o === 'string' ? o : o?.encoding) || null;
const isText = (e) => e === 'utf8' || e === 'utf-8';

export async function readFile(path, opts) {
  const enc = encOf(opts);
  const r = await nativeCall('readFile', { path, encoding: isText(enc) ? 'utf8' : 'base64' });
  return isText(enc) ? r.data : fromBase64(r.data);
}

export async function writeFile(path, data) {
  if (typeof data === 'string') return void (await nativeCall('writeFile', { path, data, encoding: 'utf8' }));
  await nativeCall('writeFile', { path, data: toBase64(data instanceof Uint8Array ? data : new Uint8Array(data.buffer || data)), encoding: 'base64' });
}

export async function stat(path) {
  const r = await nativeCall('stat', { path });
  return { size: r.size, mtimeMs: r.mtimeMs, isFile: () => r.isFile, isDirectory: () => r.isDirectory };
}

export async function access(path) { await stat(path); }

export async function mkdir(path) { await nativeCall('mkdir', { path }); }

export async function rm(path, opts = {}) { await nativeCall('rm', { path, force: !!opts.force }); }

export async function rename(from, to) { await nativeCall('rename', { from, to }); }

export async function copyFile(from, to) { await nativeCall('copyFile', { from, to }); }

export async function readdir(path, opts = {}) {
  const { entries } = await nativeCall('readdir', { path });
  if (!opts.withFileTypes) return entries.map((e) => e.name);
  return entries.map((e) => ({ name: e.name, isFile: () => e.isFile, isDirectory: () => e.isDirectory }));
}

export default { readFile, writeFile, stat, access, mkdir, rm, rename, copyFile, readdir };
