// Music panel: the free music library. Search or tap a mood, listen, and add with one click.
import { store } from './store.js';
import * as ops from '/shared/ops.js';
import { fmtTime } from '/shared/model.js';
import { h, icon, toast, segmented, toggle } from './ui.js';
import { call, musicPreviewUrl } from './api.js';
import { ctx } from './ctx.js';

export function initMusicPanel(root) {
  let query = 'Cinematic';
  let page = 1;
  let length = 'any';
  let commercialOnly = false;
  let seq = 0;
  let started = false;
  let playingId = null;
  const player = new Audio();
  player.preload = 'none';

  const input = h('input.music-search', { type: 'search', placeholder: 'Search moods, styles, instruments…', spellcheck: false });
  const chips = h('div.mood-chips');
  const list = h('div.music-list');
  const status = h('div.music-status');
  const more = h('button.btn.small.music-more', { on: { click: () => load(page + 1) } }, 'Show more');

  let debounce;
  input.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => { query = input.value.trim(); paintChips(); load(1); }, 450);
  });

  root.append(
    h('div.panel-head', h('h3', 'Music'),
      h('button.btn.small', { title: 'Show a different set of tracks', html: `${icon('refresh', 14)}Shuffle`, on: { click: () => load(1, true) } })),
    h('div.panel-sub.music-top',
      h('div.search-box', h('span', { html: icon('search', 15) }), input),
      chips,
      h('div.music-filters',
        segmented([{ label: 'Any length', value: 'any' }, { label: 'Short', value: 'short', title: 'Under 75 seconds' }, { label: 'Medium', value: 'medium', title: '75 seconds to 3⅓ minutes' }, { label: 'Long', value: 'long', title: 'Over 3⅓ minutes' }],
          length, (v) => { length = v; load(1); }, 'small'),
        toggle('Only music OK for monetized videos', commercialOnly, (v) => { commercialOnly = v; load(1); }))),
    h('div.panel-scroll.music-scroll', list, status, more,
      h('small.hint.music-foot', 'Free Creative Commons music from Incompetech (Kevin MacLeod) and Openverse (Jamendo and more). Credits are saved next to your exports.')),
  );

  call('music:moods').then((moods) => {
    chips.replaceChildren(...moods.map((m) => h('button.chip', { 'data-label': m.label, on: { click: () => { query = query === m.label ? '' : m.label; input.value = ''; paintChips(); load(1); } } }, m.label)));
    paintChips();
  });
  function paintChips() { chips.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.label === query)); }

  async function load(p, shuffle = false) {
    const my = ++seq;
    page = p;
    if (p === 1) { list.replaceChildren(); list.scrollTop = 0; }
    more.style.display = 'none';
    status.innerHTML = `<span class="spinner"></span><span>${p === 1 ? 'Finding music…' : 'Loading more…'}</span>`;
    try {
      const res = await call('music:search', { query, page: p, length, commercialOnly, shuffle });
      if (my !== seq) return;
      list.append(...res.tracks.map(row));
      status.textContent = res.note || (!list.children.length ? 'No tracks found — try another word or mood.' : '');
      more.style.display = res.more ? '' : 'none';
    } catch (e) {
      if (my !== seq) return;
      status.innerHTML = `${icon('alert', 14)}<span>${e.message}</span>`;
    }
  }

  function row(t) {
    const play = h('button.play-btn', { title: 'Listen', html: icon('play', 15) });
    const bar = h('i');
    const add = h('button.add-music', { title: 'Add to your video', html: icon('plus', 16) });
    const el = h('div.track', { 'data-id': t.id },
      play,
      h('div.track-main',
        h('div.track-title', h('b', t.title), t.used ? h('span.used-badge', 'Used') : null),
        h('div.track-sub', `${t.artist} · ${t.tags.slice(0, 3).join(', ') || t.provider}`),
        h('div.track-meta',
          h(`span.license-badge${t.commercial ? '.ok' : '.nc'}`, { title: `${t.license} — ${t.commercial ? 'can be used in monetized videos (with credit)' : 'non-commercial: fine for personal videos, not for monetized ones'}` }, t.commercial ? 'Monetize OK' : 'Non-commercial'),
          h('span.dur', fmtTime(t.seconds).replace(/\.\d$/, '')),
          h('span.src', t.provider)),
        h('div.track-progress', bar)),
      add);
    play.addEventListener('click', () => togglePlay(t, el, play, bar));
    add.addEventListener('click', () => addTrack(t, add));
    el.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) addTrack(t, add); });
    return el;
  }

  function togglePlay(t, el, btn, bar) {
    const was = playingId === t.id;
    stop();
    if (was) return;
    playingId = t.id;
    el.classList.add('playing');
    btn.innerHTML = icon('pause', 15);
    player.src = musicPreviewUrl(t.id);
    player.ontimeupdate = () => { bar.style.width = `${Math.min(100, (player.currentTime / (player.duration || t.seconds || 1)) * 100)}%`; };
    player.onended = stop;
    player.onerror = () => { if (playingId === t.id) { toast(`Couldn't play "${t.title}" right now`, 'error'); stop(); } };
    player.play().catch(() => {});
  }
  function stop() {
    player.pause();
    playingId = null;
    root.querySelectorAll('.track.playing').forEach((r) => {
      r.classList.remove('playing');
      r.querySelector('.play-btn').innerHTML = icon('play', 15);
      r.querySelector('.track-progress i').style.width = '0';
    });
  }

  async function addTrack(t, btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>';
    try {
      const media = await call('music:add', { trackId: t.id });
      ctx.addLibraryTrack(media);
      btn.closest('.track')?.querySelector('.track-title')?.append(h('span.used-badge', 'Used'));
    } catch (e) {
      toast(e.message, 'error', 6000);
    } finally {
      btn.disabled = false;
      btn.innerHTML = icon('plus', 16);
    }
  }

  ctx.onMusicShown = () => { if (!started) { started = true; load(1); } };
  ctx.stopMusicPreview = stop;
}

/** Puts a downloaded library track on the audio track (start of the video, or the playhead if music is already there). */
ctx.addLibraryTrack = (media) => {
  const clean = store.ingestMedia(media);
  store.whenUnlocked(() => {
    const hasMusic = store.project.audio.some((a) => store.project.media[a.mediaId]?.kind === 'audio');
    const r = ctx.edit(`Add music: ${clean.credit?.title || clean.name}`, (p) => {
      ops.addMedia(p, clean);
      return ops.addMusic(p, { mediaId: clean.id, start: hasMusic ? store.playhead : 0 });
    });
    if (!r) return;
    store.select({ type: 'audio', id: r.audioId });
    toast(`Added “${clean.credit?.title || clean.name}”${r.ducks ? ' — it gets quieter when someone talks' : ''}`, 'success', 4000);
  });
};
