// The AI assistant panel: describe an edit in plain English, Claude does it.
import { store } from './store.js';
import { r3 } from '/shared/model.js';
import { h, icon, iconBtn, esc, toast } from './ui.js';
import { call, on } from './api.js';
import { ctx } from './ctx.js';

const SUGGESTIONS = [
  'Cut out the silences',
  'Give it a cinematic look',
  'Make the middle part slow-motion',
  'Add a title at the start',
  'Add captions',
  'Make it vertical for TikTok',
  'Add a fade in and fade out',
  'Add smooth transitions between clips',
];

function md(text) {
  let s = esc(text.trim());
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  const lines = s.split('\n');
  let out = '', inList = false;
  for (const l of lines) {
    const m = /^\s*[-*•]\s+(.*)/.exec(l);
    if (m) { if (!inList) { out += '<ul>'; inList = true; } out += `<li>${m[1]}</li>`; continue; }
    if (inList) { out += '</ul>'; inList = false; }
    out += l.trim() ? `<p>${l}</p>` : '';
  }
  if (inList) out += '</ul>';
  return out;
}

function describeSelection() {
  const s = store.selection;
  if (!s) return null;
  const p = store.project;
  if (s.type === 'clip') {
    const e = store.layout.entries.find((x) => x.clip.id === s.id);
    return e ? `clip id=${s.id} (#${e.index + 1}, timeline ${r3(e.start)}–${r3(e.end)}s)` : null;
  }
  if (s.type === 'text') { const t = p.texts.find((x) => x.id === s.id); return t ? `text id=${s.id} "${t.text}"` : null; }
  if (s.type === 'audio') return `audio clip id=${s.id}`;
  return null;
}

