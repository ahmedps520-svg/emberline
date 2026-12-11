// Draws the Emberline app icon (assets/icon.ico + icon.png) from the flame logo.
// Run once: node_modules\electron\dist\electron.exe tools\make-icon.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#241420"/><stop offset="1" stop-color="#0b0b12"/></linearGradient>
  <radialGradient id="glow" cx="0.5" cy="0.62" r="0.5"><stop offset="0" stop-color="#ff6a2b" stop-opacity="0.45"/><stop offset="1" stop-color="#ff6a2b" stop-opacity="0"/></radialGradient>
  <linearGradient id="fl" x1="0" y1="1" x2="0.6" y2="0"><stop offset="0" stop-color="#ff3d6e"/><stop offset="0.55" stop-color="#ff6a2b"/><stop offset="1" stop-color="#ffc24b"/></linearGradient>
</defs>
<rect x="8" y="8" width="240" height="240" rx="56" fill="url(#bg)"/>
<rect x="8.5" y="8.5" width="239" height="239" rx="55.5" fill="none" stroke="#ffffff" stroke-opacity="0.09"/>
<circle cx="128" cy="150" r="110" fill="url(#glow)"/>
<g transform="translate(40 34) scale(7.4)"><path fill="url(#fl)" d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></g>
</svg>`;

function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + i * 16;
    head.writeUInt8(size >= 256 ? 0 : size, e); head.writeUInt8(size >= 256 ? 0 : size, e + 1);
    head.writeUInt8(0, e + 2); head.writeUInt8(0, e + 3);
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(data.length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...pngs.map((p) => p.data)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 256, height: 256, show: false, frame: false, transparent: true, backgroundColor: '#00000000', webPreferences: { offscreen: true } });
  win.webContents.setBackgroundThrottling(false);
  await win.loadURL(`data:text/html,${encodeURIComponent(`<html style="background:transparent"><body style="margin:0;background:transparent">${SVG}</body></html>`)}`);
  await new Promise((r) => setTimeout(r, 400));
  const img = await win.capturePage({ x: 0, y: 0, width: 256, height: 256 });
  const big = img.resize({ width: 256, height: 256, quality: 'best' });
  const dir = path.join(__dirname, '..', 'assets');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'icon.png'), big.toPNG());
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  fs.writeFileSync(path.join(dir, 'icon.ico'), ico(sizes.map((size) => ({ size, data: size === 256 ? big.toPNG() : big.resize({ width: size, height: size, quality: 'best' }).toPNG() }))));
  console.log('icon written to', dir);
  app.quit();
});
