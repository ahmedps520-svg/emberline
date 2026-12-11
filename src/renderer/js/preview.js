// Live preview: plays the timeline in real time with a WebGL2 compositor.
// Looks (3D LUTs), vignette, grain, letterbox, fades and transitions use the same math
// as the FFmpeg export, so the preview matches the final video.
import { entriesAt, sourceTime, clipFadeAt, clipSound, slowmoSmoothing } from '/shared/model.js';
import { buildLut, colorActive, lookKey, vignetteAngle, letterboxBar, LUT_SIZE } from '/shared/looks.js';
import { store } from './store.js';
import { mediaUrl } from './api.js';
import { drawOverlay } from './textrender.js';

const VS = `#version 300 es
in vec2 aPos; out vec2 vUv;
void main(){ vUv = vec2((aPos.x + 1.0) * 0.5, (1.0 - aPos.y) * 0.5); gl_Position = vec4(aPos, 0.0, 1.0); }`;

const CLIP_FS = `#version 300 es
precision highp float; precision highp sampler3D;
in vec2 vUv; out vec4 o;
uniform sampler2D uTex; uniform sampler2D uPrev; uniform sampler3D uLut; uniform float uMix;
uniform int uHasTex; uniform int uUseLut;
uniform vec2 uScale; uniform vec2 uRes;
uniform float uVig; uniform float uGrain; uniform float uBar; uniform float uFade; uniform float uSeed;
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
void main(){
  vec2 p = (vUv - 0.5) / uScale + 0.5;
  vec3 c = vec3(0.0);
  if (uHasTex == 1 && p.x >= 0.0 && p.x <= 1.0 && p.y >= 0.0 && p.y <= 1.0) {
    c = texture(uTex, p).rgb;
    if (uMix < 1.0) c = mix(texture(uPrev, p).rgb, c, uMix); // slow-motion frame blending
  }
  if (uUseLut == 1) c = texture(uLut, c * ${((LUT_SIZE - 1) / LUT_SIZE).toFixed(6)} + ${(0.5 / LUT_SIZE).toFixed(6)}).rgb;
  if (uVig > 0.0) {
    float dn = length((vUv - 0.5) * uRes) / length(uRes * 0.5);
    float k = cos(uVig * dn);
    c *= dn > 1.0 ? 0.0 : k * k * k * k;
  }
  if (uGrain > 0.0) {
    vec2 px = floor(vUv * uRes);
    c += (vec3(hash(px + uSeed), hash(px + uSeed + 17.13), hash(px + uSeed + 41.71)) - 0.5) * uGrain;
  }
  float y = vUv.y * uRes.y;
  if (uBar > 0.0 && (y < uBar || y > uRes.y - uBar)) c = vec3(0.0);
  o = vec4(clamp(c, 0.0, 1.0) * uFade, 1.0);
}`;