export function initAssistant(root) {
  let running = false;
  let current = null; // the assistant message being streamed
  const list = h('div.chat-list');
  const input = h('textarea.chat-input', { rows: 1, placeholder: 'Describe an edit… e.g. “cut the silences”', spellcheck: true });
  const sendBtn = h('button.send-btn', { title: 'Send (Enter)', html: icon('send', 18) });
  const composer = h('div.composer', input, sendBtn);
  root.append(
    h('div.chat-head',
      h('div.chat-title', { html: `${icon('sparkles', 16)}<b>Assistant</b>` }),
      h('span.model-badge', 'Claude Opus 5.5'),
      h('div.grow'),
      iconBtn('refresh', 'Start a new conversation', () => reset())),
    list,
    h('div.composer-wrap', composer, h('div.composer-hint', 'Enter to send · Shift+Enter for a new line · every AI edit is one Undo')),
  );

  function welcome() {
    const chips = h('div.suggest');
    for (const s of SUGGESTIONS) chips.append(h('button.chip', { on: { click: () => send(s) } }, s));
    list.replaceChildren(h('div.welcome',
      h('div.welcome-icon', { html: icon('sparkles', 26) }),
      h('h3', 'What should we make?'),
      h('p', 'Tell me what you want in plain words. I edit your real timeline — trims, speed, looks, titles, captions, music — and you can undo anything in one click.'),
      chips,
      h('p.small.muted-text', 'I can also suggest AI shots from Higgsfield. Those always show you the price and only run when you click Generate.'),
    ));
  }

  function bubble(role) {
    const body = h('div.msg-body');
    const actions = h('div.msg-actions');
    const status = h('div.msg-status');
    const foot = h('div.msg-foot');
    const el = h(`div.msg.${role}`, body, actions, status, foot);
    list.querySelector('.welcome')?.remove();
    list.append(el);
    list.scrollTop = list.scrollHeight;
    return { el, body, actions, status, foot, text: '', note: '' };
  }

  function scroll() { list.scrollTop = list.scrollHeight; }

  const actionChip = (a) => h(`div.action${a.ok ? '' : '.fail'}`, { html: `${icon(a.ok ? 'check' : 'alert', 13)}<span>${esc(a.label)}</span>` });
  function proposalCard(pr) {
    const kindLabel = { text_to_video: 'New AI video', image_to_video: 'Animate a frame', text_to_image: 'New AI image' }[pr.kind] || 'AI generation';
    return h('div.proposal',
      h('div.proposal-head', { html: `${icon('sparkles', 15)}<b>${esc(kindLabel)}</b><span>Higgsfield</span>` }),
      h('p', pr.prompt),
      pr.reason ? h('small', pr.reason) : null,
      h('button.btn.small.primary', { html: `${icon('coins', 14)}Check price…`, on: { click: () => ctx.vfxFromProposal(pr) } }),
    );
  }

  on('ai:event', (ev) => {
    if (!current) return;
    if (ev.type === 'text') {
      current.text += ev.delta;
      current.body.innerHTML = md(current.text);
      current.status.textContent = '';
    } else if (ev.type === 'note') {
      current.note = (current.note + ev.delta).slice(-220);
      current.status.innerHTML = `<span class="spinner"></span><span>${esc(current.note.split('\n').filter(Boolean).pop() || 'Thinking…')}</span>`;
    } else if (ev.type === 'status') {
      current.status.innerHTML = `<span class="spinner"></span><span>${esc(ev.text)}</span>`;
    } else if (ev.type === 'action') {
      current.actions.append(actionChip(ev.action));
      if (ev.project) store.showDraft(ev.project);
    } else if (ev.type === 'proposal') {
      current.actions.append(proposalCard(ev.proposal));
    }
    if (!root.offsetParent) ctx.markAssistantUnread?.();
    scroll();
  });

  async function send(text) {
    text = String(text || '').trim();
    if (!text || running) return;
    if (!ctx.secrets?.claudeKey) {
      const b = bubble('assistant');
      b.body.innerHTML = '<p>To use the assistant, add your Claude API key first. It takes a minute.</p>';
      b.actions.append(h('button.btn.small.primary', { html: `${icon('key', 14)}Open settings`, on: { click: () => ctx.openSettings('claude') } }));
      return;
    }
    if (store.locked) { toast(store.locked); return; }
    input.value = '';
    autosize();
    const u = bubble('user');
    u.body.textContent = text;
    current = bubble('assistant');
    current.status.innerHTML = '<span class="spinner"></span><span>Thinking…</span>';
    running = true;
    setRunning(true);
    const label = `AI: ${text.length > 40 ? `${text.slice(0, 40)}…` : text}`;
    store.lock('The assistant is editing — wait a moment or press Stop.');
    try {
      const res = await call('ai:run', {
        project: store.project, message: text, playhead: store.playhead, selection: describeSelection(),
      });
      const changed = res.actions.some((a) => a.ok && a.tool !== 'propose_generation');
      if (changed) { store.showDraft(res.project); store.commit(label); } else store.rollback();
      // The complete reply from Claude replaces the live-streamed preview (nothing gets cut off).
      current.text = res.text?.trim() ? res.text : current.text.trim() ? current.text : (changed ? 'Done.' : 'No changes needed.');
      current.body.innerHTML = md(current.text);
      // Live events can arrive after the result (separate channels), so redraw from the result itself.
      current.actions.replaceChildren(...res.actions.map(actionChip), ...(res.proposals || []).map(proposalCard));
      current.status.textContent = '';
      const cost = res.usage?.cost;
      current.foot.innerHTML = `${changed ? `<button class="link undo-link">${icon('undo', 12)}Undo this</button>` : ''}<span title="Claude API usage for this request">${cost != null ? `≈ $${cost < 0.01 ? cost.toFixed(3) : cost.toFixed(2)}` : ''}</span>`;
      current.foot.querySelector('.undo-link')?.addEventListener('click', (e) => {
        if (store.history.at(-1)?.label === label) { ctx.undo(); e.target.closest('button').remove(); } else toast('Use Undo (Ctrl+Z) — other edits were made after this one');
      });
    } catch (e) {
      store.rollback();
      current.status.textContent = '';
      if (e.cancelled) current.body.innerHTML = md(`${current.text}\n\n*Stopped — no changes were kept.*`.trim());
      else {
        current.el.classList.add('error');
        current.body.innerHTML = `<p>${esc(e.message)}</p>`;
        if (/key|Settings/i.test(e.message)) current.actions.append(h('button.btn.small', { html: `${icon('key', 14)}Open settings`, on: { click: () => ctx.openSettings('claude') } }));
      }
    } finally {
      running = false;
      store.unlock();
      setRunning(false);
      current = null;
      scroll();
    }
  }

  function setRunning(r) {
    sendBtn.innerHTML = icon(r ? 'stop' : 'send', 18);
    sendBtn.title = r ? 'Stop' : 'Send (Enter)';
    sendBtn.classList.toggle('stop', r);
    composer.classList.toggle('busy', r);
  }

  async function reset() {
    if (running) return;
    await call('ai:reset', store.project.id);
    welcome();
  }

  function autosize() { input.style.height = 'auto'; input.style.height = `${Math.min(160, input.scrollHeight)}px`; }
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input.value); }
  });
  sendBtn.addEventListener('click', () => (running ? call('ai:cancel') : send(input.value)));
  store.on('loaded', () => { if (!running) welcome(); });
  ctx.askAssistant = (text) => { ctx.showAssistant(true); send(text); };
  ctx.focusAssistant = () => { ctx.showAssistant(true); input.focus(); };
  welcome();
}
