// Higgsfield sign-in on iPhone/iPad: you connect once on your PC and the sign-in comes over
// with your keys (Settings → Link to your PC), so there's no browser step here.
export const REDIRECT_URL = 'http://127.0.0.1:47823/callback';
export function openExternal() { /* no browser sign-in on this device */ }
export function waitForOAuthCallback() {
  const promise = Promise.reject(new Error('Connect Higgsfield in Emberline on your PC — the sign-in comes over to this device by itself once it\'s linked (Settings → Link to your PC).'));
  promise.catch(() => {});
  return { promise, cancel() {} };
}
