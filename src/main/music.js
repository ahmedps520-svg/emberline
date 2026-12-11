// The free music library. Two sources, both free and without sign-up:
//  - Kevin MacLeod's Incompetech catalog: ~1,400 professionally made tracks, CC BY 4.0
//    (fine for monetized videos, with a credit line). Strong on cinematic/score music.
//  - Openverse (by WordPress / Creative Commons): searches hundreds of thousands of Creative
//    Commons tracks, mostly from Jamendo. Anonymous use allows 1,000 searches a day.
// Only licenses that allow putting music in a video are shown ("no derivatives" is excluded).
// Tracks download once into Documents\Emberline\Music Library and are reused after that.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { MUSIC_DIR, MUSIC_DATA_DIR } from './paths.js';
import { netFetch, downloadToFile } from './net.js';

const UA = 'Emberline/1.0 (personal desktop video editor)';
// The two overrides let automated tests use a local stand-in for these sites.
const INC = process.env.EMBERLINE_MUSIC_INCOMPETECH || 'https://incompetech.com/music/royalty-free/';
const OV = process.env.EMBERLINE_MUSIC_OPENVERSE || 'https://api.openverse.org/v1/audio/';
const CATALOG_FILE = path.join(MUSIC_DATA_DIR, 'incompetech.json');
const USED_FILE = path.join(MUSIC_DATA_DIR, 'used.json');
const WEEK = 7 * 24 * 3600 * 1000;

/** Moods and styles: the chips in the Music panel, and how words like "cinematic" are understood. */
export const MOODS = {
  cinematic: { label: 'Cinematic', feel: ['Epic', 'Intense', 'Uplifting', 'Mysterious', 'Somber'], genre: ['Soundtrack', 'Contemporary', 'Modern'], q: 'cinematic' },
  epic: { label: 'Epic', feel: ['Epic', 'Action', 'Intense', 'Driving'], genre: ['Soundtrack'], q: 'epic' },
  emotional: { label: 'Emotional', feel: ['Somber', 'Calming', 'Uplifting'], q: 'emotional' },
  inspiring: { label: 'Inspiring', feel: ['Uplifting', 'Bright', 'Driving'], q: 'inspiring' },
  happy: { label: 'Happy', feel: ['Bright', 'Bouncy', 'Uplifting', 'Humorous'], q: 'happy' },
  upbeat: { label: 'Upbeat', feel: ['Driving', 'Bouncy', 'Grooving', 'Bright'], q: 'upbeat' },
  chill: { label: 'Chill', feel: ['Relaxed', 'Calming', 'Grooving'], q: 'chill' },
  lofi: { label: 'Lo-fi', feel: ['Relaxed', 'Grooving'], genre: ['Urban', 'Jazz'], q: 'lofi' },
  ambient: { label: 'Ambient', feel: ['Calming', 'Mystical', 'Mysterious', 'Relaxed'], q: 'ambient' },
  dark: { label: 'Dark', feel: ['Dark', 'Eerie', 'Unnerving', 'Mysterious'], genre: ['Horror'], q: 'dark' },
  suspense: { label: 'Suspense', feel: ['Suspenseful', 'Unnerving', 'Mysterious', 'Intense'], q: 'suspense' },
  action: { label: 'Action', feel: ['Action', 'Aggressive', 'Driving', 'Intense'], q: 'action' },
  romantic: { label: 'Romantic', feel: ['Calming', 'Relaxed', 'Somber'], q: 'romantic' },
  sad: { label: 'Sad', feel: ['Somber', 'Calming'], q: 'sad' },
  funny: { label: 'Funny', feel: ['Humorous', 'Bouncy'], q: 'funny' },
  piano: { label: 'Piano', instruments: ['Piano'], q: 'piano' },
  orchestral: { label: 'Orchestral', instruments: ['Strings', 'Orchestra', 'Brass'], genre: ['Classical', 'Soundtrack'], q: 'orchestral' },
  electronic: { label: 'Electronic', genre: ['Electronica'], q: 'electronic' },
  hiphop: { label: 'Hip hop', genre: ['Urban'], q: 'hip hop' },
  rock: { label: 'Rock', genre: ['Rock'], q: 'rock' },
  acoustic: { label: 'Acoustic', instruments: ['Guitar'], q: 'acoustic' },
  jazz: { label: 'Jazz', genre: ['Jazz'], q: 'jazz' },
  corporate: { label: 'Corporate', feel: ['Bright', 'Uplifting', 'Driving'], q: 'corporate' },
  world: { label: 'World', genre: ['World', 'Latin', 'African'], q: 'world' },
};
const SYNONYMS = {
  film: 'cinematic', movie: 'cinematic', score: 'cinematic', trailer: 'epic', heroic: 'epic', powerful: 'epic',
  calm: 'chill', relaxing: 'chill', relaxed: 'chill', peaceful: 'ambient', atmospheric: 'ambient',
  scary: 'dark', horror: 'dark', creepy: 'dark', tense: 'suspense', tension: 'suspense', thriller: 'suspense',
  energetic: 'upbeat', energy: 'upbeat', fun: 'happy', cheerful: 'happy', love: 'romantic', wedding: 'romantic',
  melancholy: 'sad', motivational: 'inspiring', uplifting: 'inspiring', beats: 'hiphop', 'lo-fi': 'lofi',
  edm: 'electronic', synth: 'electronic', guitar: 'acoustic', classical: 'orchestral', comedy: 'funny',
  sports: 'action', fight: 'action', business: 'corporate', travel: 'inspiring', vlog: 'upbeat',
};

