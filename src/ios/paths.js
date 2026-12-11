// Where Emberline keeps things on iPhone/iPad. Your projects, clips, music, AI generations and
// exports live in the Emberline folder you chose in iCloud Drive (the same one your PC uses);
// caches and settings stay on the device. host.js fills in globalThis.__emberPaths first.
const P = globalThis.__emberPaths;
const join = (...a) => a.join('/').replace(/\/+/g, '/');

export const APP_ROOT = P.data;
export const DATA_DIR = P.data;
export const CACHE_DIR = join(P.cache, 'cache');
export const RENDER_DIR = join(P.cache, 'render');
export const TOOLS_DIR = join(P.data, 'tools');
export const SYNCED = P.synced;
export const USER_DIR = P.user;
export const LEGACY_USER_DIRS = [];
export const COPY_IMPORTS = true; // picked photos/files arrive as temporary copies
export const DEVICE_NAME = P.device;
export const MEDIA_DIR = join(USER_DIR, 'Media');
export const PROJECTS_DIR = join(USER_DIR, 'Projects');
export const EXPORTS_DIR = join(USER_DIR, 'Exports');
export const GENERATED_DIR = join(USER_DIR, 'AI Generations');
export const MUSIC_DIR = join(USER_DIR, 'Music Library');
export const MUSIC_DATA_DIR = join(DATA_DIR, 'music');
export const FFMPEG = null;
export const FFPROBE = null;
export const ALL_DIRS = [DATA_DIR, CACHE_DIR, RENDER_DIR, USER_DIR, MEDIA_DIR, PROJECTS_DIR, EXPORTS_DIR, GENERATED_DIR, MUSIC_DIR, MUSIC_DATA_DIR];
export function ensureDirs() { /* host.js makes the folders (async on iOS) */ }
