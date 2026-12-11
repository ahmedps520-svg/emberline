// Where Emberline keeps things on the PC. App data (caches, settings) lives next to the app.
// Your projects, clips, music, AI generations and exports go in one "Emberline" folder:
// in iCloud Drive when iCloud for Windows is installed, so your iPhone and iPad see them too
// (otherwise in Documents). The iPhone/iPad app has its own version of this file.
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// EMBERLINE_DATA_DIR / EMBERLINE_USER_DIR let automated tests run in a sandbox, away from your real files.
export const DATA_DIR = process.env.EMBERLINE_DATA_DIR || path.join(APP_ROOT, 'data');
export const CACHE_DIR = path.join(DATA_DIR, 'cache');
export const RENDER_DIR = path.join(DATA_DIR, 'render');
export const TOOLS_DIR = path.join(DATA_DIR, 'tools');

const docs = path.join(os.homedir(), 'Documents');
const docsDir = path.join(fs.existsSync(docs) ? docs : os.homedir(), 'Emberline');
const icloud = path.join(os.homedir(), 'iCloudDrive');
const testDir = process.env.EMBERLINE_USER_DIR;
/** True when the Emberline folder is synced to your other devices. */
export const SYNCED = testDir ? process.env.EMBERLINE_SYNC === '1' : fs.existsSync(icloud);
export const USER_DIR = testDir || (SYNCED ? path.join(icloud, 'Emberline') : docsDir);
/** Where Emberline used to keep your things (moved into the synced folder on first start). */
export const LEGACY_USER_DIRS = !testDir && SYNCED ? [docsDir] : [];
/** Imported clips are copied into the Emberline folder, so they're on every device. */
export const COPY_IMPORTS = SYNCED;
export const DEVICE_NAME = 'PC';
export const MEDIA_DIR = path.join(USER_DIR, 'Media');
export const PROJECTS_DIR = path.join(USER_DIR, 'Projects');
export const EXPORTS_DIR = path.join(USER_DIR, 'Exports');
export const GENERATED_DIR = path.join(USER_DIR, 'AI Generations');
export const MUSIC_DIR = path.join(USER_DIR, 'Music Library'); // downloaded library tracks
export const MUSIC_DATA_DIR = path.join(DATA_DIR, 'music'); // catalog cache + which tracks you used

export const FFMPEG = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');
export const FFPROBE = require('ffprobe-static').path.replace('app.asar', 'app.asar.unpacked');

export function ensureDirs() {
  for (const d of [DATA_DIR, CACHE_DIR, RENDER_DIR, TOOLS_DIR, USER_DIR, PROJECTS_DIR, EXPORTS_DIR, GENERATED_DIR, MUSIC_DIR, MUSIC_DATA_DIR, MEDIA_DIR]) {
    fs.mkdirSync(d, { recursive: true });
  }
}