// ------------------------------------------------------------------ helpers

const known = new Map(); // id -> { track, url, ext } for every track shown (only these can be previewed/downloaded)
const searchCache = new Map(); // Openverse responses, 1 hour
let catalog = null; // Incompetech, parsed
let catalogLoading = null;

const words = (q) => String(q || '').toLowerCase().replace(/[^a-z0-9\- ]+/g, ' ').split(/\s+/).filter(Boolean);
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const safeName = (s) => String(s).replace(/[<>:"/\\|?*\x00-\x1f]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 90) || 'track';

function moodsIn(query) {
  const out = new Set();
  for (const w of words(query)) {
    const k = SYNONYMS[w] || w.replace(/-/g, '');
    if (MOODS[k]) out.add(k);
  }
  return [...out];
}

async function getJson(url) {
  const r = await netFetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  if (r.status === 429) throw new Error('The online music search is busy (daily limit reached). The Incompetech tracks still work — try again later for more.');
  if (!r.ok) throw new Error(`Music search failed (${r.status})`);
  return r.json();
}

async function readJson(file, fallback) { try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; } }
async function writeJson(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(data));
}

// ------------------------------------------------------------------ Incompetech

async function loadCatalog() {
  if (catalog) return catalog;
  if (catalogLoading) return catalogLoading;
  catalogLoading = (async () => {
    let cached = await readJson(CATALOG_FILE, null);
    if (!cached || Date.now() - cached.at > WEEK) {
      try {
        const [pieces, genres] = await Promise.all([getJson(`${INC}pieces.json`), getJson(`${INC}genre.json`)]);
        cached = { at: Date.now(), pieces, genres };
        await writeJson(CATALOG_FILE, cached);
      } catch (e) {
        if (!cached) throw new Error(`Couldn't load the music library — check your internet connection. (${e.message})`);
      }
    }
    const genreName = Object.fromEntries((cached.genres || []).map((g) => [String(g.id), g.genre]));
    const list = (Array.isArray(cached.pieces) ? cached.pieces : Object.values(cached.pieces)).filter((t) => t?.filename && t.title);
    catalog = list.map((t) => {
      const [hh, mm, ss] = String(t.length || '0:0:0').split(':').map(Number);
      const feel = String(t.feel || '').split(',').map((s) => s.trim()).filter(Boolean);
      const genre = String(t.genre || '').split(',').map((g) => genreName[g.trim()]).filter(Boolean);
      const track = {
        id: `inc:${t.filename}`, title: t.title, artist: 'Kevin MacLeod', provider: 'Incompetech',
        seconds: (hh || 0) * 3600 + (mm || 0) * 60 + (ss || 0), bpm: Number(t.bpm) || null,
        tags: [...feel, ...genre], genre: genre[0] || null, instruments: t.instruments || '',
        description: t.description || '', license: 'CC BY 4.0', commercial: true,
        attribution: `"${t.title}" Kevin MacLeod (incompetech.com)\nLicensed under Creative Commons: By Attribution 4.0 License\nhttp://creativecommons.org/licenses/by/4.0/`,
        page: 'https://incompetech.com/music/royalty-free/music.html',
      };
      return { track, url: INC + 'mp3-royaltyfree/' + encodeURIComponent(t.filename), ext: 'mp3', feel, genre, text: `${t.title} ${t.description} ${t.instruments}`.toLowerCase() };
    });
    return catalog;
  })();
  try { return await catalogLoading; } finally { catalogLoading = null; }
}

