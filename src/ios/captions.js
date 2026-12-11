// Auto-captions run on the PC for now (Whisper). Projects sync, so captions made there show up here.
const MSG = 'Auto-captions are made on your PC for now — open this project in Emberline on your PC and add them there. They\'ll appear here automatically.';
export function whisperStatus() { return { installed: false, unavailable: MSG, downloadMB: 0 }; }
export async function ensureWhisper() { throw new Error(MSG); }
export async function transcribe() { throw new Error(MSG); }
