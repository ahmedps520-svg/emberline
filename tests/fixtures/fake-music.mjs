// A local stand-in for Incompetech and Openverse, so music tests run offline and the same every time.
// Serves a 60-track catalog, Openverse-style search pages (including licenses the app must hide),
// and a real MP3 for every track.
import http from 'node:http';
import fs from 'node:fs';

const FEELS = ['Epic', 'Intense', 'Uplifting', 'Mysterious', 'Somber', 'Calming', 'Bright', 'Humorous', 'Driving', 'Dark'];
const GENRES = [{ id: 22, genre: 'Soundtrack' }, { id: 15, genre: 'Polka' }, { id: 7, genre: 'Electronica' }, { id: 11, genre: 'Jazz' }];
const LICENSES = ['by', 'by-sa', 'by-nc', 'by-nc-sa', 'cc0', 'by-nd', 'by-nc-nd']; // the last two must never be shown

export function fakeCatalog() {
  return Array.from({ length: 60 }, (_, i) => {
    const cinematic = i < 30;
    const secs = 40 + ((i * 37) % 260);
    return {
      title: `${cinematic ? 'Score' : 'Ditty'} ${i}`, filename: `track${i}.mp3`,
      length: `00:${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`,
      feel: cinematic ? `${FEELS[i % 5]}, ${FEELS[(i + 1) % 5]}` : `Humorous, ${FEELS[5 + (i % 5)]}`,
      genre: String(cinematic ? 22 : [15, 7, 11][i % 3]), instruments: cinematic ? 'Strings, Brass' : 'Accordion', bpm: '100', description: cinematic ? 'A sweeping film score.' : 'A silly little tune.',
    };
  });
}

function ovResult(q, page, i) {
  const n = (page - 1) * 20 + i;
  const license = LICENSES[n % LICENSES.length];
  return {
    id: `ov-${q.replace(/\W+/g, '_')}-${n}`, title: `${q} track ${n}`, creator: `Artist ${n % 9}`, license, license_version: '3.0',
    source: 'jamendo', duration: (45 + ((n * 23) % 240)) * 1000, filetype: 'mp3', genres: ['filmscore'], tags: [{ name: q }],
    url: `${base}/files/ov${n}.mp3`, foreign_landing_url: `https://www.jamendo.com/track/${n}`,
    attribution: `"${q} track ${n}" by Artist ${n % 9} is licensed under CC ${license.toUpperCase()} 3.0.`,
  };
}

let base = '';

/** Starts the server. mp3 = path of a real MP3 file to serve for every track. */
export function startFakeMusic(mp3) {
  const hits = [];
  const audio = fs.readFileSync(mp3);
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, base);
    hits.push(u.pathname + u.search);
    const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/inc/pieces.json') return json(fakeCatalog());
    if (u.pathname === '/inc/genre.json') return json(GENRES);
    if (u.pathname.startsWith('/inc/mp3-royaltyfree/') || u.pathname.startsWith('/files/')) {
      const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      if (range) {
        const start = Number(range[1]);
        const end = range[2] ? Number(range[2]) : audio.length - 1;
        res.writeHead(206, { 'Content-Type': 'audio/mpeg', 'Content-Range': `bytes ${start}-${end}/${audio.length}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
        return res.end(audio.subarray(start, end + 1));
      }
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': audio.length, 'Accept-Ranges': 'bytes' });
      return res.end(audio);
    }
    if (u.pathname === '/ov/') {
      const q = u.searchParams.get('q') || '';
      const page = Number(u.searchParams.get('page') || 1);
      const results = Array.from({ length: 20 }, (_, i) => ovResult(q, page, i));
      // Unlike the real API, license_type is ignored here, so the app's own license checks are tested.
      return json({ result_count: 100, page_count: 5, page, results });
    }
    const one = /^\/ov\/(ov-(.+)-(\d+))\/$/.exec(u.pathname);
    if (one) { const n = Number(one[3]); return json(ovResult(one[2], Math.floor(n / 20) + 1, n % 20)); }
    res.writeHead(404); res.end('nope');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve({ base, hits, env: { EMBERLINE_MUSIC_INCOMPETECH: `${base}/inc/`, EMBERLINE_MUSIC_OPENVERSE: `${base}/ov/` }, close: () => server.close() });
  }));
}
