// The few bits of Node's `process` that bundled libraries look for (path's cwd, env reads).
export const process = { env: {}, cwd: () => '/', platform: 'ios', versions: {}, nextTick: (fn, ...a) => queueMicrotask(() => fn(...a)) };
