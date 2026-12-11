// Builds www/ — the editor as the iPhone/iPad app loads it:
//  • the editor UI (src/renderer) and shared code (src/shared), unchanged;
//  • host.js: the shared engine (src/main) bundled for the app, with the few PC-only files
//    (FFmpeg runner, internet access, folders, sign-in, captions) swapped for the iOS ones in src/ios.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const r = (...p) => path.join(root, ...p);

/**
 * outDir: where to build (www/ for the app). capacitorShim: for tests on the PC, a stand-in for
 * @capacitor/core that talks to a local fake of the iOS side (tests/fake-ios).
 */
export async function buildIosWeb({ outDir = r('www'), capacitorShim = null, quiet = false } = {}) {
const www = outDir;
fs.rmSync(www, { recursive: true, force: true });
fs.cpSync(r('src', 'renderer'), www, { recursive: true });
fs.cpSync(r('src', 'shared'), path.join(www, 'shared'), { recursive: true });
fs.cpSync(r('assets'), path.join(www, 'assets'), { recursive: true });

const SWAP = new Set(['ffmpeg.js', 'net.js', 'paths.js', 'oauth.js', 'captions.js']);
const iosSwap = {
  name: 'emberline-ios',
  setup(b) {
    if (capacitorShim) b.onResolve({ filter: /^@capacitor\/core$/ }, () => ({ path: capacitorShim }));
    b.onResolve({ filter: /^node:fs\/promises$|^fs\/promises$/ }, () => ({ path: r('src', 'ios', 'fs.js') }));
    b.onResolve({ filter: /^node:path$|^path$/ }, () => ({ path: r('node_modules', 'path-browserify', 'index.js') }));
    b.onResolve({ filter: /^\.\/[a-z-]+\.js$/ }, (a) => {
      const name = a.path.slice(2);
      if (path.resolve(a.resolveDir) === r('src', 'main') && SWAP.has(name)) return { path: r('src', 'ios', name) };
      return undefined;
    });
    b.onResolve({ filter: /^(electron|node:http|node:child_process|node:os|node:url|node:module|node:stream)$/ }, (a) => ({
      errors: [{ text: `${a.path} (PC-only) was pulled into the iPhone app from ${path.relative(root, a.importer)}` }],
    }));
  },
};

const result = await build({
  entryPoints: [r('src', 'ios', 'host.js')],
  outfile: path.join(www, 'host.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['safari16'],
  inject: [r('src', 'ios', 'process-shim.js')],
  plugins: [iosSwap],
  sourcemap: 'linked',
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning',
});

// The page: phone-friendly viewport, the iOS file scheme in the content policy, host.js first.
const CSP = [
  "default-src 'self' capacitor:",
  "img-src 'self' capacitor: data: blob:",
  "media-src 'self' capacitor: blob: https:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self' capacitor: https://api.anthropic.com https://api.openverse.org",
  "font-src 'self' capacitor: data:",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ');
let html = fs.readFileSync(r('src', 'renderer', 'index.html'), 'utf8');
html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, `<meta http-equiv="Content-Security-Policy" content="${CSP}">\n  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover, user-scalable=no">`);
html = html.replace('<script type="module" src="js/app.js"></script>', '<script type="module" src="host.js"></script>\n  <script type="module" src="js/app.js"></script>');
html = html.replace('<html lang="en">', '<html lang="en" class="ios">');
fs.writeFileSync(path.join(www, 'index.html'), html);

const kb = Math.round(fs.statSync(path.join(www, 'host.js')).size / 1024);
if (!quiet) console.log(`${path.relative(root, www)}/ ready — host.js ${kb} KB, ${Object.keys(result.metafile.inputs).length} source files`);
return www;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildIosWeb();
