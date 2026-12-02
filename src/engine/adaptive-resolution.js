import { clamp } from './math.js';

const CADENCES = [24, 25, 30, 40, 45, 48, 50, 60, 72, 75, 80, 90, 100, 120, 144, 165, 240];
const percentile = (a, p) => a[Math.floor((a.length - 1) * p)];
// A few missed callbacks and iOS timer jitter must not invalidate a 30 Hz mode.
// Match both fundamental intervals and integer multiples of them.
export function stableCadence(intervals) {
  const a = intervals.filter(ms => Number.isFinite(ms) && ms > 0 && ms < 250).sort((x, y) => x - y);
  if (a.length < 8) return null;
  let best = null;
  for (const fps of CADENCES) {
    const p = 1000 / fps,
      tol = Math.max(1.6, p * 0.12);
    let direct = 0,
      multiples = 0,
      err = 0;
    for (const ms of a) {
      const k = Math.max(1, Math.round(ms / p)),
        e = Math.abs(ms - p * k);
      if (e <= tol) {
        multiples++;
        if (k === 1) {
          direct++;
          err += e;
        }
      }
    }
    if (direct < a.length * 0.62 || multiples < a.length * 0.8) continue;
    const score = direct / a.length - (err / Math.max(direct, 1) / p) * 0.65;
    if (!best || score > best.score) best = { fps, score };
  }
  return best?.fps ?? null;
}

