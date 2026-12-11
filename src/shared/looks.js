// Color looks. One color function drives both the live WebGL preview (as a 3D LUT
// texture) and the FFmpeg export (as a .cube LUT), so what you see is what you export.

export const LOOK_PARAMS = [
  { key: 'exposure', label: 'Exposure', min: -1, max: 1, step: 0.01 },
  { key: 'contrast', label: 'Contrast', min: -1, max: 1, step: 0.01 },
  { key: 'saturation', label: 'Saturation', min: -1, max: 1, step: 0.01 },
  { key: 'temperature', label: 'Temperature', min: -1, max: 1, step: 0.01 },
  { key: 'tint', label: 'Tint', min: -1, max: 1, step: 0.01 },
  { key: 'fade', label: 'Film fade', min: 0, max: 1, step: 0.01 },
  { key: 'split', label: 'Color split', min: 0, max: 1, step: 0.01 },
  { key: 'vignette', label: 'Vignette', min: 0, max: 1, step: 0.01 },
  { key: 'grain', label: 'Grain', min: 0, max: 1, step: 0.01 },
];

export const LOOK_DEFAULTS = {
  exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0,
  fade: 0, split: 0, splitShadows: [-0.05, 0.02, 0.07], splitHighlights: [0.07, 0.025, -0.05],
  vignette: 0, grain: 0, letterbox: 0, bw: false,
};

export const LOOK_PRESETS = {
  none: { label: 'Original', swatch: ['#6b7280', '#9ca3af'] },
  cinematic: { label: 'Cinematic', swatch: ['#0f766e', '#f97316'], contrast: 0.18, saturation: -0.06, split: 0.85, vignette: 0.35, letterbox: 2.39, exposure: -0.03 },
  warm: { label: 'Golden Hour', swatch: ['#f59e0b', '#fb7185'], temperature: 0.45, saturation: 0.12, contrast: 0.08, exposure: 0.03 },
  cool: { label: 'Arctic', swatch: ['#38bdf8', '#e0f2fe'], temperature: -0.45, saturation: -0.05, contrast: 0.06 },
  vintage: { label: 'Vintage Film', swatch: ['#d6a35c', '#7c5b3b'], fade: 0.55, temperature: 0.25, saturation: -0.25, contrast: -0.05, grain: 0.35, vignette: 0.3 },
  noir: { label: 'Noir', swatch: ['#111827', '#e5e7eb'], bw: true, contrast: 0.35, grain: 0.3, vignette: 0.45 },
  vivid: { label: 'Vivid Pop', swatch: ['#ec4899', '#22d3ee'], saturation: 0.38, contrast: 0.14, exposure: 0.02 },
  moody: { label: 'Moody', swatch: ['#1e293b', '#14b8a6'], saturation: -0.32, contrast: 0.12, exposure: -0.12, split: 0.6, splitShadows: [-0.04, 0.03, 0.06], splitHighlights: [0.02, 0.01, -0.01], vignette: 0.4 },
  dreamy: { label: 'Dreamy', swatch: ['#f9a8d4', '#fde68a'], contrast: -0.18, fade: 0.35, temperature: 0.18, saturation: -0.05, exposure: 0.08 },
  neon: { label: 'Neon Night', swatch: ['#a855f7', '#06b6d4'], saturation: 0.22, contrast: 0.2, split: 1, splitShadows: [0.06, -0.03, 0.09], splitHighlights: [-0.03, 0.05, 0.06], vignette: 0.3 },
  matte: { label: 'Matte', swatch: ['#a8a29e', '#57534e'], fade: 0.45, contrast: -0.08, saturation: -0.15 },
};

export function makeLook(preset = 'none', overrides = {}) {
  if (!LOOK_PRESETS[preset]) throw new Error(`Unknown look preset "${preset}". Options: ${Object.keys(LOOK_PRESETS).join(', ')}`);
  const { label, swatch, ...vals } = LOOK_PRESETS[preset];
  const look = { preset, ...LOOK_DEFAULTS, ...vals };
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined || v === null) continue;
    if (k === 'letterbox') look.letterbox = Number(v) || 0;
    else if (k === 'bw') look.bw = !!v;
    else if (k in LOOK_DEFAULTS && typeof LOOK_DEFAULTS[k] === 'number') {
      const spec = LOOK_PARAMS.find((p) => p.key === k);
      const n = Number(v);
      if (!Number.isFinite(n)) throw new Error(`Look value "${k}" must be a number`);
      look[k] = spec ? Math.min(spec.max, Math.max(spec.min, n)) : n;
    }
  }
  return look;
}

