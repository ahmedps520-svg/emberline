// Emberline — desktop entry point (Electron main process).
// Owns the window, a private app:// protocol for the UI and your media, and every
// privileged service: FFmpeg, project files, keys, Claude and Higgsfield.
import { app, BrowserWindow, ipcMain, dialog, protocol, shell, Menu } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  APP_ROOT, DATA_DIR, PROJECTS_DIR, EXPORTS_DIR, LEGACY_USER_DIRS, ensureDirs,
} from './src/main/paths.js';
import { isAllowed } from './src/main/media.js';
import { previewResponse } from './src/main/music.js';
import { initSettings, getSettings, updateSettings } from './src/main/settings.js';
import { pcStore } from './src/main/store-pc.js';
import { createHandlers, EXTERNAL_OK } from './src/main/handlers.js';
import { migrateLegacy } from './src/main/library.js';
import QRCode from 'qrcode';

ensureDirs();
// Keep Electron's own data (and the key that protects your secrets) inside the app folder.
app.setPath('userData', path.join(DATA_DIR, 'electron'));
app.setName('Emberline');
app.setAppUserModelId('Emberline.Editor'); // taskbar uses Emberline's icon, not Electron's
if (!app.requestSingleInstanceLock()) app.quit();

protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}]);

const RENDERER_DIR = path.join(APP_ROOT, 'src', 'renderer');
const SHARED_DIR = path.join(APP_ROOT, 'src', 'shared');
const ASSETS_DIR = path.join(APP_ROOT, 'assets');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/webm',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac',
};

let win = null;
const send = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };

// ------------------------------------------------------------------ app:// protocol

function serveFile(file, range, extraHeaders = {}) {
  let st;
  try { st = fs.statSync(file); } catch { return new Response('Not found', { status: 404 }); }
  if (!st.isFile()) return new Response('Not found', { status: 404 });
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const size = st.size;
  const m = range && /bytes=(\d*)-(\d*)/.exec(range);
  if (m && (m[1] || m[2])) {
    let start, end;
    if (m[1]) { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
    else { start = Math.max(0, size - Number(m[2])); end = size - 1; }
    if (start >= size || end < start) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), {
      status: 206,
      headers: { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', ...extraHeaders },
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)), {
    status: 200, headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes', ...extraHeaders },
  });
}

function handleAppProtocol(req) {
  const u = new URL(req.url);
  if (u.host !== 'emberline') return new Response('Not found', { status: 404 });
  if (u.pathname === '/music-preview') return previewResponse(u.searchParams.get('id') || '', req.headers.get('range'));
  if (u.pathname === '/media') {
    const f = u.searchParams.get('f');
    if (!f || !path.isAbsolute(f) || !isAllowed(f)) return new Response('Forbidden', { status: 403 });
    return serveFile(f, req.headers.get('range'));
  }
  let rel = decodeURIComponent(u.pathname);
  let base = RENDERER_DIR;
  if (rel.startsWith('/shared/')) { base = SHARED_DIR; rel = rel.slice('/shared'.length); }
  else if (rel.startsWith('/assets/')) { base = ASSETS_DIR; rel = rel.slice('/assets'.length); }
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.resolve(base, '.' + rel);
  if (!file.startsWith(base + path.sep)) return new Response('Forbidden', { status: 403 });
  return serveFile(file, null, { 'Cache-Control': 'no-cache' });
}

// ------------------------------------------------------------------ services

const safeFileName = (s, fallback) => String(s || fallback).replace(/[\\/:*?"<>|]+/g, '');

const MEDIA_EXTS = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'mts', 'm2ts', 'wmv', 'flv', 'gif', 'jpg', 'jpeg', 'png', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'avif', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma'];

const core = createHandlers({
  send,
  version: app.getVersion(),
  async pickMedia() {
    const r = await dialog.showOpenDialog(win, {
      title: 'Import media', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Video, photos and audio', extensions: MEDIA_EXTS }, { name: 'All files', extensions: ['*'] }],
    });
    return r.canceled ? [] : r.filePaths;
  },
  async pickProject() {
    const r = await dialog.showOpenDialog(win, { title: 'Open project', defaultPath: PROJECTS_DIR, properties: ['openFile'], filters: [{ name: 'Emberline project', extensions: ['ember'] }] });
    return r.canceled ? null : r.filePaths[0];
  },
  async pickSaveProject(name) {
    const r = await dialog.showSaveDialog(win, { title: 'Save project', defaultPath: path.join(PROJECTS_DIR, `${safeFileName(name, 'Untitled')}.ember`), filters: [{ name: 'Emberline project', extensions: ['ember'] }] });
    return r.canceled ? null : r.filePath;
  },
  async pickSaveExport(name, dir) {
    const r = await dialog.showSaveDialog(win, { title: 'Export video', defaultPath: path.join(dir, `${safeFileName(name, 'Video')}.mp4`), filters: [{ name: 'MP4 video', extensions: ['mp4'] }] });
    return r.canceled ? null : r.filePath;
  },
  async pickLocate(name) {
    const r = await dialog.showOpenDialog(win, { title: `Find "${name}"`, properties: ['openFile'] });
    return r.canceled ? null : r.filePaths[0];
  },
  reveal: (file) => shell.showItemInFolder(file),
  openFile: (file) => shell.openPath(file),
  openFolder: (dir) => shell.openPath(dir),
  openExternal: (url) => shell.openExternal(url),
  qrSvg: (text) => QRCode.toString(text, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' }),
});

for (const [channel, fn] of Object.entries(core.handlers)) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!event.senderFrame?.url?.startsWith('app://emberline/')) throw new Error('Blocked');
    return fn(...args);
  });
}

// ------------------------------------------------------------------ window

function createWindow() {
  win = new BrowserWindow({
    width: 1600, height: 960, minWidth: 1180, minHeight: 700,
    show: false, backgroundColor: '#09090d', title: 'Emberline',
    icon: path.join(ASSETS_DIR, 'icon.ico'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0c0c12', symbolColor: '#c9c9d6', height: 44 },
    webPreferences: {
      preload: path.join(APP_ROOT, 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      spellcheck: true, backgroundThrottling: false,
    },
  });
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (EXTERNAL_OK.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://emberline/')) e.preventDefault(); });
  win.on('close', (e) => {
    if (win.__allowClose) return;
    e.preventDefault();
    win.webContents.send('app:close-request'); // lets the editor save your session first
    setTimeout(() => { if (win && !win.isDestroyed()) { win.__allowClose = true; win.close(); } }, 3000);
  });
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
  });
  win.loadURL('app://emberline/index.html');
}

ipcMain.handle('app:close', (event) => {
  if (!event.senderFrame?.url?.startsWith('app://emberline/')) return false;
  core.stop();
  win.__allowClose = true;
  win.close();
  return true;
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

/** Settings, keys, and (first time with iCloud) your things from the old Documents\\Emberline folder. */
async function startUp() {
  await initSettings(pcStore);
  const legacyExports = LEGACY_USER_DIRS.map((d) => path.join(d, 'Exports'));
  if (!getSettings().exportFolder || legacyExports.includes(getSettings().exportFolder)) updateSettings({ exportFolder: EXPORTS_DIR });
  if (LEGACY_USER_DIRS.length) await migrateLegacy().catch((e) => console.error('Moving your files to iCloud Drive:', e));
  core.shareKeysNow();
  setInterval(() => core.syncKeysNow(), 60 * 1000);
}

app.whenReady().then(async () => {
  await startUp();
  Menu.setApplicationMenu(null);
  protocol.handle('app', handleAppProtocol);
  createWindow();
});

app.on('window-all-closed', () => app.quit());