// Resolution control has two independent inputs: the browser's unloaded
// presentation cadence, and performance with the scene rendered. A lower
// resolution is only retained when it actually improves the latter.
export class AdaptiveResolution {
  constructor({
    targetFPS = 60,
    initialScale = null,
    maxPixels = 8294400,
    minScale = 0.45,
    recheckMs = 30000
  } = {}) {
    Object.assign(this, {
      targetFPS,
      maxPixels,
      minScale,
      recheckMs,
      scale: initialScale ?? 1,
      startAtNative: initialScale === null,
      auto: true,
      min: 0.45,
      max: 1,
      viewport: null,
      cadenceLimit: null,
      cadenceSource: null,
      renderLimit: null,
      idleCooldownMs: 0,
      idleRequested: false,
      // Screen pixels per rendered pixel per axis (FSR upscaling); 1 = off.
      upscale: 1,
      native: 1
    });
    this.reset();
  }
  get effectiveFPS() {
    return Math.min(this.targetFPS, this.cadenceLimit ?? Infinity, this.renderLimit ?? Infinity);
  }
  get limited() {
    return this.effectiveFPS < this.targetFPS;
  }
  reset(settleMs = 750) {
    if (this.probe) this.scale = clamp(this.probe.original, this.min, this.max);
    this.probe = null;
    this.samples = [];
    this.elapsed = 0;
    this.goodWindows = 0;
    this.settleMs = settleMs;
    this.upHoldMs = 0;
    this.slowWindows = 0;
    this.stableLimitedMs = 0;
    this.idleRequested = false;
    this.idleCheckKind = null;
  }
  calibrateCadence(intervals) {
    const rate = stableCadence(intervals);
    this.reset();
    if (rate !== null) {
      this.cadenceLimit = rate;
      this.cadenceSource = 'idle';
      this.renderLimit = null;
    }
    return rate;
  }
  requestCadenceCheck(kind = 'urgent') {
    if (!this.auto || this.idleCooldownMs > 0) return false;
    this.idleRequested = true;
    if (kind === 'urgent' || !this.idleCheckKind) this.idleCheckKind = kind;
    return true;
  }
  consumeCadenceCheck({ allowPeriodic = true } = {}) {
    if (!this.idleRequested || (!allowPeriodic && this.idleCheckKind === 'periodic')) return false;
    this.idleRequested = false;
    this.idleCheckKind = null;
    this.idleCooldownMs = this.recheckMs;
    return true;
  }
  configure(width, height, dpr, textureLimit) {
    width = Math.max(1, Math.round(width));
    height = Math.max(1, Math.round(height));
    dpr = Math.max(0.1, dpr || 1);
    textureLimit = Math.max(1, textureLimit || 4096);
    const signature = [width, height, dpr, textureLimit, this.upscale].join(':');
    if (signature === this.viewport) return false;
    const first = !this.viewport;
    this.reset();
    this.viewport = signature;
    Object.assign(this, { width, height, dpr, textureLimit });
    this.native = Math.min(
      dpr,
      textureLimit / Math.max(width, height),
      Math.sqrt(this.maxPixels / (width * height))
    );
    this.max = this.native / this.upscale;
    this.min = Math.min(this.minScale, this.max);
    this.scale = first && this.startAtNative ? this.max : clamp(this.scale, this.min, this.max);
    return true;
  }
  // Size of the screen image; larger than dimensions when upscaling.
  get outputDimensions() {
    const s = this.upscale > 1 ? this.native : this.scale;
    return {
      width: Math.max(1, Math.min(this.textureLimit, Math.floor(this.width * s))),
      height: Math.max(1, Math.min(this.textureLimit, Math.floor(this.height * s)))
    };
  }
  setUpscale(ratio) {
    ratio = Math.max(1, ratio || 1);
    if (ratio === this.upscale) return false;
    this.upscale = ratio;
    this.viewport = null;
    return true;
  }
  get dimensions() {
    return {
      width: Math.max(1, Math.min(this.textureLimit, Math.floor(this.width * this.scale))),
      height: Math.max(1, Math.min(this.textureLimit, Math.floor(this.height * this.scale)))
    };
  }
  setAuto(enabled) {
    if (this.auto === !!enabled) return;
    this.reset();
    this.auto = !!enabled;
    this.renderLimit = null;
    this.idleCooldownMs = 0;
    if (this.auto) this.requestCadenceCheck();
  }
  setTargetFPS(fps) {
    if (![30, 60, 90, 120].includes(fps) || fps === this.targetFPS) return;
    this.targetFPS = fps;
    this.reset();
    this.renderLimit = null;
    this.idleCooldownMs = 0;
  }
  setManual(scale) {
    if (!Number.isFinite(scale)) return;
    this.reset();
    this.auto = false;
    this.scale = clamp(scale, this.min, this.max);
  }
  observe(ms) {
    if (!this.auto || !this.viewport || !Number.isFinite(ms) || ms <= 0) return false;
    if (ms > 1000) {
      this.reset();
      return false;
    }
    ms = Math.min(ms, 250);
    this.idleCooldownMs = Math.max(0, this.idleCooldownMs - ms);
    this.upHoldMs = Math.max(0, this.upHoldMs - ms);
    if (this.settleMs > 0) {
      this.settleMs -= ms;
      return false;
    }
    this.samples.push(ms);
    this.elapsed += ms;
    if (this.elapsed < 1200) return false;
    const a = this.samples.sort((x, y) => x - y),
      elapsed = this.elapsed,
      mean = elapsed / a.length,
      med = percentile(a, 0.5),
      p75 = percentile(a, 0.75),
      rate = stableCadence(a);
    this.samples = [];
    this.elapsed = 0;
    const previous = this.scale;
    // The visible frame stream can prove a previous cap is no longer applicable.
    if (this.limited && mean < (1000 / this.effectiveFPS) * 0.86 && p75 < (1000 / this.effectiveFPS) * 0.93) {
      if (this.cadenceLimit && mean < (1000 / this.cadenceLimit) * 0.9) {
        this.cadenceLimit = rate ?? null;
        this.cadenceSource = rate ? 'observed' : null;
      }
      this.renderLimit = null;
      this.stableLimitedMs = 0;
      this.upHoldMs = 0;
    }
    if (this.probe) {
      const { original, baseline } = this.probe;
      this.probe = null;
      // A genuine pixel bottleneck shows a measurable benefit. If not, keep the
      // original quality (including when CPU/compute or the OS is the limiter).
      if (mean > baseline * 0.92) {
        this.scale = clamp(original, this.min, this.max);
        if (rate && rate >= 24 && rate < this.effectiveFPS * 0.94) this.renderLimit = rate;
        this.upHoldMs = this.recheckMs;
      } else {
        this.renderLimit = null;
        this.upHoldMs = 6000;
      }
      this.settleMs = 750;
      this.slowWindows = 0;
      this.goodWindows = 0;
      return Math.abs(previous - this.scale) > 1e-5;
    }
    const target = 1000 / this.effectiveFPS;
    // Allow occasional missed callbacks without classifying a 30 Hz cap as slow.
    const slow = mean > target * 1.16 && (p75 > target * 1.13 || mean > target * 1.32);
    const good =
      (mean <= target * 1.1 && med <= target * 1.12 && p75 <= target * 1.18) ||
      (rate === this.effectiveFPS && mean <= target * 1.17 && med <= target * 1.12);
    if (slow) {
      this.goodWindows = 0;
      this.stableLimitedMs = 0;
      this.slowWindows++;
      // Recalibrate without GPU work before any downgrade on an apparent new cap.
      // A stable cadence can be observed even when no OS power-state API exists.
      const likelyNewCap =
        (rate && rate < this.effectiveFPS * 0.9) || (med > target * 1.55 && med < target * 2.45);
      if (this.slowWindows >= 2 && likelyNewCap && this.requestCadenceCheck()) return false;
      if (this.idleRequested) return false;
      if (this.slowWindows >= 2 && this.upHoldMs <= 0 && this.scale > this.min + 1e-5) {
        // A bounded trial can cross a missed-vsync threshold; restore if it fails.
        this.probe = { original: this.scale, baseline: mean };
        this.scale = Math.max(this.min, this.scale * 0.64);
        this.settleMs = 500;
        return true;
      }
    } else if (good) {
      this.slowWindows = 0;
      if (this.limited) {
        this.stableLimitedMs += elapsed;
        if (this.stableLimitedMs >= this.recheckMs && this.requestCadenceCheck('periodic')) {
          this.stableLimitedMs = 0;
          return false;
        }
      } else this.stableLimitedMs = 0;
      if (++this.goodWindows >= 3 && this.upHoldMs <= 0 && this.renderLimit === null) {
        this.scale = Math.min(this.max, this.scale * 1.1);
        this.goodWindows = 0;
      }
    } else {
      this.slowWindows = 0;
      this.goodWindows = 0;
      this.stableLimitedMs = 0;
    }
    if (Math.abs(this.scale - previous) < 1e-5) return false;
    this.settleMs = 750;
    return true;
  }
}

export async function measureIdleCadence({ frames = 14, timeoutMs = 1800 } = {}) {
  if (typeof requestAnimationFrame !== 'function' || document.hidden) return [];
  return new Promise(resolve => {
    const samples = [];
    let prev = null,
      id = null,
      finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if (id !== null) cancelAnimationFrame(id);
      resolve(document.hidden ? [] : samples);
    };
    const timeout = setTimeout(finish, timeoutMs);
    const tick = now => {
      if (finished) return;
      if (document.hidden) {
        finish();
        return;
      }
      if (prev !== null) samples.push(now - prev);
      prev = now;
      if (samples.length >= frames) {
        finish();
        return;
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
  });
}
