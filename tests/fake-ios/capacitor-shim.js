// Stand-in for @capacitor/core in tests on the PC: plugin calls go to tests/fake-ios/server.mjs.
let events = null;
const handlers = new Map(); // event name -> Set of callbacks

function listen() {
  if (events) return;
  events = new EventSource('/events');
  events.addEventListener('ffmpegProgress', (e) => { for (const cb of handlers.get('ffmpegProgress') || []) cb(JSON.parse(e.data)); });
}

export function registerPlugin(name) {
  return new Proxy({}, {
    get(_, method) {
      if (method === 'then' || typeof method !== 'string') return undefined;
      if (method === 'addListener') {
        return async (event, cb) => {
          listen();
          if (!handlers.has(event)) handlers.set(event, new Set());
          handlers.get(event).add(cb);
          return { remove: async () => handlers.get(event).delete(cb) };
        };
      }
      return async (args = {}) => {
        const r = await fetch(`/native/${method}`, { method: 'POST', body: JSON.stringify(args) });
        const j = await r.json();
        if (!r.ok) throw Object.assign(new Error(j.message), { code: j.code });
        return j;
      };
    },
  });
}

export const Capacitor = {
  convertFileSrc: (p) => `/file?path=${encodeURIComponent(p)}`,
  isNativePlatform: () => true,
  getPlatform: () => 'ios',
};
