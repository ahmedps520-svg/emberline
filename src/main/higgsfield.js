// Higgsfield AI generation. Two ways to connect, chosen in Settings:
//  • "account" (default): Higgsfield's official MCP server with your account sign-in (OAuth),
//    so generations use your plan's credits.
//  • "apikey": Higgsfield's developer API with a key ID + secret (billed in USD to an API balance).
// Every generation needs a fresh quote and an explicit confirmation from the UI — nothing
// (including the AI assistant) can start a paid generation on its own.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { getSecret, setSecret, getSettings } from './settings.js';
import { DATA_DIR, GENERATED_DIR } from './paths.js';
import { netFetch, downloadToFile, uploadFile } from './net.js';
import { REDIRECT_URL, openExternal, waitForOAuthCallback } from './oauth.js';
import { pullKeys } from './keysync.js';

const MCP_URL = 'https://mcp.higgsfield.ai/mcp';
const API_URL = 'https://api.higgsfield.ai';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.wav': 'audio/wav', '.mp3': 'audio/mpeg' };
const kindOfFile = (f) => (MIME[path.extname(f).toLowerCase()] || 'application/octet-stream').split('/')[0];

export class HiggsfieldError extends Error {}

function parseJsonish(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch {}
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(text.slice(a, b + 1)); } catch {} }
  return null;
}

/** Collects every UUID found under keys named job_id / id inside a job-ish structure. */
function findJobIds(data) {
  const ids = [];
  const walk = (o, key) => {
    if (!o) return;
    if (typeof o === 'string') { if ((key === 'job_id' || key === 'id') && UUID_RE.test(o)) ids.push(o); return; }
    if (Array.isArray(o)) return o.forEach((x) => walk(x, key === 'jobs' ? 'jobs' : key));
    if (typeof o === 'object') for (const [k, v] of Object.entries(o)) {
      if (k === 'job_id' || (k === 'id' && key === 'jobs')) walk(v, k === 'job_id' ? 'job_id' : 'id');
      else if (typeof v === 'object') walk(v, k);
    }
  };
  walk(data, '');
  return [...new Set(ids)];
}

function friendlyError(text) {
  const t = String(text || '');
  if (/out of credits|insufficient|not enough credits|show_plans_and_credits/i.test(t)) return 'Not enough Higgsfield credits for this generation. Top up or upgrade on higgsfield.ai, then try again.';
  if (/nsfw|moderation/i.test(t)) return 'Higgsfield rejected this request (content moderation). Try rewording the prompt.';
  return t.replace(/Recovery:.*$/s, '').trim().slice(0, 600) || 'Higgsfield returned an error.';
}

// ---------------------------------------------------------------- OAuth (account sign-in)

// The sign-in is shared with your other devices, but only when it succeeds (saveTokens). Everything
// else stays on this device: when a refresh fails here, another device has usually just refreshed
// the same sign-in, and wiping it everywhere would sign them all out.
class OAuthStore {
  constructor() { this.expectedState = null; this.interactive = false; }
  get data() { return getSecret('hfOAuth') || {}; }
  patch(p, { local = true } = {}) { const d = { ...this.data, ...p }; for (const k of Object.keys(d)) if (d[k] === undefined) delete d[k]; setSecret('hfOAuth', d, { local }); }
  get redirectUrl() { return REDIRECT_URL; }
  get clientMetadata() {
    return {
      client_name: 'Emberline Video Editor',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'openid email offline_access',
    };
  }
  state() {
    this.expectedState = [...globalThis.crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
    return this.expectedState;
  }
  clientInformation() { return this.data.client; }
  saveClientInformation(info) { this.patch({ client: info }); }
  tokens() { return this.data.tokens; }
  saveTokens(tokens) { this.patch({ tokens }, { local: false }); }
  // The browser opens only when you clicked Connect, never by itself in the middle of something.
  redirectToAuthorization(url) { this.authUrl = url.toString(); if (this.interactive) openExternal(this.authUrl); }
  saveCodeVerifier(v) { this.patch({ verifier: v }); }
  codeVerifier() { const v = this.data.verifier; if (!v) throw new Error('No sign-in in progress'); return v; }
  saveDiscoveryState(st) { this.patch({ discovery: st }); }
  discoveryState() { return this.data.discovery; }
  invalidateCredentials(scope) {
    if (scope === 'all') setSecret('hfOAuth', null, { local: true });
    else if (['client', 'tokens', 'verifier', 'discovery'].includes(scope)) this.patch({ [scope]: undefined });
  }
}

class AccountProvider {
  constructor() { this.oauth = new OAuthStore(); this.client = null; this.connecting = null; }
  get mode() { return 'account'; }
  hasCredentials() { return !!this.oauth.tokens(); }