function scoreIncompetech(rec, moods, terms) {
  let s = 0;
  for (const k of moods) {
    const m = MOODS[k];
    // Each word counts about equally, so "chill piano" means chill AND piano, not just very chill.
    s += Math.min(2, (m.feel || []).filter((f) => rec.feel.includes(f)).length) * 3;
    if ((m.genre || []).some((g) => rec.genre.includes(g))) s += 2;
    if ((m.instruments || []).some((i) => rec.track.instruments.includes(i))) s += 6;
  }
  for (const w of terms) {
    if (rec.feel.some((f) => f.toLowerCase() === w) || rec.genre.some((g) => g.toLowerCase() === w)) s += 3;
    else if (rec.track.title.toLowerCase().includes(w)) s += 2;
    else if (rec.text.includes(w)) s += 1;
  }
  return s;
}

async function searchIncompetech(query, { minSec = 0, maxSec = Infinity } = {}) {
  const cat = await loadCatalog();
  const moods = moodsIn(query);
  const terms = words(query).filter((w) => !MOODS[SYNONYMS[w] || w] && w.length > 2);
  const out = [];
  for (const rec of cat) {
    if (rec.track.seconds < minSec || rec.track.seconds > maxSec) continue;
    const score = moods.length || terms.length ? scoreIncompetech(rec, moods, terms) : 1;
    if (score > 0) out.push({ rec, score: score + Math.random() * 1.5 }); // a little shuffle among equals
  }
  return out.sort((a, b) => b.score - a.score).map((x) => x.rec);
}

// ------------------------------------------------------------------ Openverse

const PROVIDERS = { jamendo: 'Jamendo', ccmixter: 'ccMixter', freesound: 'Freesound', wikimedia_audio: 'Wikimedia' };

function fromOpenverse(r) {
  if (!r?.url || !r.id || /nd/.test(r.license || '')) return null;
  const seconds = Math.round((r.duration || 0) / 1000);
  if (seconds < 20) return null;
  const lic = r.license === 'cc0' ? 'CC0 (public domain)' : r.license === 'pdm' ? 'Public domain' : `CC ${String(r.license).toUpperCase()} ${r.license_version || ''}`.trim();
  const ext = /ogg/.test(r.filetype) ? 'ogg' : /wav/.test(r.filetype) ? 'wav' : /flac/.test(r.filetype) ? 'flac' : 'mp3';
  const track = {
    id: `ov:${r.id}`, title: r.title || 'Untitled', artist: r.creator || 'Unknown artist', provider: PROVIDERS[r.source] || r.source || 'Openverse',
    seconds, bpm: null, tags: [...(r.genres || []), ...(r.tags || []).map((t) => t.name)].filter((t) => t && t.length < 24).slice(0, 8),
    genre: r.genres?.[0] || null, license: lic, commercial: !/nc/.test(r.license || ''),
    attribution: r.attribution || `"${r.title}" by ${r.creator} (${lic})`, page: r.foreign_landing_url || null,
  };
  return { track, url: r.url, ext };
}

async function searchOpenverse(query, { page = 1, commercialOnly = false, pageSize = 20 } = {}) {
  const moods = moodsIn(query);
  const q = [...new Set([...moods.map((k) => MOODS[k].q), ...words(query).filter((w) => !moods.includes(SYNONYMS[w] || w))])].join(' ') || 'music';
  const params = new URLSearchParams({ q, category: 'music', license_type: commercialOnly ? 'commercial,modification' : 'modification', page_size: String(pageSize), page: String(page) });
  const url = `${OV}?${params}`;
  let res = searchCache.get(url);
  if (!res || Date.now() - res.at > 3600e3) {
    res = { at: Date.now(), data: await getJson(url) };
    searchCache.set(url, res);
  }
  const recs = (res.data.results || []).map(fromOpenverse).filter((r) => r && (!commercialOnly || r.track.commercial));
  return { recs, pages: res.data.page_count || 0 };
}

