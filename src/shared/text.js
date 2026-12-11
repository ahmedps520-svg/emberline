// Text and caption style presets (shared by the editor UI, the AI and the renderer).

export const FONTS = ['Segoe UI', 'Bahnschrift', 'Arial Black', 'Impact', 'Georgia', 'Times New Roman', 'Consolas', 'Segoe Script', 'Trebuchet MS', 'Verdana'];

export const TEXT_ANIMS = [
  { id: 'none', label: 'None' },
  { id: 'fade', label: 'Fade' },
  { id: 'pop', label: 'Pop' },
  { id: 'slide', label: 'Slide up' },
  { id: 'typewriter', label: 'Typewriter' },
];

export const TEXT_PRESETS = {
  title: { label: 'Big title', x: 0.5, y: 0.5, size: 0.1, weight: 800, font: 'Segoe UI', color: '#FFFFFF', shadow: true, stroke: 0, bg: null, anim: 'pop', uppercase: false, align: 'center' },
  cinematic: { label: 'Cinematic', x: 0.5, y: 0.5, size: 0.06, weight: 300, font: 'Segoe UI', color: '#F5F5F4', shadow: true, stroke: 0, bg: null, anim: 'fade', uppercase: true, align: 'center', tracking: 0.35 },
  subtitle: { label: 'Subtitle', x: 0.5, y: 0.86, size: 0.05, weight: 600, font: 'Segoe UI', color: '#FFFFFF', shadow: true, stroke: 0, bg: '#000000AA', anim: 'fade', uppercase: false, align: 'center' },
  lowerthird: { label: 'Lower third', x: 0.07, y: 0.8, size: 0.05, weight: 700, font: 'Segoe UI', color: '#FFFFFF', shadow: false, stroke: 0, bg: '#FF5A1FE6', anim: 'slide', uppercase: false, align: 'left' },
  impact: { label: 'Bold social', x: 0.5, y: 0.42, size: 0.09, weight: 900, font: 'Arial Black', color: '#FFFFFF', shadow: false, stroke: 0.12, bg: null, anim: 'pop', uppercase: true, align: 'center' },
  neon: { label: 'Neon glow', x: 0.5, y: 0.5, size: 0.08, weight: 700, font: 'Bahnschrift', color: '#7CF7FF', shadow: false, stroke: 0, bg: null, anim: 'fade', uppercase: false, align: 'center', glow: true },
  minimal: { label: 'Minimal', x: 0.5, y: 0.9, size: 0.035, weight: 400, font: 'Segoe UI', color: '#FFFFFF', shadow: true, stroke: 0, bg: null, anim: 'fade', uppercase: false, align: 'center', tracking: 0.12 },
  quote: { label: 'Elegant serif', x: 0.5, y: 0.5, size: 0.07, weight: 400, font: 'Georgia', color: '#FFF7ED', shadow: true, stroke: 0, bg: null, anim: 'fade', uppercase: false, align: 'center', italic: true },
};

export const CAPTION_STYLES = {
  bold: { label: 'Bold pop', font: 'Arial Black', weight: 900, size: 0.062, color: '#FFFFFF', stroke: 0.14, bg: null, uppercase: true, highlightWord: true },
  clean: { label: 'Clean box', font: 'Segoe UI', weight: 600, size: 0.048, color: '#FFFFFF', stroke: 0, bg: '#000000B3', uppercase: false, highlightWord: false },
  karaoke: { label: 'Karaoke', font: 'Segoe UI', weight: 800, size: 0.056, color: '#FFFFFF', stroke: 0.08, bg: null, uppercase: false, highlightWord: true, dimOthers: true },
  minimal: { label: 'Minimal', font: 'Segoe UI', weight: 500, size: 0.042, color: '#FFFFFF', stroke: 0, bg: null, shadow: true, uppercase: false, highlightWord: false },
};

export const CAPTION_POSITIONS = { bottom: 0.8, middle: 0.5, top: 0.18 };