  /** Brings in a sign-in your other device refreshed since. True if there is a new one to try. */
  async #pullNewerSignIn() {
    const before = this.oauth.tokens()?.access_token;
    await pullKeys().catch(() => []);
    const now = this.oauth.tokens()?.access_token;
    return !!now && now !== before;
  }

  async #open() {
    const client = new Client({ name: 'emberline', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: this.oauth, fetch: netFetch });
    this.transport = transport;
    await client.connect(transport);
    this.client = client;
  }

  /** interactive=true opens the browser for sign-in when needed. */
  async connect(interactive = false) {
    if (this.client) return;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const callback = interactive ? waitForOAuthCallback(() => this.oauth.expectedState) : null;
      this.oauth.interactive = interactive;
      try {
        await this.#open();
        callback?.cancel(); // already signed in
      } catch (e) {
        if (!(e instanceof UnauthorizedError)) { callback?.cancel(); throw e; }
        if (!interactive && (await this.#pullNewerSignIn())) return this.#open();
        if (!interactive) throw new HiggsfieldError('Higgsfield sign-in expired. Open Settings → Higgsfield and click Connect.');
        // The browser was opened by redirectToAuthorization; wait for the user to sign in.
        const code = await callback.promise;
        await this.transport.finishAuth(code); // exchanges the one-time code for tokens
        await this.#open();
      }
    })().finally(() => { this.connecting = null; this.oauth.interactive = false; });
    return this.connecting;
  }

  /** Signs out on every device (the sign-in is shared). */
  async disconnect() {
    try { await this.client?.close(); } catch {}
    this.client = null;
    setSecret('hfOAuth', null);
  }

  async call(name, args, timeout = 120000) {
    if (!this.client) await this.connect(false);
    let res;
    try {
      res = await this.client.callTool({ name, arguments: args }, undefined, { timeout });
    } catch (e) {
      if (!(e instanceof UnauthorizedError)) throw e;
      this.client = null;
      if (!(await this.#pullNewerSignIn())) throw new HiggsfieldError('Higgsfield sign-in expired. Open Settings and click Connect.');
      await this.connect(false);
      res = await this.client.callTool({ name, arguments: args }, undefined, { timeout });
    }
    const text = (res.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    const data = res.structuredContent ?? parseJsonish(text);
    if (res.isError) throw new HiggsfieldError(friendlyError(text));
    return { data, text };
  }

  async status() {
    const { data } = await this.call('balance', {});
    return { connected: true, credits: data?.credits ?? null, plan: data?.subscription_plan_type ?? null };
  }

  async listModels(type) {
    const items = [];
    let after;
    for (let page = 0; page < 4; page++) {
      const { data } = await this.call('models_explore', { action: 'list', type, limit: 50, ...(after ? { after } : {}), context: 'Model picker in a local video editor' });
      items.push(...(data?.items || []));
      if (!data?.has_more || !data.next_page_token) break;
      after = data.next_page_token;
    }
    return items;
  }

  async upload(file) {
    const cacheFile = path.join(DATA_DIR, 'hf-uploads.json');
    let cache = {};
    try { cache = JSON.parse(await fsp.readFile(cacheFile, 'utf8')); } catch {}
    const st = await fsp.stat(file);
    const key = `${path.basename(file)}|${st.size}|${Math.round(st.mtimeMs)}`;
    if (cache[key]) return cache[key];
    const ext = path.extname(file).toLowerCase();
    const contentType = MIME[ext];
    if (!contentType) throw new HiggsfieldError(`Higgsfield can't take ${ext} files`);
    const { data } = await this.call('media_upload', { filename: `emberline${ext}`, content_type: contentType });
    const up = data?.uploads?.[0] || data;
    if (!up?.upload_url || !up?.media_id) throw new HiggsfieldError('Unexpected upload response from Higgsfield');
    const put = await uploadFile(up.upload_url, file, { headers: { 'Content-Type': contentType } });
    if (!put.ok) throw new HiggsfieldError(`Upload failed (HTTP ${put.status})`);
    await this.call('media_confirm', { media_id: up.media_id, type: kindOfFile(file) });
    cache[key] = up.media_id;
    await fsp.writeFile(cacheFile, JSON.stringify(cache));
    return up.media_id;
  }

  /** Builds generation params, uploading local inputs first (uploads are free). */
  async prepare(req) {
    const medias = [];
    for (const inp of req.inputs || []) medias.push({ role: inp.role, value: await this.upload(inp.file) });
    const base = { model: req.model || 'auto', ...(req.prompt ? { prompt: req.prompt } : {}), ...(req.params || {}) };
    if (medias.length) base.medias = medias;
    return base;
  }

  /**
   * Every tool (text→video, image→video, restyle, upscale, background removal, images) is a
   * Higgsfield model run, so every one gets a real price from the estimate tools first.
   * The returned quote_ref pins the generation to exactly the price the user confirmed.
   */
  async quote(req) {
    const base = await this.prepare(req);
    const { data } = await this.call(req.type === 'video' ? 'estimate_video_cost' : 'estimate_image_cost', {
      params: base, context: 'Price check before the user confirms a generation in a local video editor',
    });
    const credits = data?.cost?.credits;
    if (!Number.isFinite(credits)) throw new HiggsfieldError('Higgsfield did not return a price for this, so it was not started. Try another model.');
    return { credits, quoteRef: data?.quote_ref, base, modelUsed: data?.adjustments?.['params.model']?.used || base.model };
  }

  async submit(req, q) {
    const params = q.quoteRef ? { ref: q.quoteRef, use_unlim: false } : { ...q.base, use_unlim: false };
    const res = await this.call(req.type === 'video' ? 'generate_video_batch' : 'generate_image_batch', {
      requests: [{ index: 0, params }], context: 'User-confirmed generation from a local video editor',
    }, 180000);
    if (/unlim_choice/.test(res.text)) throw new HiggsfieldError('Higgsfield asked which balance to use; nothing was charged. Please try again.');
    const ids = findJobIds(res.data);
    if (!ids.length) throw new HiggsfieldError(friendlyError(res.text) || 'Higgsfield did not return a job id');
    return ids;
  }

  async wait(jobIds, onTick) {
    const jobs = jobIds.map((job_id, index) => ({ index, job_id }));
    for (;;) {
      const { data } = await this.call('jobs_wait', { jobs, timeout_seconds: 15 }, 60000);
      const list = data?.jobs || [];
      onTick?.(list);
      if (data?.all_terminal) {
        return list.map((j) => ({ status: j.status, url: j.result_url || j.url, error: j.error, type: j.type }));
      }
      await new Promise((r) => setTimeout(r, Math.max(1000, (data?.poll_after_seconds || 2) * 1000)));
    }
  }
}

// ---------------------------------------------------------------- Developer API key (optional)

const API_MODELS = {
  video: [
    { id: 'kling-video/v2.5-turbo/pro', name: 'Kling 2.5 Turbo Pro', description: 'Cinematic text-to-video and image-to-video', durations: [5, 10], aspect_ratios: [], medias: [{ roles: ['start_image'] }], parameters: [] },
    { id: 'minimax/hailuo-2.3/standard', name: 'Hailuo 2.3', description: 'Natural motion and physics', durations: [6, 10], aspect_ratios: [], medias: [{ roles: ['start_image'] }], parameters: [] },
  ],
  image: [
    { id: 'higgsfield-ai/soul/standard', name: 'Higgsfield Soul', description: 'Photoreal images', aspect_ratios: ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '21:9'], medias: [], parameters: [{ name: 'resolution', type: 'string', options: ['2K', '4K'], default: '2K' }] },
  ],
};

class ApiKeyProvider {
  get mode() { return 'apikey'; }
  hasCredentials() { return !!(getSecret('hfApiKeyId') && getSecret('hfApiKeySecret')); }
  headers() {
    const id = getSecret('hfApiKeyId'), secret = getSecret('hfApiKeySecret');
    if (!id || !secret) throw new HiggsfieldError('Add your Higgsfield API key ID and secret in Settings first.');
    return { Authorization: `Key ${id}:${secret}`, 'Content-Type': 'application/json', Accept: 'application/json' };
  }
  async api(method, url, body) {
    const r = await netFetch(url.startsWith('http') ? url : API_URL + url, { method, headers: this.headers(), body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    if (!r.ok) throw new HiggsfieldError(`Higgsfield API error ${r.status}: ${text.slice(0, 300)}`);
    return parseJsonish(text) || {};
  }
  async connect() { this.headers(); }
  async disconnect() {}
  async status() { this.headers(); return { connected: true, credits: null, plan: 'API key', note: 'Billed in US dollars to your Higgsfield API balance (console.higgsfield.ai).' }; }
  async listModels(type) { return API_MODELS[type] || []; }
  async upload(file) {
    const contentType = MIME[path.extname(file).toLowerCase()];
    const up = await this.api('POST', '/files/generate-upload-url', { content_type: contentType });
    const put = await uploadFile(up.upload_url, file, { headers: { ...(up.upload_headers || { 'Content-Type': contentType }) } });
    if (!put.ok) throw new HiggsfieldError(`Upload failed (HTTP ${put.status})`);
    return up.public_url;
  }
  async quote(req) {
    if (!['generate', 'animate', 'image'].includes(req.tool)) throw new HiggsfieldError('This tool needs the account connection (Settings → Higgsfield → Account sign-in).');
    const model = req.model && req.model !== 'auto' ? req.model : API_MODELS[req.type][0].id;
    const body = { prompt: req.prompt };
    if (req.type === 'video') {
      const start = (req.inputs || []).find((i) => i.role === 'start_image');
      if (start) body.image_url = await this.upload(start.file);
      if (req.params?.duration) body.duration = Number(req.params.duration);
      return { credits: null, note: 'Higgsfield API keys are billed in US dollars per second of video; the API gives no quote in advance. Check prices at console.higgsfield.ai.', endpoint: `/${model}/${body.image_url ? 'image-to-video' : 'text-to-video'}`, body, modelUsed: model };
    }
    if (req.params?.aspect_ratio) body.aspect_ratio = req.params.aspect_ratio;
    if (req.params?.resolution) body.resolution = req.params.resolution;
    return { credits: null, note: 'Higgsfield API keys are billed in US dollars per image; the API gives no quote in advance.', endpoint: `/${model}`, body, modelUsed: model };
  }
  async submit(req, q) {
    const r = await this.api('POST', q.endpoint, q.body);
    if (!r.request_id) throw new HiggsfieldError('Higgsfield API did not return a request id');
    return [r.request_id];
  }
  async wait(ids, onTick) {
    const out = [];
    for (const id of ids) {
      for (;;) {
        const s = await this.api('GET', `/requests/${id}/status`);
        onTick?.([{ status: s.status }]);
        if (['completed', 'failed', 'nsfw', 'canceled'].includes(s.status)) {
          out.push({ status: s.status, url: s.video?.url || s.images?.[0]?.url || s.audio?.url, error: s.error });
          break;
        }
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------- Service + job tracking

export class HiggsfieldService {
  constructor({ onResultFile, onJob }) {
    this.onJob = onJob;
    this.account = new AccountProvider();
    this.apikey = new ApiKeyProvider();
    this.quotes = new Map();
    this.jobs = new Map();
    this.onResultFile = onResultFile;
    this.models = new Map();
  }
  get provider() { return getSettings().higgsfieldMode === 'apikey' ? this.apikey : this.account; }

  async status() {
    const p = this.provider;
    if (!p.hasCredentials()) return { mode: p.mode, connected: false };
    try { return { mode: p.mode, ...(await p.status()) }; }
    catch (e) { return { mode: p.mode, connected: false, error: e.message }; }
  }

  async connect() {
    const p = this.provider;
    await p.connect(true);
    this.models.clear();
    return this.status();
  }

  async disconnect() { await this.provider.disconnect(); this.models.clear(); return { connected: false, mode: this.provider.mode }; }

  async listModels(type) {
    const key = `${this.provider.mode}:${type}`;
    if (!this.models.has(key)) this.models.set(key, await this.provider.listModels(type));
    return this.models.get(key);
  }

  /** Free price check. Returns a quoteId the UI must send back (with confirmation) to generate. */
  async quote(req) {
    const p = this.provider;
    const q = await p.quote(req);
    let balance = null;
    if (p.mode === 'account') { try { balance = (await p.status()).credits; } catch {} }
    const quoteId = globalThis.crypto.randomUUID();
    this.quotes.set(quoteId, { req, q, mode: p.mode, at: Date.now() });
    return { quoteId, credits: q.credits, balance, note: q.note || null, mode: p.mode, model: q.modelUsed || req.model || null };
  }

  /** Starts a generation. Only valid for a quote the user just confirmed in the UI. */
  async generate(quoteId, confirmed) {
    if (confirmed !== true) throw new HiggsfieldError('Generation needs your confirmation.');
    const entry = this.quotes.get(quoteId);
    if (!entry) throw new HiggsfieldError('That price quote expired. Please check the price again.');
    if (Date.now() - entry.at > 15 * 60 * 1000) { this.quotes.delete(quoteId); throw new HiggsfieldError('That price quote expired (15 min). Please check the price again.'); }
    if (entry.mode !== this.provider.mode) throw new HiggsfieldError('The Higgsfield connection mode changed. Please check the price again.');
    this.quotes.delete(quoteId);
    const job = { id: globalThis.crypto.randomUUID(), label: entry.req.label || entry.req.tool, tool: entry.req.tool, prompt: entry.req.prompt || '', status: 'submitting', credits: entry.q.credits, createdAt: Date.now(), insert: entry.req.insert || null };
    this.jobs.set(job.id, job);
    this.#update(job);
    this.#run(job, entry).catch(() => {});
    return job;
  }

  listJobs() { return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt); }

  #update(job, patch = {}) { Object.assign(job, patch); this.onJob?.({ ...job }); }

  async #run(job, entry) {
    const p = entry.mode === 'apikey' ? this.apikey : this.account;
    try {
      const ids = await p.submit(entry.req, entry.q);
      this.#update(job, { status: 'generating', remoteIds: ids });
      const results = await p.wait(ids, (list) => {
        const st = list?.[0]?.status;
        if (st && st !== job.remoteStatus) this.#update(job, { remoteStatus: st });
      });
      const ok = results.filter((r) => r.status === 'completed' && r.url);
      if (!ok.length) {
        const r = results[0] || {};
        throw new HiggsfieldError(r.status === 'nsfw' ? 'Higgsfield blocked the result (content moderation). No result was produced.' : `Generation ${r.status || 'failed'}${r.error ? `: ${r.error}` : ''}`);
      }
      this.#update(job, { status: 'downloading' });
      const files = [];
      for (const [i, r] of ok.entries()) {
        const urlExt = path.extname(new URL(r.url).pathname).toLowerCase();
        const ext = ['.mp4', '.mov', '.webm', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp3', '.wav'].includes(urlExt) ? urlExt : (entry.req.type === 'video' ? '.mp4' : '.png');
        const safe = (job.prompt || job.label).replace(/[^\w\- ]+/g, '').trim().slice(0, 40).replace(/\s+/g, '_') || 'generation';
        const file = path.join(GENERATED_DIR, `${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}_${safe}${ok.length > 1 ? `_${i + 1}` : ''}${ext}`);
        try { await downloadToFile(r.url, file, { timeoutMs: 10 * 60 * 1000 }); }
        catch (e) { throw new HiggsfieldError(`Download failed (${e.status ? `HTTP ${e.status}` : e.message})`); }
        files.push(file);
      }
      this.#update(job, { status: 'done', files });
      for (const f of files) await this.onResultFile?.(job, f);
    } catch (e) {
      this.#update(job, { status: 'failed', error: e instanceof HiggsfieldError ? e.message : friendlyError(e.message) });
    }
  }
}
