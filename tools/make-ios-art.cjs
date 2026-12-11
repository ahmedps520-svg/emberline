// Draws the iPhone/iPad app icon (1024×1024, square — iOS rounds the corners) and the launch
// screen (dark, with the flame in the middle) into ios/App/App/Assets.xcassets.
// Run: node_modules\electron\dist\electron.exe tools\make-ios-art.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const FLAME = 'M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z';
const defs = `<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#241420"/><stop offset="1" stop-color="#0b0b12"/></linearGradient>
  <radialGradient id="glow" cx="0.5" cy="0.62" r="0.5"><stop offset="0" stop-color="#ff6a2b" stop-opacity="0.45"/><stop offset="1" stop-color="#ff6a2b" stop-opacity="0"/></radialGradient>
  <linearGradient id="fl" x1="0" y1="1" x2="0.6" y2="0"><stop offset="0" stop-color="#ff3d6e"/><stop offset="0.55" stop-color="#ff6a2b"/><stop offset="1" stop-color="#ffc24b"/></linearGradient>
</defs>`;
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 256 256">${defs}
<rect width="256" height="256" fill="url(#bg)"/>
<circle cx="128" cy="150" r="118" fill="url(#glow)"/>
<g transform="translate(36 30) scale(7.7)"><path fill="url(#fl)" d="${FLAME}"/></g></svg>`;
const SPLASH = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1366 1366">${defs}
<radialGradient id="soft" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#ff6a2b" stop-opacity="0.32"/><stop offset="1" stop-color="#ff6a2b" stop-opacity="0"/></radialGradient>
<rect width="1366" height="1366" fill="#09090d"/>
<circle cx="683" cy="690" r="260" fill="url(#soft)"/>
<g transform="translate(611 611) scale(6)"><path fill="url(#fl)" d="${FLAME}"/></g></svg>`;

let win = null;
async function render(svg, size, file) {
  win ??= new BrowserWindow({ width: size, height: size, show: false, frame: false, useContentSize: true, webPreferences: { offscreen: true, zoomFactor: 1 } });
  const page = `${file}.html`;
  fs.writeFileSync(page, `<html><body style="margin:0;background:#09090d">${svg}</body></html>`);
  await win.loadFile(page);
  fs.rmSync(page);
  await new Promise((r) => setTimeout(r, 500));
  const img = (await win.capturePage({ x: 0, y: 0, width: size, height: size })).resize({ width: size, height: size, quality: 'best' });
  const tmp = `${file}.rgba.png`;
  fs.writeFileSync(tmp, img.toPNG());
  return tmp;
}

app.whenReady().then(async () => { try {
  const xc = path.join(__dirname, '..', 'ios', 'App', 'App', 'Assets.xcassets');
  const ffmpeg = require('ffmpeg-static');
  // App Store icons must not have an alpha channel: flatten to plain RGB.
  const flat = (src, out, size) => execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', src, '-vf', `scale=${size}:${size}:flags=lanczos`, '-pix_fmt', 'rgb24', out]);
  const icon = await render(ICON, 1024, path.join(xc, 'AppIcon.appiconset', 'AppIcon-512@2x.png'));
  flat(icon, path.join(xc, 'AppIcon.appiconset', 'AppIcon-512@2x.png'), 1024);
  fs.rmSync(icon);
  const splash = await render(SPLASH, 1024, path.join(xc, 'Splash.imageset', 'splash'));
  for (const n of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) flat(splash, path.join(xc, 'Splash.imageset', n), 2732);
  fs.rmSync(splash);
  console.log('iOS icon and launch screen written to', xc);
  app.quit();
} catch (e) { console.error(e); app.exit(1); } });
