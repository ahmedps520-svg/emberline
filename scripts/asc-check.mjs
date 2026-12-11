// Cloud build, before uploading to TestFlight: makes sure Apple knows this app.
//  • registers the app's ID (bundle ID) with your Apple Developer account if it isn't yet;
//  • checks the app exists in App Store Connect (only you can create it there — the build
//    stops with simple instructions if it doesn't).
// Uses your App Store Connect API key (ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH). Never prints it.
import crypto from 'node:crypto';
import fs from 'node:fs';

const { ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH } = process.env;
const BUNDLE = JSON.parse(fs.readFileSync(new URL('../capacitor.config.json', import.meta.url), 'utf8')).appId;
const key = fs.readFileSync(ASC_KEY_PATH);

function token() {
  const now = Math.floor(Date.now() / 1000);
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const data = `${part({ alg: 'ES256', kid: ASC_KEY_ID, typ: 'JWT' })}.${part({ iss: ASC_ISSUER_ID, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' })}`;
  return `${data}.${crypto.sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

async function api(method, p, body) {
  const r = await fetch(`https://api.appstoreconnect.apple.com${p}`, {
    method, headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`App Store Connect said ${r.status}: ${(j.errors || []).map((e) => e.detail || e.title).join('; ')}`);
  return j;
}

const ids = await api('GET', `/v1/bundleIds?filter[identifier]=${encodeURIComponent(BUNDLE)}&limit=200`);
if (!ids.data.some((d) => d.attributes.identifier === BUNDLE)) {
  await api('POST', '/v1/bundleIds', { data: { type: 'bundleIds', attributes: { identifier: BUNDLE, name: 'Emberline', platform: 'IOS' } } });
  console.log(`Registered the app ID ${BUNDLE} with your Apple Developer account.`);
} else {
  console.log(`App ID ${BUNDLE} is registered.`);
}

const apps = await api('GET', `/v1/apps?filter[bundleId]=${encodeURIComponent(BUNDLE)}`);
const app = apps.data.find((a) => a.attributes.bundleId === BUNDLE);
if (!app) {
  console.log(`::error::One step left for you: create the app in App Store Connect. Go to appstoreconnect.apple.com → Apps → + → New App. Platform: iOS. Name: Emberline (if that's taken, try "Emberline Editor"). Bundle ID: pick ${BUNDLE}. SKU: emberline. Then run this build again.`);
  process.exit(2);
}
console.log(`App Store Connect: "${app.attributes.name}" is ready for TestFlight builds.`);
