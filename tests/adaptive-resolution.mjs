import assert from 'node:assert/strict';
import { AdaptiveResolution, stableCadence } from '../src/engine/adaptive-resolution.js';
const viewport = c => c.configure(390, 844, 3, 8192);
const idle = fps => Array.from({ length: 14 }, (_, i) => 1000 / fps + ((i % 5) - 2) * 0.7);
const jitter30 = [32.0, 34.3, 31.7, 35.4, 33.1, 33.9, 34.1, 32.8, 66.4, 33.5, 32.4, 34.7, 33.4, 31.6];
assert.equal(stableCadence(jitter30), 30);
assert.equal(stableCadence(idle(60)), 60);
assert.equal(stableCadence(idle(120)), 120);
assert.equal(stableCadence([1, 2, 3]), null);
function feed(c, ms, seconds, readIdle = null, allowPeriodic = true) {
  let min = c.scale,
    checks = 0,
    probes = 0;
  for (let t = 0, i = 0; t < seconds * 1000; i++) {
    const dt = typeof ms === 'function' ? ms(c, i) : ms;
    c.observe(dt);
    t += dt;
    min = Math.min(c.scale, min);
    if (c.probe) probes++;
    if (c.consumeCadenceCheck({ allowPeriodic })) {
      checks++;
      c.calibrateCadence(readIdle ? readIdle(c) : []);
    }
  }
  return { min, checks, probes };
}
const a = new AdaptiveResolution({ initialScale: 1 });
assert.equal(a.configure(1200, 800, 2, 8192), true);
assert.equal(a.scale, 1);
assert.equal(a.max, 2);
assert.equal(a.configure(1200, 800, 2, 8192), false);
a.calibrateCadence(idle(60));
feed(a, 1000 / 60, 40, () => idle(60));
assert.equal(a.scale, 2);
const b = new AdaptiveResolution();
viewport(b);
assert.equal(b.scale, b.max, 'start at safe native density, not fixed mobile CSS scale');
b.calibrateCadence(jitter30);
assert.equal(b.effectiveFPS, 30);
const before = b.scale;
const cap = feed(
  b,
  (_, i) => jitter30[i % jitter30.length],
  95,
  () => jitter30
);
assert.equal(cap.min, before, '30 fps cap plus missed callbacks never lowers resolution');
assert.equal(b.scale, b.max);
assert.equal(b.targetFPS, 60);
const change = new AdaptiveResolution();
viewport(change);
change.calibrateCadence(idle(60));
const switched = feed(
  change,
  (_, i) => jitter30[i % jitter30.length],
  12,
  () => jitter30
);
assert.ok(switched.checks >= 1, 'runtime cap triggers unloaded check');
assert.equal(switched.min, change.max, 'no downgrade before unloaded check');
assert.equal(change.effectiveFPS, 30);
feed(change, 1000 / 60, 5, () => idle(60));
assert.equal(change.effectiveFPS, 60, 'fast callbacks invalidate stale cap');
// Even if unloaded sampling cannot determine a cap, a trial that brings no
// speed benefit must restore the original scale instead of descending a staircase.
const unknown = new AdaptiveResolution({ recheckMs: 30000 });
viewport(unknown);
unknown.calibrateCadence([]);
const u = feed(unknown, 1000 / 30, 25, () => []);
assert.ok(u.probes > 0);
assert.equal(unknown.scale, unknown.max);
assert.equal(unknown.effectiveFPS, 30);
assert.ok(u.min > unknown.min);
const noisy = new AdaptiveResolution();
viewport(noisy);
noisy.calibrateCadence([]);
feed(
  noisy,
  (_, i) => [32, 34, 35, 48, 31, 33, 50][i % 7],
  28,
  () => []
);
assert.equal(noisy.scale, noisy.max, 'non-responsive irregular frames restore quality');
// An actual pixel bottleneck should still reduce scale. Simulate changing
// frame times as a function of rendered area, not a fixed FPS independent of scale.
const heavy = new AdaptiveResolution({ initialScale: 3 });
viewport(heavy);
heavy.calibrateCadence(idle(60));
feed(
  heavy,
  c => Math.max(1000 / 60, 8 + 7 * c.scale * c.scale),
  20,
  () => idle(60)
);
assert.ok(heavy.scale < 2 && heavy.scale > heavy.min);
assert.equal(heavy.effectiveFPS, 60);
const heavy30 = new AdaptiveResolution();
viewport(heavy30);
heavy30.calibrateCadence(idle(30));
feed(
  heavy30,
  c => Math.max(1000 / 30, 10 + 8 * c.scale * c.scale),
  22,
  () => idle(30)
);
assert.ok(heavy30.scale < 2 && heavy30.scale > heavy30.min, 'true overload below 30 still lowers resolution');
assert.equal(heavy30.effectiveFPS, 30);
// A quantised missed-vsync bottleneck can respond to a sufficiently large probe.
const quantised = new AdaptiveResolution({ initialScale: 2 });
viewport(quantised);
quantised.calibrateCadence(idle(60));
feed(
  quantised,
  c => (c.scale > 1.5 ? 1000 / 30 : 1000 / 60),
  18,
  () => idle(60)
);
assert.ok(quantised.scale <= 1.6);
assert.equal(quantised.effectiveFPS, 60);
// A cap lifted while GPU load hides the faster cadence is caught at the next
// safe periodic check; it is deferred while moving, not repeatedly frozen.
const periodic = new AdaptiveResolution({ recheckMs: 4000 });
viewport(periodic);
periodic.calibrateCadence(idle(30));
let q = feed(periodic, 1000 / 30, 10, () => idle(60), false);
assert.equal(q.checks, 0);
assert.equal(periodic.effectiveFPS, 30);
q = feed(periodic, 1000 / 30, 3, () => idle(60));
assert.ok(q.checks >= 1);
assert.equal(periodic.effectiveFPS, 60);
const manual = new AdaptiveResolution();
viewport(manual);
manual.setManual(1.2);
feed(manual, 50, 30);
assert.equal(manual.scale, 1.2);
assert.equal(manual.auto, false);
manual.setAuto(true);
assert.ok(manual.consumeCadenceCheck());
manual.calibrateCadence(idle(30));
feed(manual, 1000 / 30, 40, () => idle(30));
assert.ok(manual.scale > 1.2);
const suspension = new AdaptiveResolution();
viewport(suspension);
suspension.calibrateCadence(idle(60));
for (let i = 0; i < 900 && !suspension.probe; i++) {
  suspension.observe(1000 / 30);
  if (suspension.consumeCadenceCheck()) suspension.calibrateCadence(idle(60));
}
assert.ok(suspension.probe);
const original = suspension.probe.original;
suspension.observe(20000);
assert.equal(suspension.probe, null);
assert.equal(suspension.scale, original);
const desktop = new AdaptiveResolution();
desktop.configure(7680, 4320, 2, 4096);
assert.ok(desktop.dimensions.width <= 4096 && desktop.dimensions.height <= 4096);
assert.ok(desktop.dimensions.width * desktop.dimensions.height <= desktop.maxPixels);
assert.ok(desktop.scale <= desktop.max);
console.log(
  'Adaptive resolution: jittered 30 Hz cap, live cap switch/release, inconclusive idle sample, rollback on no benefit, GPU-bound 30/60 FPS, quantised vsync, deferred recheck, native/texture limits, manual/suspend: PASS'
);