/** True when the look changes nothing (lets preview/export skip work). */
export function isIdentityLook(look) {
  if (!look) return true;
  return !colorActive(look) && !look.vignette && !look.grain && !look.letterbox;
}

export function colorActive(look) {
  if (!look) return false;
  return !!(look.exposure || look.contrast || look.saturation || look.temperature || look.tint || look.fade || look.split || look.bw);
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function makeColorFn(look) {
  const L = { ...LOOK_DEFAULTS, ...look };
  const exp = Math.pow(2, L.exposure);
  const c = 1 + L.contrast;
  const s = 1 + L.saturation;
  const tw = L.temperature, ti = L.tint;
  const sh = L.splitShadows, hi = L.splitHighlights;
  return (r, g, b) => {
    r *= exp; g *= exp; b *= exp;
    r *= 1 + 0.12 * tw + 0.03 * ti; g *= 1 - 0.06 * ti; b *= 1 - 0.12 * tw + 0.03 * ti;
    r = 0.5 + (r - 0.5) * c; g = 0.5 + (g - 0.5) * c; b = 0.5 + (b - 0.5) * c;
    let y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (L.bw) { r = g = b = y; } else { r = y + (r - y) * s; g = y + (g - y) * s; b = y + (b - y) * s; }
    if (L.split) {
      y = Math.min(1, Math.max(0, y));
      const ws = 1 - smooth(0, 0.55, y), wh = smooth(0.45, 1, y);
      r += L.split * (sh[0] * ws + hi[0] * wh);
      g += L.split * (sh[1] * ws + hi[1] * wh);
      b += L.split * (sh[2] * ws + hi[2] * wh);
    }
    if (L.fade) { const k = L.fade; r = 0.08 * k + r * (1 - 0.16 * k); g = 0.08 * k + g * (1 - 0.16 * k); b = 0.08 * k + b * (1 - 0.16 * k); }
    return [Math.min(1, Math.max(0, r)), Math.min(1, Math.max(0, g)), Math.min(1, Math.max(0, b))];
  };
}

export const LUT_SIZE = 33;

/** RGBA8 3D LUT, red varies fastest (matches WebGL texImage3D and .cube order). */
export function buildLut(look, size = LUT_SIZE) {
  const f = makeColorFn(look);
  const data = new Uint8Array(size * size * size * 4);
  let i = 0;
  for (let bi = 0; bi < size; bi++) for (let gi = 0; gi < size; gi++) for (let ri = 0; ri < size; ri++) {
    const [r, g, b] = f(ri / (size - 1), gi / (size - 1), bi / (size - 1));
    data[i++] = Math.round(r * 255); data[i++] = Math.round(g * 255); data[i++] = Math.round(b * 255); data[i++] = 255;
  }
  return data;
}

export function lutToCube(look, size = LUT_SIZE) {
  const f = makeColorFn(look);
  const out = [`TITLE "Emberline ${look.preset || 'custom'}"`, `LUT_3D_SIZE ${size}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
  for (let bi = 0; bi < size; bi++) for (let gi = 0; gi < size; gi++) for (let ri = 0; ri < size; ri++) {
    const [r, g, b] = f(ri / (size - 1), gi / (size - 1), bi / (size - 1));
    out.push(`${r.toFixed(6)} ${g.toFixed(6)} ${b.toFixed(6)}`);
  }
  return out.join('\n') + '\n';
}

export function lookKey(look) {
  if (!look) return 'none';
  const { preset, ...rest } = look;
  return JSON.stringify(rest);
}

/** FFmpeg vignette angle; the preview shader uses the same cos^4 falloff formula. */
export const vignetteAngle = (v) => v * (Math.PI / 2.2);

/** Height (in px) of each cinematic letterbox bar for a frame, 0 when not needed. */
export function letterboxBar(look, width, height) {
  if (!look?.letterbox) return 0;
  const target = width / look.letterbox;
  return target < height ? Math.floor((height - target) / 2) : 0;
}