// ------------------------------------------------------------------ public API

let used = null; // track id -> when it was last added (kept in memory, saved to disk)
async function usedMap() { used ??= await readJson(USED_FILE, {}); return used; }
export async function markUsed(id) {
  const u = await usedMap();
  u[id] = Date.now();
  const keep = Object.entries(u).sort((a, b) => b[1] - a[1]).slice(0, 1000);
  used = Object.fromEntries(keep);
  await writeJson(USED_FILE, used);
}

const remember = (rec) => { known.set(rec.track.id, rec); return rec.track; };
const durationFilter = (len) => ({ short: [0, 75], medium: [75, 200], long: [200, Infinity] }[len] || [0, Infinity]);

/** For the Music panel: page 1, 2, ... of results, Incompetech and Openverse interleaved. */
export async function searchMusic({ query = '', page = 1, length = 'any', commercialOnly = false, shuffle: mix = false }) {
  const [minSec, maxSec] = durationFilter(length);
  const per = 8;
  const [inc, ov] = await Promise.allSettled([
    searchIncompetech(query, { minSec, maxSec }),
    (async () => {
      if (!mix) return searchOpenverse(query, { page, commercialOnly });
      const first = await searchOpenverse(query, { page: 1, commercialOnly }); // "Shuffle": a random page
      const pick = 1 + Math.floor(Math.random() * Math.min(first.pages || 1, 8));
      return pick === 1 ? first : searchOpenverse(query, { page: pick, commercialOnly });
    })(),
  ]);
  if (inc.status === 'rejected' && ov.status === 'rejected') throw inc.reason;
  const a = inc.status === 'fulfilled' ? (mix ? shuffle(inc.value.slice(0, 60)).slice(0, per) : inc.value.slice((page - 1) * per, page * per)) : [];
  const b = ov.status === 'fulfilled' ? ov.value.recs.filter((r) => r.track.seconds >= minSec && r.track.seconds <= maxSec) : [];
  const used = await usedMap();
  const tracks = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i]) tracks.push(remember(a[i]));
    if (b[2 * i]) tracks.push(remember(b[2 * i]));
    if (b[2 * i + 1]) tracks.push(remember(b[2 * i + 1]));
  }
  return {
    tracks: tracks.map((t) => ({ ...t, used: !!used[t.id] })),
    more: (inc.status === 'fulfilled' && inc.value.length > page * per) || (ov.status === 'fulfilled' && ov.value.pages > page),
    note: ov.status === 'rejected' ? ov.reason.message : inc.status === 'rejected' ? inc.reason.message : null,
  };
}

/**
 * For the AI: a fresh, varied set of candidates every call. Mixes the best Incompetech matches with
 * a random page of Openverse results, and puts tracks used before at the end (marked).
 */
export async function pickMusic({ query = '', minSec = 30, maxSec = Infinity, commercialOnly = false, count = 12 }) {
  const [inc, ov] = await Promise.allSettled([
    searchIncompetech(query, { minSec, maxSec }),
    (async () => {
      const first = await searchOpenverse(query, { page: 1, commercialOnly });
      const pages = Math.min(first.pages, 8);
      if (pages <= 1) return first.recs;
      const other = await searchOpenverse(query, { page: 2 + Math.floor(Math.random() * (pages - 1)), commercialOnly }).catch(() => ({ recs: [] }));
      return [...first.recs, ...other.recs];
    })(),
  ]);
  if (inc.status === 'rejected' && ov.status === 'rejected') throw inc.reason;
  const pool = [
    ...(inc.status === 'fulfilled' ? shuffle(inc.value.slice(0, 40)) : []).slice(0, Math.ceil(count * 0.6)),
    ...(ov.status === 'fulfilled' ? shuffle(ov.value.filter((r) => r.track.seconds >= minSec && r.track.seconds <= maxSec)) : []).slice(0, count),
  ];
  const used = await usedMap();
  const ranked = shuffle(pool).sort((x, y) => (used[x.track.id] ? 1 : 0) - (used[y.track.id] ? 1 : 0)).slice(0, count);
  return ranked.map((rec) => {
    const t = remember(rec);
    return {
      track_id: t.id, title: t.title, artist: t.artist, seconds: t.seconds, mood_and_genre: t.tags.slice(0, 6).join(', '),
      bpm: t.bpm, about: t.description ? t.description.slice(0, 120) : undefined, source: t.provider,
      ok_for_monetized_videos: t.commercial, used_before: !!used[t.id],
    };
  });
}

