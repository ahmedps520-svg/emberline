// Your project library. Every project is a file in Emberline/Projects and saves itself as
// you work. Clips you import are copied into Emberline/Media, and paths inside that folder
// are stored relative to it, so the same project opens on your PC, iPhone and iPad.
// When two devices change the same project, nothing is lost: the other device's version
// is kept as a copy next to it.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { USER_DIR, PROJECTS_DIR, MEDIA_DIR, LEGACY_USER_DIRS, DEVICE_NAME } from './paths.js';
import { normalizeProject } from '../shared/model.js';

const exists = (f) => fsp.access(f).then(() => true, () => false);
const safeName = (s) => String(s || 'Untitled project').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled project';

/** True if file is inside dir. */
export function isInside(file, dir) {
  const r = path.relative(dir, file);
  return !!r && !r.startsWith('..') && !path.isAbsolute(r);
}

/** A copy of the project with media paths inside the Emberline folder made relative to it. */
export function toStored(project) {
  const p = JSON.parse(JSON.stringify(project));
  for (const m of Object.values(p.media || {})) {
    delete m.missing;
    if (m.path && isInside(m.path, USER_DIR)) m.rel = path.relative(USER_DIR, m.path).split(path.sep).join('/');
    else delete m.rel;
  }
  return p;
}

/** Turns a stored project back into one with this device's media paths. */
export async function fromStored(raw) {
  const p = normalizeProject(raw);
  for (const m of Object.values(p.media)) {
    if (m.rel) m.path = path.join(USER_DIR, ...m.rel.split('/'));
    else if (m.path) {
      // Saved before the folder moved into iCloud Drive: use the copy in the synced folder.
      const old = LEGACY_USER_DIRS.find((d) => isInside(m.path, d));
      const moved = old && path.join(USER_DIR, path.relative(old, m.path));
      if (moved && (await exists(moved))) m.path = moved;
    }
    m.missing = !m.path || !(await exists(m.path));
  }
  return p;
}

/** Copies a file into Emberline/Media (once — the same file isn't copied twice). Returns the copy. */
export async function bringIntoLibrary(file) {
  if (isInside(file, USER_DIR)) return file;
  await fsp.mkdir(MEDIA_DIR, { recursive: true });
  const size = (await fsp.stat(file)).size;
  const ext = path.extname(file);
  const stem = path.basename(file, ext);
  for (let i = 1; i < 1000; i++) {
    const dest = path.join(MEDIA_DIR, i === 1 ? `${stem}${ext}` : `${stem} (${i})${ext}`);
    const have = await fsp.stat(dest).catch(() => null);
    if (have?.size === size) return dest;
    if (!have) {
      await fsp.copyFile(file, `${dest}.part`);
      await fsp.rename(`${dest}.part`, dest);
      return dest;
    }
  }
  throw new Error('Too many files with this name in Emberline/Media');
}

// ------------------------------------------------------------------ project files

const known = new Map(); // project file -> savedAt of the version this device last read or wrote

async function readJson(file) { return JSON.parse(await fsp.readFile(file, 'utf8')); }

async function writeAtomic(file, text) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(`${file}.tmp`, text);
  await fsp.rename(`${file}.tmp`, file);
}

async function freeName(dir, name, ext = '.ember') {
  for (let i = 1; i < 1000; i++) {
    const f = path.join(dir, `${name}${i === 1 ? '' : ` ${i}`}${ext}`);
    if (!(await exists(f))) return f;
  }
  return path.join(dir, `${name} ${Date.now()}${ext}`);
}

/** A new file in Emberline/Projects for a project that hasn't been saved yet. */
export function newProjectFile(name) { return freeName(PROJECTS_DIR, safeName(name)); }

/** Keeps the file name in step with the project name (for projects in Emberline/Projects). */
export async function matchFileName(file, name) {
  if (path.dirname(file) !== PROJECTS_DIR) return file;
  const want = safeName(name);
  if (path.basename(file, '.ember').replace(/ \d+$/, '') === want) return file;
  const dest = await freeName(PROJECTS_DIR, want);
  try {
    await fsp.rename(file, dest);
    known.set(dest, known.get(file));
    known.delete(file);
    return dest;
  } catch { return file; }
}

export async function readProject(file) {
  const raw = await readJson(file);
  known.set(file, raw.savedAt || 0);
  return fromStored(raw);
}

/**
 * Saves a project. If another device changed the file since this one last saw it, that
 * version is kept as "Name (from iPhone, 14 Dec 10.32).ember" before this one is written.
 * Returns the file name the other version was kept as, or null.
 */
export async function writeProject(file, project) {
  let keptAs = null;
  const cur = await readJson(file).catch(() => null);
  if (cur?.savedAt && known.has(file) && cur.savedAt !== known.get(file) && cur.savedBy !== DEVICE_NAME) {
    const when = new Date(cur.savedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replace(/[,:]/g, (c) => (c === ':' ? '.' : ''));
    keptAs = await freeName(path.dirname(file), `${path.basename(file, '.ember')} (from ${safeName(cur.savedBy || 'another device')}, ${when})`);
    await writeAtomic(keptAs, JSON.stringify(cur));
  }
  const stored = toStored(project);
  stored.savedAt = Date.now();
  stored.savedBy = DEVICE_NAME;
  await writeAtomic(file, JSON.stringify(stored));
  known.set(file, stored.savedAt);
  return keptAs;
}

/** If another device saved this project since we last read it, returns the newer version. */
export async function checkForUpdate(file) {
  if (!file || !known.has(file)) return null;
  const raw = await readJson(file).catch(() => null);
  if (!raw?.savedAt || raw.savedAt === known.get(file) || raw.savedBy === DEVICE_NAME) return null;
  known.set(file, raw.savedAt);
  return { project: await fromStored(raw), by: raw.savedBy || 'another device' };
}

/** Every project in Emberline/Projects, newest first. */
export async function listProjects() {
  const names = await fsp.readdir(PROJECTS_DIR).catch(() => []);
  const out = [];
  for (const n of names) {
    if (!n.endsWith('.ember')) continue;
    const file = path.join(PROJECTS_DIR, n);
    const st = await fsp.stat(file).catch(() => null);
    if (st) out.push({ file, name: n.slice(0, -6), modified: Math.round(st.mtimeMs) });
  }
  return out.sort((a, b) => b.modified - a.modified);
}

/** Copies anything in the old Documents\Emberline folder into the synced folder (once, never overwriting). */
export async function migrateLegacy() {
  let copied = 0;
  const walk = async (from, to) => {
    for (const ent of await fsp.readdir(from, { withFileTypes: true }).catch(() => [])) {
      const a = path.join(from, ent.name), b = path.join(to, ent.name);
      if (ent.isDirectory()) await walk(a, b);
      else if (ent.isFile() && !(await exists(b))) {
        await fsp.mkdir(to, { recursive: true });
        await fsp.copyFile(a, b);
        copied++;
      }
    }
  };
  for (const d of LEGACY_USER_DIRS) await walk(d, USER_DIR);
  return copied;
}
