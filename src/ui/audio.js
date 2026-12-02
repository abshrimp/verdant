// Web Audio mixer for music, ambience and effects.
// Browsers only allow audio after a user gesture, so the AudioContext is
// created by unlock() on the first click, key or touch. Files are fetched in
// the background at start and decoded once the context exists.
// Buses: master -> {music, ambience, effects}. Settings persist per browser.

export const AUDIO_KEY = 'verdant.audio.v1';
export const AUDIO_DEFAULTS = Object.freeze({
  master: 0.8,
  music: 0.55,
  effects: 0.85,
  ambience: 0.5,
  muted: false
});
export const MUSIC = { field: 'music/field.mp3', battle: 'music/battle.mp3', boss: 'music/boss.mp3' };
// Battle and boss music (ユーフルカ) loop after a short intro. Loop points are in
// samples at 44.1 kHz from the tracks' LOOPSTART/LOOPLENGTH; the third number is the
// track length. Decoders that ignore the MP3 gapless header keep the encoder delay
// (MP3_LEAD samples) at the front, so the loop is shifted by it in that case.
export const MUSIC_LOOP = {
  'music/battle.mp3': [170881, 3072598, 3243479],
  'music/boss.mp3': [160956, 4390891, 4551847]
};
export const MP3_LEAD = 1105;
export const loopPoints = (file, decodedLength, rate = 44100) => {
  const p = MUSIC_LOOP[file];
  if (!p) return null;
  const lead = decodedLength > p[2] ? MP3_LEAD : 0;
  return [(p[0] + lead) / rate, (p[0] + p[1] + lead) / rate];
};
// Per-track level so the field, battle and boss music sit at a similar loudness.
const LATER = [MUSIC.battle, MUSIC.boss];
export const MUSIC_GAIN = { field: 0.8, battle: 0.6, boss: 0.58 };
export const AMBIENCE = 'music/forest-ambience.mp3';
export const SFX = {
  swing: ['sfx/swing-1.mp3', 'sfx/swing-2.mp3', 'sfx/swing-3.mp3'],
  hit: ['sfx/hit-1.mp3', 'sfx/hit-2.mp3'],
  hitHeavy: ['sfx/hit-heavy.mp3'],
  kill: ['sfx/kill.mp3'],
  defeatBurst: ['sfx/defeat-burst.mp3'],
  squashThud: ['sfx/squash-thud.mp3'],
  stepGrass: [1, 2, 3, 4, 5, 6].map(i => `sfx/step-grass-${i}.mp3`),
  stepSand: [1, 2, 3, 4, 5, 6].map(i => `sfx/step-sand-${i}.mp3`),
  stepWater: [1, 2, 3, 4].map(i => `sfx/step-water-${i}.mp3`),
  hurt: ['sfx/hurt.mp3'],
  alert: ['sfx/alert.mp3'],
  notice: ['sfx/notice.mp3'],
  slam: ['sfx/slam.mp3'],
  roar: ['sfx/roar-1.mp3', 'sfx/roar-2.mp3'],
  levelup: ['sfx/levelup.mp3'],
  defeat: ['sfx/defeat.mp3']
};
// Perceptual slider curve: 0..1 slider to linear gain.
export const sliderGain = v => Math.max(0, Math.min(1, v)) ** 2;

