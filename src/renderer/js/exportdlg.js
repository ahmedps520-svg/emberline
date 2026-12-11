// Export: renders titles/captions with the same code as the preview, then FFmpeg encodes.
import { store } from './store.js';
import { fmtTime } from '/shared/model.js';
import { h, icon, modal, toast, segmented, toggle, esc } from './ui.js';
import { call, on } from './api.js';
import { overlayPlan, drawOverlay, overlayVisible } from './textrender.js';
import { ctx } from './ctx.js';

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

function sizeFor(choice, W, H) {
  if (choice === 'project') return [W, H];
  const short = Number(choice);
  const k = short / Math.min(W, H);
  return [even(W * k), even(H * k)];
}

let progressOff = null;

export async function openExport() {
  const p = store.project;
  if (store.duration < 0.1) { toast('Add some clips to the timeline first'); return; }
  if (store.locked) { toast(store.locked); return; }
  const { settings, nvenc } = await call('settings:get');
  const W = p.settings.width, H = p.settings.height;
  let res = 'project', quality = settings.exportQuality || 'standard', gpu = nvenc && settings.exportGpu !== false;
  const missing = Object.values(p.media).filter((m) => m.missing && (p.main.some((c) => c.mediaId === m.id) || p.audio.some((a) => a.mediaId === m.id)));
  const resOpts = [{ label: `${W}×${H}`, value: 'project' }];
  for (const s of [720, 1080, 2160]) if (s !== Math.min(W, H)) { const [w, hh] = sizeFor(String(s), W, H); resOpts.push({ label: `${w}×${hh}`, value: String(s) }); }
  const body = h('div.export-form',
    h('div.export-summary', { html: `${icon('film', 18)}<div><b>${esc(p.name)}</b><span>${fmtTime(store.duration)} · ${p.settings.fps} fps · MP4 (H.264 + AAC)</span></div>` }),
    missing.length ? h('p.warn-text', `Missing files: ${missing.map((m) => m.name).join(', ')}. Locate them in the Media panel first.`) : null,
    h('div.field', h('div.field-top', h('span', 'Resolution')), segmented(resOpts, res, (v) => { res = v; }, 'small')),
    h('div.field', h('div.field-top', h('span', 'Quality')), segmented([
      { label: 'High', value: 'high' }, { label: 'Standard', value: 'standard' }, { label: 'Fast draft', value: 'draft' },
    ], quality, (v) => { quality = v; }, 'small')),
    nvenc ? toggle('Use the NVIDIA graphics card', gpu, (v) => { gpu = v; }, 'Much faster exports') : h('small.hint', 'Exporting with the CPU (no supported NVIDIA encoder found).'),
  );
  modal({
    title: 'Export video', body,
    buttons: [
      { label: 'Cancel', value: false },
      {
        html: `${icon('download', 16)}Export`, primary: true, disabled: missing.length > 0,
        onClick: async (close) => {
          call('settings:update', { exportQuality: quality, exportGpu: gpu });
          const file = await call('dialog:saveExport', p.name);
          if (!file) return;
          close(true);
          run({ file, res, quality, gpu });
        },
      },
    ],
  });
}

async function run({ file, res, quality, gpu }) {
  const project = structuredClone(store.project);
  const captions = store.captions;
  const duration = store.duration;
  const [W, H] = sizeFor(res, project.settings.width, project.settings.height);
  const fps = project.settings.fps;
  let jobId = null;
  let cancelled = false;
  const bar = h('i');
  const label = h('span', 'Getting ready…');
  const pct = h('b', '0%');
  const started = performance.now();
  const eta = h('small.hint', '');
  const m = modal({
    title: 'Exporting…', dismissable: false,
    body: h('div.export-progress', h('div.progress-top', label, pct), h('div.bar.big', bar), eta),
    buttons: [{ label: 'Cancel', onClick: async (close) => { cancelled = true; if (jobId) await call('export:cancel', jobId); close(); toast('Export cancelled'); } }],
  });
  const set = (stage, f) => {
    label.textContent = stage;
    pct.textContent = `${Math.floor(f * 100)}%`;
    bar.style.width = `${f * 100}%`;
    const el = (performance.now() - started) / 1000;
    if (f > 0.05) eta.textContent = `About ${Math.max(1, Math.round((el / f) * (1 - f)))}s left`;
  };
  try {
    ({ jobId } = await call('export:begin'));
    // 1) Titles and captions as transparent images (exactly what the preview draws).
    let overlay = null;
    const plan = overlayPlan(project, captions, duration, fps);
    if (plan) {
      const canvas = new OffscreenCanvas(W, H);
      const g = canvas.getContext('2d');
      overlay = [];
      let blank = null;
      let n = 0;
      for (const [i, seg] of plan.entries()) {
        if (cancelled) return;
        const dur = seg.end - seg.start;
        if (!overlayVisible(project, captions, seg.at)) {
          if (!blank) {
            g.clearRect(0, 0, W, H);
            blank = `ov_${n++}.png`;
            await call('export:frame', { jobId, name: blank, data: await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer() });
          }
          const last = overlay.at(-1);
          if (last?.file === blank) last.duration += dur; else overlay.push({ file: blank, duration: dur });
          continue;
        }
        drawOverlay(g, W, H, seg.at, project, captions);
        const name = `ov_${n++}.png`;
        await call('export:frame', { jobId, name, data: await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer() });
        overlay.push({ file: name, duration: dur });
        if (i % 4 === 0) set('Drawing titles & captions…', (i / plan.length) * 0.12);
      }
    }
    // 2) FFmpeg renders the video.
    set('Rendering video…', 0.12);
    progressOff?.();
    progressOff = on('export:progress', (ev) => { if (ev.jobId === jobId) set('Rendering video…', 0.12 + ev.progress * 0.88); });
    const result = await call('export:run', { jobId, project, outFile: file, quality, gpu, width: W, height: H, fps, overlay });
    progressOff?.();
    if (cancelled) return;
    m.close();
    const secs = Math.round((performance.now() - started) / 1000);
    modal({
      title: 'Your video is ready',
      body: h('div.export-done', h('div.done-icon', { html: icon('check', 30) }), h('b', file.split(/[\\/]/).pop()), h('span', `${W}×${H} · ${fmtTime(result.duration)} · exported in ${secs}s${result.gpu ? ' with the GPU' : ''}`),
        result.credits ? h('p.credits-note', { html: `${icon('music', 14)}<span>Music credits were saved next to your video — paste them into the description when you post it.</span>` }) : null),
      buttons: [
        ...(result.credits ? [{ label: 'Open music credits', onClick: () => call('shell:open', result.credits) }] : []),
        { label: 'Show in folder', onClick: () => call('shell:reveal', file) },
        { html: `${icon('play', 14)}Play video`, primary: true, onClick: (close) => { call('shell:open', file); close(); } },
      ],
    });
  } catch (e) {
    progressOff?.();
    m.close();
    if (cancelled || e.cancelled) return;
    // Stopped on purpose to keep the PC responsive: the message is the explanation.
    if (/ran out of memory/.test(e.message)) modal({ title: 'Export stopped', body: h('p', e.message), buttons: [{ label: 'OK', primary: true }] });
    else modal({ title: 'Export failed', body: h('div', h('p', 'Something went wrong while rendering:'), h('pre.err-box', e.message)), buttons: [{ label: 'OK', primary: true }] });
  }
}

ctx.openExport = openExport;
