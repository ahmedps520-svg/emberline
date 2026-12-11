// PC side of signing in to Higgsfield: opens your browser and catches the reply on
// http://127.0.0.1:47823/callback. (The iPhone/iPad app uses Apple's sign-in sheet instead.)
import http from 'node:http';
import { shell } from 'electron';

export const REDIRECT_URL = 'http://127.0.0.1:47823/callback';
const PORT = 47823;

export function openExternal(url) { return shell.openExternal(url); }

/** Waits for the browser to come back with ?code=…  Returns { promise, cancel }. */
export function waitForOAuthCallback(expectedState, timeoutMs = 5 * 60 * 1000) {
  let cancel = () => {};
  const promise = new Promise((resolve, reject) => {
    const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>Emberline</title><body style="font-family:Segoe UI,sans-serif;background:#0b0b10;color:#eee;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><div style="font-size:48px">🔥</div><h2 style="margin:8px 0">${title}</h2><p style="color:#aaa">${body}</p></div></body>`;
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
      if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
      const code = u.searchParams.get('code');
      const state = u.searchParams.get('state');
      const err = u.searchParams.get('error_description') || u.searchParams.get('error');
      if (err || !code || (expectedState() && state !== expectedState())) {
        res.writeHead(400, { 'Content-Type': 'text/html' }).end(page('Sign-in failed', err || 'Please go back to Emberline and try again.'));
        finish(new Error(`Higgsfield sign-in failed: ${err || 'invalid response'}`));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(page('Higgsfield is connected', 'You can close this tab and go back to Emberline.'));
      finish(null, code);
    });
    const timer = setTimeout(() => finish(new Error('Sign-in timed out. Click Connect again when you are ready.')), timeoutMs);
    let done = false;
    function finish(e, code) { if (done) return; done = true; clearTimeout(timer); server.close(); e ? reject(e) : resolve(code); }
    cancel = () => finish(new Error('cancelled'));
    server.on('error', (e) => finish(new Error(`Could not open the sign-in listener on port ${PORT}: ${e.message}`)));
    server.listen(PORT, '127.0.0.1');
  });
  promise.catch(() => {});
  return { promise, cancel: () => cancel() };
}
