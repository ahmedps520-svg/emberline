// Settings window: Claude key, Higgsfield connection, export defaults, captions, devices & folders.
import { h, icon, modal, toast, segmented, toggle, esc, fmtCredits } from './ui.js';
import { call } from './api.js';
import { ctx } from './ctx.js';

function keyField(placeholder) {
  return h('input.text-input.mono', { type: 'password', placeholder, autocomplete: 'off', spellcheck: false });
}

export async function openSettings(focus) {
  const st = await call('settings:get');
  const body = h('div.settings');
  const m = modal({ title: 'Settings', body, wide: true, buttons: [{ label: 'Done', primary: true }] });

  async function refresh() {
    const s = await call('settings:get');
    Object.assign(st, s);
    ctx.secrets = s.secrets;
    ctx.settings = s.settings;
    render();
  }

  function render() {
    const { settings, secrets, whisper, nvenc, sync } = st;
    const device = ctx.appInfo.device || 'PC';
    const onPC = device === 'PC';
    body.replaceChildren();

    // ---------------------------------------------------- Claude
    const key = keyField(secrets.claudeKey ? `Saved: ${secrets.claudeKey}` : 'Paste your key (starts with sk-ant-)');
    const claudeMsg = h('div.status-line');
    if (secrets.claudeKey) claudeMsg.innerHTML = `${icon('check', 14)}<span>Key saved (${esc(secrets.claudeKey)})</span>`;
    const claude = h('section.set-card#set-claude',
      h('div.set-head', h('div.set-icon.claude', { html: icon('sparkles', 18) }), h('div', h('h3', 'AI assistant — Claude'), h('p', 'Powers the assistant that edits your video from plain-English requests. Uses Claude Opus 5.5.'))),
      h('div.key-row', key,
        h('button.btn.primary', { on: { click: async () => {
          const v = key.value.trim();
          if (!v) { toast('Paste your key first'); return; }
          try { await call('secrets:set', { name: 'anthropicApiKey', value: v }); }
          catch (e) { claudeMsg.innerHTML = `${icon('alert', 14)}<span>${esc(e.message)}</span>`; claudeMsg.classList.add('bad'); return; }
          key.value = '';
          claudeMsg.classList.remove('bad');
          claudeMsg.innerHTML = '<span class="spinner"></span><span>Checking the key…</span>';
          const r = await call('secrets:testClaude');
          await refresh();
          toast(r.message, r.ok ? 'success' : 'error', 6000);
        } } }, 'Save'),
        secrets.claudeKey ? h('button.btn', { on: { click: async () => {
          claudeMsg.innerHTML = '<span class="spinner"></span><span>Checking…</span>';
          const r = await call('secrets:testClaude');
          claudeMsg.innerHTML = `${icon(r.ok ? 'check' : 'alert', 14)}<span>${esc(r.message)}</span>`;
          claudeMsg.classList.toggle('bad', !r.ok);
        } } }, 'Test') : null,
        secrets.claudeKey ? h('button.btn.ghost', { title: 'Remove the saved key from this PC', on: { click: async () => { await call('secrets:set', { name: 'anthropicApiKey', value: null }); await refresh(); } } }, 'Remove') : null),
      claudeMsg,
      h('ol.steps',
        h('li', { html: 'Open <a href="#" data-url="https://console.anthropic.com/settings/keys">console.anthropic.com → API keys</a> and sign in.' }),
        h('li', 'Click “Create Key”, name it “Emberline”, and copy it.'),
        h('li', 'Paste it above and click Save.')),
      h('div.field', h('div.field-top', h('span', 'How hard should Claude think?')), segmented([
        { label: 'Quick', value: 'low', title: 'Fastest and cheapest' },
        { label: 'Balanced', value: 'medium', title: 'Recommended' },
        { label: 'Thorough', value: 'high', title: 'Best for long, complex edits' },
      ], settings.claudeEffort || 'medium', async (v) => { await call('settings:update', { claudeEffort: v }); }, 'small')),
      h('small.hint', 'Billed by Anthropic to your API account — a typical edit request costs a few cents. If Opus ever declines a request for safety reasons, Anthropic automatically retries it on a backup model (server-side fallbacks are on).'),
    );

    // ---------------------------------------------------- Higgsfield
    const mode = settings.higgsfieldMode || 'account';
    const hfStatus = h('div.status-line', h('span.spinner'), h('span', 'Checking…'));
    call('hf:status').then((s) => {
      ctx.setCredits?.(s);
      if (s.connected) hfStatus.innerHTML = `${icon('check', 14)}<span>Connected${s.plan ? ` · ${esc(String(s.plan).toUpperCase())} plan` : ''}${s.credits != null ? ` · ${fmtCredits(s.credits)} credits` : ''}</span>`;
      else hfStatus.innerHTML = `${icon('alert', 14)}<span>${esc(s.error || 'Not connected')}</span>`;
      hfStatus.classList.toggle('bad', !s.connected);
    }).catch((e) => { hfStatus.textContent = e.message; });
    const hf = h('section.set-card#set-higgsfield',
      h('div.set-head', h('div.set-icon.hf', { html: icon('wand', 18) }), h('div', h('h3', 'AI video & VFX — Higgsfield'), h('p', 'Generate shots, animate photos, restyle clips, upscale and remove backgrounds.'))),
      h('div.field', h('div.field-top', h('span', 'Connect with')), segmented([
        { label: 'My Higgsfield account (plan credits)', value: 'account' },
        { label: 'Developer API key (billed in USD)', value: 'apikey' },
      ], mode, async (v) => { await call('settings:update', { higgsfieldMode: v }); await refresh(); ctx.refreshHiggsfield?.(); })),
    );
    if (mode === 'account' && !onPC) {
      // iPhone/iPad: the sign-in is done once on the PC and comes over with your keys.
      hf.append(hfStatus, h('small.hint', secrets.hfSignedIn
        ? `Signed in through your PC. Uses your plan's credits, and you confirm every price first.`
        : `Connect Higgsfield in Emberline on your PC (Settings → Higgsfield). Once this ${device} is linked to your PC, the sign-in comes over by itself.`));
    } else if (mode === 'account') {
      hf.append(hfStatus, h('div.row',
        h('button.btn.primary', { html: `${icon('link', 15)}${secrets.hfSignedIn ? 'Reconnect' : 'Connect Higgsfield'}`, on: { click: async (e) => {
          e.target.closest('button').disabled = true;
          hfStatus.innerHTML = '<span class="spinner"></span><span>Finish signing in in your browser…</span>';
          try { await call('hf:connect'); toast('Higgsfield connected', 'success'); } catch (err) { toast(err.message, 'error', 7000); }
          await refresh();
          ctx.refreshHiggsfield?.();
        } } }),
        secrets.hfSignedIn ? h('button.btn.ghost', { on: { click: async () => { await call('hf:disconnect'); await refresh(); ctx.refreshHiggsfield?.(); } } }, 'Sign out') : null),
      h('small.hint', 'Opens Higgsfield\'s sign-in page in your browser. Uses your plan\'s credits (the same balance you see on higgsfield.ai). Generations made here are charged at the normal credit price, and you confirm every price first.'));
    } else {
      const id = keyField(secrets.hfApiKey ? `Saved: ${secrets.hfApiKey}` : 'API key ID');
      const secret = keyField('API key secret');
      hf.append(h('div.key-row', id), h('div.key-row', secret,
        h('button.btn.primary', { on: { click: async () => {
          if (!id.value.trim() || !secret.value.trim()) { toast('Paste both the key ID and the secret'); return; }
          await call('secrets:set', { name: 'hfApiKeyId', value: id.value });
          await call('secrets:set', { name: 'hfApiKeySecret', value: secret.value });
          await refresh();
          ctx.refreshHiggsfield?.();
          toast('Higgsfield API key saved', 'success');
        } } }, 'Save')),
      hfStatus,
      h('small.hint', { html: 'Create keys at <a href="#" data-url="https://console.higgsfield.ai">console.higgsfield.ai</a>. API usage is billed in US dollars to a separate API balance — not your plan credits.' }));
    }

    // ---------------------------------------------------- Export
    const exp = h('section.set-card',
      h('div.set-head', h('div.set-icon', { html: icon('download', 18) }), h('div', h('h3', 'Export'), h('p', `Exports are made on this ${device} with FFmpeg — free and unlimited.`))),
      h('div.field', h('div.field-top', h('span', 'Default quality')), segmented([{ label: 'High', value: 'high' }, { label: 'Standard', value: 'standard' }, { label: 'Fast draft', value: 'draft' }], settings.exportQuality, (v) => call('settings:update', { exportQuality: v }), 'small')),
      nvenc ? toggle('Use the NVIDIA graphics card for exports', settings.exportGpu !== false, (v) => call('settings:update', { exportGpu: v }), 'Several times faster') : h('small.hint', 'No supported NVIDIA encoder found — exports use the CPU.'),
    );

    // ---------------------------------------------------- Captions + folders
    const caps = h('section.set-card',
      h('div.set-head', h('div.set-icon', { html: icon('cc', 18) }), h('div', h('h3', 'Auto-captions'), h('p', whisper.installed ? 'Installed — runs privately on this PC.' : 'Not set up yet. Set it up from the Text panel (free, ~160 MB download).'))),
    );
    const folderBtn = (which, label) => h('button.btn.small', { html: `${icon('folder', 14)}${label}`, on: { click: () => call('shell:openFolder', which) } });
    const folderRow = onPC ? h('div.row.wrap', folderBtn('library', 'Emberline folder'), folderBtn('projects', 'Projects'), folderBtn('exports', 'Exports'), folderBtn('generated', 'AI Generations')) : null;
    let devices;
    if (onPC && sync?.synced) {
      const qrBox = h('div.pair-box');
      const showCode = async () => {
        try {
          const r = await call('sync:pairing');
          qrBox.replaceChildren(
            h('div.qr', { html: r.svg }),
            h('div', h('b', 'Scan this with your iPhone or iPad'), h('p.muted-text', 'In Emberline on your iPhone/iPad: Settings → Link to your PC → Scan code.'), h('p.muted-text', 'Keep this code private — it unlocks your keys.'),
              h('button.btn.small.ghost', { on: { click: () => qrBox.replaceChildren(showBtn) } }, 'Hide code')));
        } catch (err) { toast(err.message, 'error', 6000); }
      };
      const showBtn = h('button.btn.small#show-pair', { html: `${icon('key', 14)}Show pairing code`, on: { click: showCode } });
      qrBox.append(showBtn);
      devices = h('section.set-card#set-devices',
        h('div.set-head', h('div.set-icon', { html: icon('phone', 18) }), h('div', h('h3', 'iPhone & iPad'), h('p', 'Your projects, clips, music, AI generations and exports are kept in iCloud Drive › Emberline, so they appear on your iPhone and iPad.'))),
        h('div.field', h('div.field-top', h('span', 'Your keys and sign-ins')), h('small.hint', 'Show the code once and scan it with each iPhone or iPad. After that your Claude key and Higgsfield sign-in stay in step on their own.')),
        qrBox, folderRow,
        h('small.hint', 'Keys are encrypted with Windows\' protection on this PC. In iCloud they are locked with your pairing code, so nobody can read them there.'));
    } else if (onPC) {
      devices = h('section.set-card#set-devices',
        h('div.set-head', h('div.set-icon', { html: icon('phone', 18) }), h('div', h('h3', 'iPhone & iPad'), h('p', 'To use your projects on your iPhone and iPad, install iCloud for Windows (free, from the Microsoft Store), turn on iCloud Drive, then restart Emberline.'))),
        h('p.muted-text', `Right now everything is kept in ${sync?.folder || 'Documents\\Emberline'}.`), folderRow,
        h('small.hint', 'Keys and sign-ins are encrypted with Windows\' built-in protection and stored only on this PC. They are never put in the app\'s code.'));
    } else {
      devices = h('section.set-card#set-devices',
        h('div.set-head', h('div.set-icon', { html: icon('phone', 18) }), h('div', h('h3', 'Link to your PC'), h('p', sync?.paired ? 'Linked — your Claude key and Higgsfield sign-in come from your PC and stay in step.' : 'Scan the code from Emberline on your PC (Settings → iPhone & iPad → Show pairing code) to bring over your keys.'))),
        h('div.row.wrap',
          h('button.btn.small#scan-pair', { html: `${icon('key', 14)}${sync?.paired ? 'Scan again' : 'Scan code'}`, on: { click: async () => {
            try { const r = await call('sync:scanAndPair'); if (!r) return; toast(r.changed.length ? 'Linked — your keys are here' : 'Linked. Your keys will arrive once your PC has synced.', 'success', 5000); await refresh(); } catch (err) { toast(err.message, 'error', 7000); }
          } } }),
          h('button.btn.small', { html: `${icon('folder', 14)}Choose Emberline folder`, on: { click: async () => { if (await call('sync:chooseFolder')) location.reload(); } } })),
        h('p.muted-text', sync?.synced ? `Your projects and clips: ${sync.folder}` : 'Choose iCloud Drive › Emberline (the folder your PC made) so your projects and clips are shared.'),
        h('small.hint', 'Keys are kept in this device\'s Keychain.'));
    }
    body.append(claude, hf, exp, caps, devices);
    body.querySelectorAll('a[data-url]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); call('shell:external', a.dataset.url); }));
  }

  render();
  if (focus) setTimeout(() => m.body.querySelector(`#set-${focus}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 50);
}

ctx.openSettings = openSettings;
