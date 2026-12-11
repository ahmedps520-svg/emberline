// Thin wrapper around the preload bridge.
const clean = (m) => String(m || 'Something went wrong').replace(/^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/, '');

export async function call(channel, ...args) {
  try {
    return await window.ember.invoke(channel, ...args);
  } catch (e) {
    const err = new Error(clean(e?.message));
    if (/^Stopped$|Cancelled/.test(err.message)) err.cancelled = true;
    throw err;
  }
}

export const on = (channel, cb) => window.ember.on(channel, cb);
export const pathForFile = (file) => window.ember.pathForFile(file);
// The iPhone/iPad app serves files its own way (window.ember.mediaUrl).
export const mediaUrl = (file) => (!file ? '' : window.ember.mediaUrl ? window.ember.mediaUrl(file) : `app://emberline/media?f=${encodeURIComponent(file)}`);
export const musicPreviewUrl = (id) => (window.ember.musicPreviewUrl ? window.ember.musicPreviewUrl(id) : `app://emberline/music-preview?id=${encodeURIComponent(id)}`);
