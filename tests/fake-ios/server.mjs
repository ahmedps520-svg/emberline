// A stand-in for the iPhone/iPad side of Emberline (plugins/ember-native), so the iOS version of
// the app can be tested on the PC: the same web code runs in WebKit, and every native call comes
// here instead — done with real files (in a sandbox) and the real FFmpeg.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { FFMPEG, FFPROBE } from '../../src/main/paths.js';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.map': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.mov': 'video/mp4', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ico': 'image/x-icon' };

/**
 * root: sandbox folder (the "device" and its "iCloud Drive"). www: the built app.
 * Returns { url, state, calls, device, icloud, close }. Tests set state.pick / state.qr / state.folder.
 */
export async function startFakeIOS({ root, www, device = 'iPhone' }) {
  const dev = path.join(root, device);
  const dirs = { documents: path.join(dev, 'Documents'), library: path.join(dev, 'Library'), caches: path.join(dev, 'Library', 'Caches'), tmp: path.join(dev, 'tmp') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const icloud = path.join(root, 'iCloudDrive');
  fs.mkdirSync(icloud, { recursive: true });
  const keychainFile = path.join(dev, 'keychain.json');
  const bookmarkFile = path.join(dev, 'bookmark.txt');
  const state = { pick: [], qr: null, folder: path.join(icloud, 'Emberline'), selfTest: '' };
  const calls = [];
  const events = new Set();
  const jobs = new Map();
  const sendEvent = (name, data) => { for (const res of events) res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`); };
  // The app sees iOS-style paths ("/iPhone/Documents/…"); on this PC they live under root.
  const real = (p) => (typeof p === 'string' && p.startsWith('/') ? path.join(root, p) : p);
  const virt = (p) => '/' + path.relative(root, p).split(path.sep).join('/');
  const enoent = (p) => Object.assign(new Error(`ENOENT: no such file or directory, '${p}'`), { code: 'ENOENT' });

  const run = (exe, args, { cwd, id } = {}) => new Promise((resolve) => {
    const proc = spawn(exe, args, { cwd: cwd || undefined, windowsHide: true });
    if (id) jobs.set(id, proc);
    let out = '', err = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => {
      err += d;
      const m = /time=(\d+):(\d+):([\d.]+)/.exec(String(d));
      if (m && id) sendEvent('ffmpegProgress', { id, time: Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) });
    });
    proc.on('close', (code, signal) => { if (id) jobs.delete(id); resolve({ code, signal, out, err }); });
  });

  // FFmpegKit on iOS is FFmpeg 8 with Apple's encoder; this PC has FFmpeg 6 with x264.
  const toPcArgs = (args) => {
    const out = [];
    for (let i = 0; i < args.length; i++) {
      const a = real(args[i]);
      if (a === 'h264_videotoolbox') out.push('libx264');
      else if (a === '-allow_sw') i++;
      else out.push(a);
    }
    return out;
  };

  const native = {
    info: async () => ({ ...Object.fromEntries(Object.entries(dirs).map(([k, v]) => [k, virt(v)])), device, version: '1.0', build: '1', selfTest: state.selfTest }),
    readFile: async ({ path: p, encoding }) => {
      const buf = await fsp.readFile(p).catch(() => { throw enoent(p); });
      return { data: encoding === 'utf8' ? buf.toString('utf8') : buf.toString('base64') };
    },
    writeFile: async ({ path: p, data, encoding }) => {
      await fsp.mkdir(path.dirname(p), { recursive: true });
      await fsp.writeFile(p, encoding === 'utf8' ? data : Buffer.from(data, 'base64'));
      return {};
    },
    stat: async ({ path: p }) => {
      const st = await fsp.stat(p).catch(() => { throw enoent(p); });
      return { size: st.size, mtimeMs: st.mtimeMs, isFile: st.isFile(), isDirectory: st.isDirectory() };
    },
    readdir: async ({ path: p }) => {
      const ents = await fsp.readdir(p, { withFileTypes: true }).catch(() => { throw enoent(p); });
      return { entries: ents.filter((e) => !e.name.startsWith('.')).map((e) => ({ name: e.name, isFile: e.isFile(), isDirectory: e.isDirectory() })) };
    },
    mkdir: async ({ path: p }) => { await fsp.mkdir(p, { recursive: true }); return {}; },
    rm: async ({ path: p, force }) => { if (!force && !fs.existsSync(p)) throw enoent(p); await fsp.rm(p, { recursive: true, force: true }); return {}; },
    rename: async ({ from, to }) => { await fsp.rename(from, to).catch((e) => { throw e.code === 'ENOENT' ? enoent(from) : e; }); return {}; },
    copyFile: async ({ from, to }) => { await fsp.mkdir(path.dirname(to), { recursive: true }); await fsp.copyFile(from, to).catch(() => { throw enoent(from); }); return {}; },
    ensureLocal: async () => ({}),
    ffmpeg: async ({ id, args, cwd }) => {
      const r = await run(FFMPEG, toPcArgs(args), { cwd, id });
      return { returnCode: r.signal ? 255 : r.code, cancelled: !!r.signal, output: r.err };
    },
    ffmpegCancel: async ({ id }) => { jobs.get(id)?.kill(); return {}; },
    ffprobe: async ({ args }) => { const r = await run(FFPROBE, args.map(real)); return { returnCode: r.code, output: r.out + r.err }; },
    request: async ({ url, method, headers, body }) => {
      // The tests use made-up Higgsfield sign-ins: never send those to Higgsfield.
      if (/^https:\/\/[^/]*higgsfield\.ai\//i.test(url)) return { status: 503, headers: {}, body: 'Higgsfield is offline in tests' };
      const r = await fetch(url, { method, headers, body });
      return { status: r.status, headers: Object.fromEntries(r.headers.entries()), body: await r.text() };
    },
    download: async ({ url, path: p, headers }) => {
      const r = await fetch(url, { headers, redirect: 'follow' });
      if (!r.ok) return { status: r.status, size: 0, type: '' };
      const buf = Buffer.from(await r.arrayBuffer());
      await fsp.mkdir(path.dirname(p), { recursive: true });
      await fsp.writeFile(p, buf);
      return { status: r.status, size: buf.length, type: r.headers.get('content-type') || '' };
    },
    upload: async ({ url, path: p, method, headers }) => {
      const r = await fetch(url, { method: method || 'PUT', headers, body: await fsp.readFile(p) });
      return { status: r.status, body: await r.text() };
    },
    pickMedia: async () => {
      // Like the Photos picker: copies into a temporary folder.
      const tmp = path.join(dirs.tmp, 'Import', String(Date.now()));
      fs.mkdirSync(tmp, { recursive: true });
      const paths = state.pick.map((f) => { const d = path.join(tmp, path.basename(f)); fs.copyFileSync(f, d); return virt(d); });
      return { paths };
    },
    pickFile: async () => ({ paths: state.pick.slice(0, 1).map(virt) }),
    pickFolder: async () => { fs.mkdirSync(state.folder, { recursive: true }); fs.writeFileSync(bookmarkFile, state.folder); return { path: virt(state.folder) }; },
    restoreFolder: async () => ({ path: fs.existsSync(bookmarkFile) ? virt(fs.readFileSync(bookmarkFile, 'utf8')) : null }),
    scanQR: async () => ({ code: state.qr }),
    share: async () => ({}),
    openURL: async () => ({ ok: true }),
    keychainGet: async ({ key }) => { const kc = fs.existsSync(keychainFile) ? JSON.parse(fs.readFileSync(keychainFile, 'utf8')) : {}; return { value: kc[key] ?? null }; },
    keychainSet: async ({ key, value }) => {
      const kc = fs.existsSync(keychainFile) ? JSON.parse(fs.readFileSync(keychainFile, 'utf8')) : {};
      if (value == null) delete kc[key]; else kc[key] = value;
      fs.writeFileSync(keychainFile, JSON.stringify(kc));
      return {};
    },
  };

  function serveFile(req, res, file, extra = {}) {
    let st;
    try { st = fs.statSync(file); } catch { res.writeHead(404).end(); return; }
    if (!st.isFile()) { res.writeHead(404).end(); return; }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (m && (m[1] || m[2])) {
      const start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
      const end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
      res.writeHead(206, { 'Content-Type': type, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', ...extra });
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', ...extra });
    fs.createReadStream(file).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname.startsWith('/native/') && req.method === 'POST') {
      const method = u.pathname.slice(8);
      let body = '';
      for await (const c of req) body += c;
      const args = body ? JSON.parse(body) : {};
      calls.push({ method, args });
      for (const k of ['path', 'from', 'to', 'cwd']) if (args[k]) args[k] = real(args[k]);
      try {
        if (!native[method]) throw new Error(`No native method ${method}`);
        const out = await native[method](args);
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out ?? {}));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ message: e.message, code: e.code }));
      }
      return;
    }
    if (u.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(': hi\n\n');
      events.add(res);
      req.on('close', () => events.delete(res));
      return;
    }
    if (u.pathname === '/file') return serveFile(req, res, real(u.searchParams.get('path')));
    const rel = decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname);
    const file = path.resolve(www, '.' + rel);
    if (!file.startsWith(www)) { res.writeHead(403).end(); return; }
    serveFile(req, res, file, { 'Cache-Control': 'no-cache' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://localhost:${server.address().port}`;
  return {
    url, state, calls, device: dev, icloud, real, virt,
    close: () => new Promise((r) => { for (const e of events) e.end(); server.closeAllConnections?.(); server.close(r); }),
  };
}