async function lookup(id) {
  if (known.has(id)) return known.get(id);
  if (id.startsWith('inc:')) {
    const rec = (await loadCatalog()).find((r) => r.track.id === id);
    if (rec) return rec;
  } else if (id.startsWith('ov:')) {
    const rec = fromOpenverse(await getJson(`${OV}${encodeURIComponent(id.slice(3))}/`));
    if (rec) { remember(rec); return rec; }
  }
  throw new Error(`Unknown music track "${id}" — search the library first`);
}

function fileFor(rec, dir) {
  return path.join(dir, safeName(rec.track.provider), `${safeName(`${rec.track.title} - ${rec.track.artist}`)}.${rec.ext}`);
}

/** Downloads a track once into dir (reused after that). Returns the file and its credit. */
export async function downloadTrack(id, { dir = MUSIC_DIR } = {}) {
  const rec = await lookup(id);
  const file = fileFor(rec, dir);
  const have = await fsp.stat(file).then((s) => s.size > 10000, () => false);
  if (!have) {
    const fail = async (msg) => { await fsp.rm(file, { force: true }); throw new Error(msg); };
    let got;
    try { got = await downloadToFile(rec.url, file, { headers: { 'User-Agent': UA }, timeoutMs: 120000 }); }
    catch (e) { throw new Error(`Couldn't download "${rec.track.title}" (${e.status || e.message}). Try another track.`); }
    if (/text\/html|json/.test(got.type)) await fail(`Couldn't download "${rec.track.title}". Try another track.`);
    if (got.size < 10000) await fail(`"${rec.track.title}" didn't download properly. Try another track.`);
  }
  const t = rec.track;
  return {
    file, track: t,
    credit: { trackId: t.id, title: t.title, artist: t.artist, provider: t.provider, license: t.license, commercial: t.commercial, attribution: t.attribution, page: t.page },
  };
}

/** The web address of a track the Music panel was shown (the iPhone/iPad app plays it directly). */
export function previewUrl(id) { return known.get(id)?.url || null; }

/** Streams a track for listening in the Music panel (only tracks it was shown). */
export async function previewResponse(id, range) {
  const rec = known.get(id);
  if (!rec) return new Response('Not found', { status: 404 });
  const r = await fetch(rec.url, { headers: { 'User-Agent': UA, ...(range ? { Range: range } : {}) }, redirect: 'follow' });
  if (!r.ok) return new Response('Unavailable', { status: 502 });
  const headers = { 'Content-Type': /audio\//.test(r.headers.get('content-type') || '') ? r.headers.get('content-type') : rec.ext === 'ogg' ? 'audio/ogg' : 'audio/mpeg' };
  for (const h of ['content-length', 'content-range', 'accept-ranges']) if (r.headers.get(h)) headers[h] = r.headers.get(h);
  return new Response(r.body, { status: r.status, headers });
}

/** The credit text (required by the licenses) for the library music a project uses, or null. */
export function musicCredits(p) {
  const used = new Map();
  for (const a of p.audio) {
    const c = !a.muted && p.media[a.mediaId]?.credit;
    if (c) used.set(c.trackId, c);
  }
  if (!used.size) return null;
  const all = [...used.values()];
  const body = ['Music credits — paste these into your video description:', '', ...all.map((c) => `${c.attribution}${c.page ? `\n${c.page}` : ''}\n`)];
  const nc = all.filter((c) => !c.commercial);
  if (nc.length) body.push('Note: these tracks are licensed for non-commercial use only (not for monetized videos):', ...nc.map((c) => `- "${c.title}" by ${c.artist}`));
  return body.join('\n');
}

export const MOOD_LIST = Object.entries(MOODS).map(([id, m]) => ({ id, label: m.label }));
