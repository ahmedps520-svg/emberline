// Cloud build check (runs on the Mac build machine): installs the built app on an iPhone and an
// iPad simulator, starts it in self-test mode, and fails the build unless every check passes.
// Usage: node scripts/ios-ci-selftest.mjs <path to App.app> <output folder>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [appPath, outDir = 'selftest-results'] = process.argv.slice(2);
const BUNDLE = JSON.parse(fs.readFileSync(new URL('../capacitor.config.json', import.meta.url), 'utf8')).appId;
const simctl = (...args) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', env: { ...process.env, SIMCTL_CHILD_EMBER_SELFTEST: 'sim' } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(outDir, { recursive: true });

const version = (k) => (/iOS-(\d+)-(\d+)/.exec(k) || [0, 0, 0]).slice(1).map(Number);
const devices = JSON.parse(simctl('list', 'devices', 'available', '-j')).devices;
const runtimes = Object.keys(devices).filter((k) => /SimRuntime\.iOS-/.test(k)).sort((a, b) => {
  const [a1, a2] = version(a), [b1, b2] = version(b);
  return b1 - a1 || b2 - a2;
});
if (!runtimes.length) throw new Error('No iOS simulators on this machine');

function pick(test, prefer) {
  for (const rt of runtimes) {
    const list = devices[rt].filter((d) => test.test(d.name));
    const best = list.find((d) => prefer.test(d.name)) || list[0];
    if (best) return { ...best, runtime: rt.split('.').pop() };
  }
  return null;
}

const targets = [
  { label: 'iPhone', dev: pick(/^iPhone/, /Pro(?! Max)/) },
  { label: 'iPad', dev: pick(/^iPad/, /iPad Pro/) },
];

let failed = false;
for (const { label, dev } of targets) {
  if (!dev) { console.log(`::error::No ${label} simulator found`); failed = true; continue; }
  console.log(`\n=== ${label}: ${dev.name} (${dev.runtime}) ===`);
  try { simctl('boot', dev.udid); } catch { /* already booted */ }
  simctl('bootstatus', dev.udid, '-b');
  simctl('install', dev.udid, appPath);
  const data = simctl('get_app_container', dev.udid, BUNDLE, 'data').trim();
  const report = path.join(data, 'Documents', 'selftest.json');
  fs.rmSync(report, { force: true });
  simctl('launch', '--terminate-running-process', dev.udid, BUNDLE);

  const t0 = Date.now();
  while (!fs.existsSync(report) && Date.now() - t0 < 8 * 60 * 1000) await wait(3000);
  await wait(1500);
  try { simctl('io', dev.udid, 'screenshot', path.join(outDir, `${label}.png`)); } catch { /* not essential */ }

  if (!fs.existsSync(report)) {
    console.log(`::error::${label}: the self-test did not finish in 8 minutes`);
    failed = true;
  } else {
    const r = JSON.parse(fs.readFileSync(report, 'utf8'));
    fs.copyFileSync(report, path.join(outDir, `${label}-selftest.json`));
    for (const x of r.results) console.log(`${x.ok ? 'PASS' : 'FAIL'}  ${x.name}  — ${x.detail} (${(x.ms / 1000).toFixed(1)} s)`);
    console.log(`${label}: ${r.passed}/${r.total} passed`);
    if (r.passed !== r.total) { console.log(`::error::${label}: ${r.total - r.passed} self-test check(s) failed`); failed = true; }
  }
  try { simctl('shutdown', dev.udid); } catch { /* fine */ }
}
process.exit(failed ? 1 : 0);