// Mirrors FFmpeg's xfade filter (progress runs 1 → 0 there).
const TRANS_FS = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uA; uniform sampler2D uB; uniform float uP; uniform int uType; uniform vec2 uRes;
vec3 A(vec2 uv){ return texture(uA, vec2(uv.x, 1.0 - uv.y)).rgb; }
vec3 B(vec2 uv){ return texture(uB, vec2(uv.x, 1.0 - uv.y)).rgb; }
vec3 xm(vec3 a, vec3 b, float m){ return a * m + b * (1.0 - m); }
void main(){
  float pr = clamp(1.0 - uP, 0.0, 1.0);
  vec2 uv = vUv; vec3 c;
  if (uType == 1 || uType == 2) {
    vec3 k = uType == 1 ? vec3(0.0) : vec3(1.0);
    c = xm(xm(A(uv), k, smoothstep(0.8, 1.0, pr)), xm(k, B(uv), smoothstep(0.2, 1.0, pr)), pr);
  } else if (uType == 3) { c = uv.x > pr ? B(uv) : A(uv); }
  else if (uType == 4) { c = uv.x > 1.0 - pr ? A(uv) : B(uv); }
  else if (uType == 5) { float zx = uv.x - pr; c = zx >= 0.0 ? B(vec2(zx, uv.y)) : A(vec2(zx + 1.0, uv.y)); }
  else if (uType == 6) { float zx = uv.x + pr; c = zx < 1.0 ? B(vec2(zx, uv.y)) : A(vec2(zx - 1.0, uv.y)); }
  else if (uType == 7) {
    float sm = length((uv - 0.5) * uRes) / length(uRes * 0.5) + (pr - 0.5) * 3.0;
    c = xm(A(uv), B(uv), smoothstep(0.0, 1.0, sm));
  } else if (uType == 8) {
    float zf = smoothstep(0.5, 1.0, pr);
    c = xm(A((uv - 0.5) * zf + 0.5), B(uv), smoothstep(0.0, 0.5, pr));
  } else { c = xm(A(uv), B(uv), pr); }
  o = vec4(c, 1.0);
}`;

const TRANS_TYPES = { fade: 0, fadeblack: 1, fadewhite: 2, wipeleft: 3, wiperight: 4, slideleft: 5, slideright: 6, circleopen: 7, zoomin: 8 };
const MAX_SLOTS = 8;

function compile(gl, vs, fs) {
  const mk = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'aPos');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name] = gl.getUniformLocation(p, info.name); }
  return { p, u };
}

export class Player {
  constructor(canvas, overlay) {
    this.canvas = canvas;
    this.overlay = overlay;
    this.octx = overlay.getContext('2d');
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.clipProg = compile(gl, VS, CLIP_FS);
    this.transProg = compile(gl, VS, TRANS_FS);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    this.fbos = [this.#makeFbo(), this.#makeFbo()];
    this.blankTex = this.#tex();
    gl.bindTexture(gl.TEXTURE_2D, this.blankTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.identityLut = null;

    this.t = 0;
    this.playing = false;
    this.slots = [];
    this.music = new Map();
    this.images = new Map();
    this.luts = new Map();
    this.ac = null;
    this.volume = 1;
    this.muted = false;
    this.duck = 1;
    this.status = '';
    this.W = 2; this.H = 2;
    this.onTime = null; // (t) => void
    this.onState = null; // (playing) => void
    this.needsRender = true;
    this.loop = (now) => this.#tick(now);
    requestAnimationFrame(this.loop);
  }

  // ------------------------------------------------------------ GL helpers
  #tex() {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  #makeFbo() {
    const gl = this.gl;
    const tex = this.#tex();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb, tex, w: 2, h: 2 };
  }
  #lutTex(look) {
    const key = lookKey(look);
    if (this.luts.has(key)) return this.luts.get(key);
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, LUT_SIZE, LUT_SIZE, LUT_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, buildLut(look));
    if (this.luts.size > 40) this.luts.clear();
    this.luts.set(key, t);
    return t;
  }

  /** Sets the drawing size (device pixels). */
  resize(w, h) {
    w = Math.max(2, Math.round(w)); h = Math.max(2, Math.round(h));
    if (w === this.W && h === this.H) return;
    this.W = w; this.H = h;
    this.canvas.width = w; this.canvas.height = h;
    this.overlay.width = w; this.overlay.height = h;
    const gl = this.gl;
    for (const f of this.fbos) {
      gl.bindTexture(gl.TEXTURE_2D, f.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      f.w = w; f.h = h;
    }
    this.needsRender = true;
  }

  // ------------------------------------------------------------ audio
  ensureAudio() {
    if (this.ac) { if (this.ac.state === 'suspended') this.ac.resume(); return; }
    const ac = new AudioContext({ latencyHint: 'interactive' });
    this.ac = ac;
    this.master = ac.createGain();
    this.master.connect(ac.destination);
    this.mainBus = ac.createGain();
    this.mainBus.connect(this.master);
    this.analyser = ac.createAnalyser();
    this.analyser.fftSize = 1024;
    this.mainBus.connect(this.analyser);
    this.musicBus = ac.createGain();
    this.musicBus.connect(this.master);
    this.abuf = new Float32Array(this.analyser.fftSize);
    for (const s of this.slots) this.#wireSlot(s, this.mainBus);
    for (const m of this.music.values()) this.#wireSlot(m, m.main ? this.mainBus : this.musicBus);
    this.setVolume(this.volume, this.muted);
  }
  #wireSlot(s, bus) {
    if (!this.ac || s.gain) return;
    s.node = this.ac.createMediaElementSource(s.el);
    s.gain = this.ac.createGain();
    s.gain.gain.value = 0;
    s.node.connect(s.gain);
    s.gain.connect(bus);
  }
  setVolume(v, muted) {
    this.volume = v; this.muted = muted;
    if (this.master) this.master.gain.value = muted ? 0 : v;
  }

  // ------------------------------------------------------------ media elements
  #newSlot() {
    const el = document.createElement('video');
    el.preload = 'auto';
    el.playsInline = true;
    el.disableRemotePlayback = true;
    const s = { el, tex: this.#tex(), prevTex: this.#tex(), frame: null, mediaId: null, src: null, clipId: null, used: false };
    el.addEventListener('seeked', () => this.#renderSoon(el));
    el.addEventListener('loadeddata', () => this.#renderSoon(el));
    el.addEventListener('loadedmetadata', () => setTimeout(() => this.#wake(s), 300));
    el.addEventListener('error', () => { s.error = true; this.needsRender = true; });
    if (this.ac) this.#wireSlot(s, this.mainBus);
    this.slots.push(s);
    return s;
  }

  /** Draws now, and again when the video's frame is really ready: Safari can hand over a paused
   *  video's frame up to a second late. The timed redraws cover browsers without the frame callback. */
  #renderSoon(el) {
    this.needsRender = true;
    el?.requestVideoFrameCallback?.(() => { this.needsRender = true; });
    for (const ms of [150, 400, 900, 1600]) setTimeout(() => { this.needsRender = true; }, ms);
  }

  /** iPhone web views may hand over no frames of a paused video (some stop loading after its
   *  details, some draw black even when loaded) until it has played; a silent play-and-pause,
   *  once per file, fixes both. */
  #wake(s) {
    const el = s.el;
    if (!el.paused || s.waking || s.woken === el.src) return;
    s.woken = el.src;
    s.waking = true;
    const wasMuted = el.muted;
    el.muted = true;
    el.play()
      .then(() => { if (!this.playing) el.pause(); })   // the next draw puts it back at the right moment
      .catch(() => {})
      .finally(() => { el.muted = wasMuted; s.waking = false; this.#renderSoon(el); });
  }

  #setSrc(s, media, file) {
    const url = mediaUrl(file);
    s.mediaId = media.id;
    if (s.src !== url) { s.src = url; s.error = false; s.el.src = url; }
  }

  /** Finds a video element for a timeline entry, reusing one that is already in place. */
  #acquire(e, expected, taken) {
    const media = store.project.media[e.clip.mediaId];
    const file = store.playable(media);
    if (!file) return null;
    const url = mediaUrl(file);
    let s = this.slots.find((x) => !taken.has(x) && x.clipId === e.clip.id && x.src === url);
    if (!s) s = this.slots.find((x) => !taken.has(x) && x.src === url && Math.abs(x.el.currentTime - expected) < 0.35);
    if (!s) s = this.slots.find((x) => !taken.has(x) && x.src === url);
    if (!s) s = this.slots.find((x) => !taken.has(x) && !x.used);
    if (!s && this.slots.length < MAX_SLOTS) s = this.#newSlot();
    if (!s) s = this.slots.find((x) => !taken.has(x));
    if (!s) return null;
    this.#setSrc(s, media, file);
    s.clipId = e.clip.id;
    taken.add(s);
    return s;
  }

  #image(media) {
    const file = store.playable(media);
    if (!file) return null;
    let im = this.images.get(media.id);
    if (im && im.file !== file) { this.gl.deleteTexture(im.tex); im = null; }
    if (!im) {
      im = { file, tex: this.#tex(), ready: false, img: new Image() };
      im.img.onload = () => {
        const gl = this.gl;
        gl.bindTexture(gl.TEXTURE_2D, im.tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im.img);
        im.ready = true;
        this.needsRender = true;
      };
      im.img.src = mediaUrl(file);
      this.images.set(media.id, im);
    }
    return im;
  }

  // ------------------------------------------------------------ transport
  play() {
    this.ensureAudio();
    if (this.t >= store.duration - 0.02) this.t = 0;
    if (store.duration <= 0) return;
    this.playing = true;
    this.clock0 = performance.now();
    this.t0 = this.t;
    this.onState?.(true);
  }
  pause() {
    this.playing = false;
    for (const s of this.slots) s.el.pause();
    for (const m of this.music.values()) m.el.pause();
    this.onState?.(false);
    this.needsRender = true;
  }
  toggle() { this.playing ? this.pause() : this.play(); }
  seek(t) {
    this.t = Math.max(0, Math.min(t, store.duration));
    if (this.playing) { this.clock0 = performance.now(); this.t0 = this.t; }
    this.needsRender = true;
  }
  invalidate() { this.needsRender = true; }

  #tick(now) {
    requestAnimationFrame(this.loop);
    if (this.playing) {
      this.t = this.t0 + (now - this.clock0) / 1000;
      const d = store.duration;
      if (this.t >= d) { this.t = d; this.pause(); }
      this.onTime?.(this.t);
      this.#sync();
      this.#render();
    } else if (this.needsRender) {
      this.needsRender = false;
      this.#sync();
      this.#render();
    }
  }

  // ------------------------------------------------------------ syncing media to the timeline
  #sync() {
    const p = store.project;
    const lay = store.layout;
    const t = this.t;
    const active = entriesAt(lay, t);
    const upcoming = this.playing ? lay.entries.filter((e) => e.start > t && e.start - t < 1.2 && !active.includes(e)) : [];
    const taken = new Set();
    this.activeSlots = new Map();
    for (const e of active) {
      const m = p.media[e.clip.mediaId];
      if (m?.kind !== 'video') continue;
      const expected = Math.min(sourceTime(e, t), e.clip.out - 0.001);
      const s = this.#acquire(e, expected, taken);
      if (!s) continue;
      s.used = true;
      this.activeSlots.set(e.clip.id, s);
      const el = s.el;
      const rate = Math.min(16, Math.max(0.0625, e.clip.speed || 1));
      if (Math.abs(el.playbackRate - rate) > 1e-3) el.playbackRate = rate;
      if (this.playing) {
        const drift = Math.abs(el.currentTime - expected);
        if (el.paused) { if (drift > 0.04) el.currentTime = expected; el.play().catch(() => {}); }
        else if (drift > 0.3) el.currentTime = expected;
      } else {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - expected) > 0.015 && !el.seeking) el.currentTime = expected;
      }
    }
    for (const e of upcoming) {
      const m = p.media[e.clip.mediaId];
      if (m?.kind !== 'video') continue;
      const prev = lay.entries[e.index - 1];
      const continues = prev && prev.clip.mediaId === e.clip.mediaId && e.tIn === 0 && Math.abs(prev.clip.out - e.clip.in) < 0.05 && prev.clip.speed === e.clip.speed;
      if (continues) continue; // the same element just keeps playing into this clip
      const s = this.#acquire(e, e.clip.in, taken);
      if (!s) continue;
      s.used = true;
      if (!s.el.paused) s.el.pause();
      if (Math.abs(s.el.currentTime - e.clip.in) > 0.05 && !s.el.seeking) s.el.currentTime = e.clip.in;
    }
    for (const s of this.slots) {
      if (taken.has(s)) continue;
      s.used = false;
      if (!s.el.paused) s.el.pause();
      if (s.gain) s.gain.gain.value = 0;
    }
    // Clip audio levels: volume × fades × transition crossfade.
    for (const e of active) {
      const s = this.activeSlots.get(e.clip.id);
      if (!s?.gain) continue;
      let g = e.clip.muted || clipSound(e.clip, e.dur).mode !== 'stretch' ? 0 : e.clip.volume * clipFadeAt(e, t);
      if (e.tIn > 0 && t < e.start + e.tIn) g *= (t - e.start) / e.tIn;
      const next = lay.entries[e.index + 1];
      if (next && next.tIn > 0 && t >= next.start) g *= 1 - (t - next.start) / next.tIn;
      s.gain.gain.value = this.playing ? Math.max(0, g) : 0;
    }
    this.#syncMusic(t, lay);
  }

  /** Slow-motion clips whose sound plays in real time get their own audio player. */
  #clipSounds(lay) {
    const p = store.project;
    const out = [];
    for (const e of lay.entries) {
      const c = e.clip;
      if (c.muted || !p.media[c.mediaId]?.hasAudio) continue;
      const snd = clipSound(c, e.dur);
      if (snd.mode !== 'normal') continue;
      out.push({ id: `snd_${c.id}`, mediaId: c.mediaId, start: e.start, in: c.in, out: c.in + snd.len, volume: c.volume,
        fadeIn: c.fadeIn, fadeOut: Math.min(c.fadeOut, snd.len), muted: false, duck: false, main: true });
    }
    return out;
  }

  #syncMusic(t, lay) {
    const p = store.project;
    const seen = new Set();
    let speech = 0;
    if (this.analyser && this.playing) {
      this.analyser.getFloatTimeDomainData(this.abuf);
      let sum = 0;
      for (const v of this.abuf) sum += v * v;
      speech = Math.sqrt(sum / this.abuf.length);
    }
    const target = speech > 0.02 ? 0.3 : 1;
    this.duck += (target - this.duck) * (target < this.duck ? 0.5 : 0.04);
    for (const a of [...p.audio, ...this.#clipSounds(lay)]) {
      const media = p.media[a.mediaId];
      const file = store.playable(media);
      const len = a.out - a.in;
      const local = t - a.start;
      const activeNow = local >= 0 && local < len && file;
      let m = this.music.get(a.id);
      if (!activeNow) { if (m && !m.el.paused) m.el.pause(); if (m?.gain) m.gain.gain.value = 0; seen.add(a.id); continue; }
      if (!m) {
        m = { el: document.createElement('audio'), src: null, main: !!(a.main || a.fromClip) }; // a clip's own (or separated) sound is "speech" for ducking
        m.el.preload = 'auto';
        this.music.set(a.id, m);
        if (this.ac) this.#wireSlot(m, m.main ? this.mainBus : this.musicBus);
      }
      const url = mediaUrl(file);
      if (m.src !== url) { m.src = url; m.el.src = url; }
      seen.add(a.id);
      const expected = a.in + local;
      if (this.playing) {
        if (m.el.paused) { m.el.currentTime = expected; m.el.play().catch(() => {}); }
        else if (Math.abs(m.el.currentTime - expected) > 0.3) m.el.currentTime = expected;
      } else if (!m.el.paused) m.el.pause();
      if (m.gain) {
        let g = a.muted ? 0 : a.volume;
        if (a.fadeIn > 0) g *= Math.min(1, local / a.fadeIn);
        if (a.fadeOut > 0) g *= Math.min(1, (len - local) / a.fadeOut);
        if (a.duck) g *= this.duck;
        m.gain.gain.value = this.playing ? Math.max(0, g) : 0;
      }
    }
    for (const [id, m] of this.music) {
      if (!seen.has(id)) { m.el.pause(); m.el.removeAttribute('src'); m.el.load(); m.gain?.disconnect(); this.music.delete(id); }
    }
  }

  // ------------------------------------------------------------ drawing
  #drawClip(e, target, t) {
    const gl = this.gl;
    const p = store.project;
    const media = p.media[e.clip.mediaId];
    const W = this.W, H = this.H;
    let tex = null, prevTex = null, mix = 1, mw = media?.width || 16, mh = media?.height || 9;
    if (media?.kind === 'image') {
      const im = this.#image(media);
      if (im?.ready) { tex = im.tex; mw = im.img.naturalWidth || mw; mh = im.img.naturalHeight || mh; } else this.status = 'Loading image…';
    } else if (media?.kind === 'video') {
      const s = this.activeSlots?.get(e.clip.id);
      if (s && s.el.readyState >= 2 && !s.error) {
        // Smooth slow motion: while playing, fade each source frame into the next (like the export's
        // motion blur) instead of holding it. s.tex is refreshed every draw; at each new source frame
        // the last one moves to s.prevTex.
        const sm = this.playing && slowmoSmoothing(e.clip, media, p.settings.fps);
        if (sm) {
          const pos = s.el.currentTime * (media.fps || 30);
          const idx = Math.floor(pos);
          if (s.frame != null && idx !== s.frame && Math.abs(idx - s.frame) <= 2) [s.tex, s.prevTex] = [s.prevTex, s.tex];
          const jumped = s.frame == null || Math.abs(idx - s.frame) > 2;
          s.frame = idx;
          mix = jumped ? 1 : Math.min(1, Math.max(0, pos - idx));
          prevTex = s.prevTex;
        } else s.frame = null;
        gl.bindTexture(gl.TEXTURE_2D, s.tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, s.el);
        tex = s.tex;
        if (s.el.videoWidth) { mw = s.el.videoWidth; mh = s.el.videoHeight; }
      } else if (media.missing) this.status = `Missing file: ${media.name}`;
      else if (!store.playable(media)) this.status = `Preparing preview of ${media.name}…`;
      else if (s?.error) this.status = `Can't play ${media.name} in the preview (it will still export)`;
    }
    const look = e.clip.look;
    const prog = this.clipProg;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(prog.p);
    const s = Math.min(W / mw, H / mh);
    gl.uniform2f(prog.u.uScale, (mw * s) / W, (mh * s) / H);
    gl.uniform2f(prog.u.uRes, W, H);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex || this.blankTex);
    gl.uniform1i(prog.u.uTex, 0);
    gl.uniform1i(prog.u.uHasTex, tex ? 1 : 0);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, prevTex || this.blankTex);
    gl.uniform1i(prog.u.uPrev, 2);
    gl.uniform1f(prog.u.uMix, prevTex ? mix : 1);
    const useLut = colorActive(look);
    gl.activeTexture(gl.TEXTURE1);
    if (useLut) gl.bindTexture(gl.TEXTURE_3D, this.#lutTex(look));
    else { this.identityLut ??= this.#lutTex({}); gl.bindTexture(gl.TEXTURE_3D, this.identityLut); }
    gl.uniform1i(prog.u.uLut, 1);
    gl.uniform1i(prog.u.uUseLut, useLut ? 1 : 0);
    gl.uniform1f(prog.u.uVig, look?.vignette > 0 ? vignetteAngle(look.vignette) : 0);
    gl.uniform1f(prog.u.uGrain, look?.grain > 0 ? Math.round(look.grain * 28) / 255 : 0);
    gl.uniform1f(prog.u.uSeed, (Math.floor(t * 30) % 97) * 1.37);
    // Letterbox bars are computed at export size and scaled, so the bars match exactly.
    const pw = p.settings.width, ph = p.settings.height;
    gl.uniform1f(prog.u.uBar, letterboxBar(look, pw, ph) * (H / ph));
    gl.uniform1f(prog.u.uFade, clipFadeAt(e, t));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  #render() {
    const gl = this.gl;
    const t = this.t;
    this.status = '';
    const active = entriesAt(store.layout, t);
    if (!active.length) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.W, this.H);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    } else if (active.length === 1) {
      this.#drawClip(active[0], null, t);
    } else {
      const [a, b] = active;
      this.#drawClip(a, this.fbos[0], t);
      this.#drawClip(b, this.fbos[1], t);
      const prog = this.transProg;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.W, this.H);
      gl.useProgram(prog.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fbos[0].tex);
      gl.uniform1i(prog.u.uA, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.fbos[1].tex);
      gl.uniform1i(prog.u.uB, 1);
      gl.uniform1f(prog.u.uP, (t - b.start) / b.tIn);
      gl.uniform1i(prog.u.uType, TRANS_TYPES[b.clip.transition?.type] ?? 0);
      gl.uniform2f(prog.u.uRes, this.W, this.H);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    drawOverlay(this.octx, this.W, this.H, t, store.project, store.captions);
    this.onStatus?.(this.status);
  }

  /** The current frame of a clip's source video, for look thumbnails (raw, before grading). */
  sourceFrame(clipId) {
    const s = this.activeSlots?.get(clipId) || this.slots.find((x) => x.clipId === clipId);
    if (s && s.el.readyState >= 2) return s.el;
    const clip = store.project.main.find((c) => c.id === clipId);
    const m = clip && store.project.media[clip.mediaId];
    if (m?.kind === 'image') { const im = this.images.get(m.id); if (im?.ready) return im.img; }
    return null;
  }
}