export class GameAudio {
  constructor(base, storage = null) {
    this.base = base;
    this.storage = storage;
    this.settings = { ...AUDIO_DEFAULTS };
    this.load();
    this.ctx = null;
    this.raw = new Map();
    this.buffers = new Map();
    this.current = null;
    this.wanted = 'field';
    this.ambienceLevel = 1;
    // Game over: ambience is silenced (music is stopped by the caller).
    this.quiet = false;
    this.lastPlay = new Map();
    this.prefetch();
  }
  load() {
    try {
      const v = JSON.parse(this.storage?.getItem(AUDIO_KEY) ?? 'null');
      if (v && typeof v === 'object')
        for (const k of Object.keys(AUDIO_DEFAULTS))
          if (typeof v[k] === typeof AUDIO_DEFAULTS[k]) this.settings[k] = v[k];
    } catch {}
  }
  save() {
    try {
      this.storage?.setItem(AUDIO_KEY, JSON.stringify(this.settings));
    } catch {}
  }
  files() {
    return [...Object.values(MUSIC), AMBIENCE, ...Object.values(SFX).flat()];
  }
  // Battle and boss music (4 MB) are only needed once a fight starts, so they
  // wait until the game has loaded instead of competing with the model and
  // textures for bandwidth (call prefetchLater()).
  prefetch(files = this.files().filter(f => !LATER.includes(f))) {
    if (typeof fetch !== 'function') return;
    for (const f of files) {
      if (this.raw.has(f)) continue;
      const p = this.fetchFile(f);
      this.raw.set(f, p);
      if (this.ctx) p.then(() => this.decodeAll());
    }
  }
  prefetchLater() {
    this.prefetch(LATER);
  }
  fetchFile(f) {
    return fetch(this.base + 'audio/' + f)
      .then(r => (r.ok ? r.arrayBuffer() : null))
      .catch(() => null);
  }
  // Call from a user gesture. Safe to call repeatedly.
  unlock() {
    const AC = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!AC) return;
    if (!this.ctx) {
      const ctx = (this.ctx = new AC());
      this.master = ctx.createGain();
      // Gentle limiter: stacked combat sounds (swing + hit + defeat) must not clip.
      if (ctx.createDynamicsCompressor) {
        const limit = ctx.createDynamicsCompressor();
        limit.threshold.value = -4;
        limit.knee.value = 6;
        limit.ratio.value = 12;
        limit.attack.value = 0.002;
        limit.release.value = 0.12;
        this.master.connect(limit);
        limit.connect(ctx.destination);
      } else this.master.connect(ctx.destination);
      this.bus = {};
      for (const k of ['music', 'ambience', 'effects']) {
        this.bus[k] = ctx.createGain();
        this.bus[k].connect(this.master);
      }
      this.apply();
      this.decodeAll();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }
  decodeAll() {
    // One pass at a time; files that arrive later are picked up by the next pass.
    this.decoding = (this.decoding ?? Promise.resolve()).then(() => this.decodePass());
    return this.decoding;
  }
  async decodePass() {
    for (const [f, p] of this.raw) {
      if (this.buffers.has(f)) continue;
      const data = await p;
      if (!data) continue;
      try {
        this.buffers.set(f, await this.ctx.decodeAudioData(data.slice(0)));
      } catch {}
    }
    this.startAmbience();
  }
  apply() {
    if (!this.ctx) return;
    const s = this.settings,
      t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(s.muted ? 0 : sliderGain(s.master), t, 0.04);
    for (const k of ['music', 'ambience', 'effects'])
      this.bus[k].gain.setTargetAtTime(sliderGain(s[k]), t, 0.04);
  }
  set(key, value) {
    if (!(key in AUDIO_DEFAULTS)) return;
    this.settings[key] = value;
    this.save();
    this.apply();
  }
  suspend(hidden) {
    if (!this.ctx) return;
    if (hidden) this.ctx.suspend().catch(() => {});
    else this.ctx.resume().catch(() => {});
  }
  loop(file, bus, gain) {
    const buffer = this.buffers.get(file);
    if (!buffer) return null;
    const src = this.ctx.createBufferSource(),
      g = this.ctx.createGain();
    src.buffer = buffer;
    src.loop = true;
    const points = loopPoints(file, buffer.length, buffer.sampleRate);
    if (points) {
      src.loopStart = points[0];
      src.loopEnd = Math.min(buffer.duration, points[1]);
    }
    g.gain.value = 0;
    src.connect(g);
    g.connect(this.bus[bus]);
    src.start();
    g.gain.setTargetAtTime(gain, this.ctx.currentTime, 0.6);
    return { src, g, file };
  }
  startAmbience() {
    if (this.ambience || !this.ctx) return;
    this.ambience = this.loop(AMBIENCE, 'ambience', this.ambienceLevel);
  }
  // Crossfade to a music track ('field', 'battle', 'boss' or null for silence).
  // fade: time constant of the outgoing track's fade (game over cuts it short).
  music(name, fade = 0.55) {
    this.wanted = name;
    if (!this.ctx) return;
    const file = name ? MUSIC[name] : null;
    if (this.current?.file === file && file) return;
    if (file && !this.buffers.has(file)) return;
    const t = this.ctx.currentTime;
    if (this.current) {
      const old = this.current;
      old.g.gain.setTargetAtTime(0, t, fade);
      setTimeout(() => {
        try {
          old.src.stop();
        } catch {}
      }, 3200);
    }
    this.current = file ? this.loop(file, 'music', MUSIC_GAIN[name] ?? 1) : null;
  }
  // One-shot effect. pan -1..1, distance attenuation done by the caller.
  play(name, { gain = 1, rate = 1, pan = 0, spread = 0.06, minGap = 0.035 } = {}) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const list = SFX[name];
    if (!list) return;
    const now = this.ctx.currentTime;
    if (now - (this.lastPlay.get(name) ?? -1) < minGap) return;
    this.lastPlay.set(name, now);
    const buffer = this.buffers.get(list[Math.floor(Math.random() * list.length)]);
    if (!buffer) return;
    const src = this.ctx.createBufferSource(),
      g = this.ctx.createGain();
    src.buffer = buffer;
    src.playbackRate.value = rate * (1 + (Math.random() * 2 - 1) * spread);
    g.gain.value = gain;
    let node = g;
    if (pan && this.ctx.createStereoPanner) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(p);
      node = p;
    }
    src.connect(g);
    node.connect(this.bus.effects);
    src.start();
    return { src, g };
  }
  // Turn a playing one-shot down quickly (e.g. the swing when the blade lands,
  // so the hit is what you hear).
  duck(handle, level = 0.3, time = 0.025) {
    if (!handle?.g || !this.ctx) return;
    const t = this.ctx.currentTime;
    handle.g.gain.cancelScheduledValues(t);
    handle.g.gain.setTargetAtTime(handle.g.gain.value * level, t, time);
  }
  // Effect at a world position, relative to the camera.
  // opts.near: a sound the player causes (a sword hit): panned, but not quieter
  // because the camera sits a few metres behind the player.
  playAt(name, x, z, camera, opts = {}) {
    const dx = x - camera.position.x,
      dz = z - camera.position.z,
      d = Math.hypot(dx, dz),
      r = camera.right ?? { x: 1, z: 0 };
    const pan = d > 0.5 ? ((dx * r.x + dz * r.z) / d) * (opts.near ? 0.4 : 0.7) : 0;
    const fall = opts.near ? 1 : 1 / (1 + Math.max(0, d - 4) / 10);
    return this.play(name, { ...opts, gain: (opts.gain ?? 1) * fall, pan });
  }
  // Per-frame: keep the requested music playing once decoded; ambience follows daylight.
  update(daylight) {
    if (!this.ctx) return;
    if (this.wanted && this.current?.file !== MUSIC[this.wanted]) this.music(this.wanted);
    if (!this.ambience) this.startAmbience();
    if (this.ambience) {
      const level = this.quiet ? 0 : 0.35 + 0.65 * Math.max(0, Math.min(1, daylight));
      if (Math.abs(level - this.ambienceLevel) > 0.02 || (this.quiet && this.ambienceLevel)) {
        const fade = this.quiet ? 0.06 : this.ambienceLevel < 0.02 ? 0.8 : 1.5;
        this.ambienceLevel = level;
        this.ambience.g.gain.setTargetAtTime(level, this.ctx.currentTime, fade);
      }
    }
  }
}
