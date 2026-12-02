import { readAvatar } from './avatar-file.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stickVector, movementInput, locomotionWeights } from '../src/controls/input-math.js';
assert.equal(stickVector(2, 0, 50).x, 0);
assert.equal(stickVector(0, -100, 50).y, 1);
assert.equal(stickVector(100, 0, 50).knobX, 50);
const diag = movementInput(new Set(['KeyW', 'KeyD']));
assert.ok(Math.abs(Math.hypot(diag.x, diag.y) - 1) < 1e-8);
assert.equal(movementInput(new Set(), { x: 0, y: 0.5 }).y, 0.5);
for (let s = 0; s < 8; s += 0.05) {
  const w = locomotionWeights(s);
  assert.ok(Math.abs(Object.values(w).reduce((a, b) => a + b, 0) - 1) < 1e-8);
  assert.ok(Object.values(w).every(x => x >= 0 && x <= 1));
}
const data = JSON.parse(
  fs.readFileSync(new URL('../public/animations/avatar.json', import.meta.url), 'utf8')
);
const b = readAvatar();
const j = JSON.parse(b.toString('utf8', 20, 20 + b.readUInt32LE(12)));
const names = new Set(j.extensions.VRM.humanoid.humanBones.map(b => b.bone));
for (const name of ['idle', 'walk', 'jog', 'sprint', 'jump', 'land']) {
  const a = data.clips[name],
    n = a.times.length;
  assert.ok(n > 2);
  assert.equal(a.hips.length, n * 3);
  assert.ok(a.hips.every(Number.isFinite));
  assert.ok(a.times.every((x, i) => i === 0 || x > a.times[i - 1]));
  assert.ok(Object.keys(a.rotations).length >= 50);
  for (const [bone, q] of Object.entries(a.rotations)) {
    assert.ok(names.has(bone));
    assert.equal(q.length, n * 4);
    for (let i = 0; i < q.length; i += 4) assert.ok(Math.abs(Math.hypot(...q.slice(i, i + 4)) - 1) < 1e-5);
    if (name !== 'land') assert.deepEqual(q.slice(0, 4), q.slice(-4));
  }
}
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
assert.ok(html.includes('touch-stick') && html.includes('touch-jump'));
assert.ok(!html.includes('type="file"'));
const grass = fs.readFileSync(new URL('../src/native/NativeGrass.js', import.meta.url), 'utf8');
assert.ok(
  grass.includes('this.size=.55;this.heightScale=.78') &&
    grass.includes('1.15*this.size*this.heightScale') &&
    grass.includes('Math.min(.082,this.spacing*.56)*this.size')
);
console.log(
  'Touch joystick math, speed blending, fixed avatar, six retargeted animation tracks, grass scaling: PASS'
);
// Exercise the actual pointer handlers with a non-primary sprint finger while
// the primary movement finger remains captured. No synthesized click required.
const { TouchControls } = await import('../src/controls/TouchControls.js');
const { CAMERA_DISTANCE, clampCameraDistance } = await import('../src/controls/input-math.js');
class MockElement {
  constructor() {
    this.handlers = {};
    this.style = {};
    this.attrs = {};
    this.captured = new Set();
    this.classList = { add() {}, remove() {} };
  }
  addEventListener(n, f) {
    (this.handlers[n] ??= []).push(f);
  }
  fire(n, e = {}) {
    for (const f of this.handlers[n] ?? [])
      f({ preventDefault() {}, pointerType: 'touch', button: 0, detail: 1, ...e });
  }
  setAttribute(n, v) {
    this.attrs[n] = v;
  }
  setPointerCapture(n) {
    this.captured.add(n);
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 100, height: 100 };
  }
}
const elements = Object.fromEntries(
  ['touch-controls', 'touch-stick', 'touch-knob', 'touch-run', 'touch-jump', 'touch-attack'].map(id => [
    id,
    new MockElement()
  ])
);
const oldDoc = globalThis.document,
  oldWin = globalThis.window;
const docEvents = new MockElement(),
  winEvents = new MockElement();
globalThis.document = {
  body: new MockElement(),
  getElementById: id => elements[id],
  addEventListener: (n, f) => docEvents.addEventListener(n, f)
};
globalThis.window = { addEventListener: (n, f) => winEvents.addEventListener(n, f) };
try {
  let attacks = 0;
  const canvas = new MockElement(),
    c = {
      look: { yaw: 0, pitch: 0 },
      distance: 5.5,
      requestAttack() {
        attacks++;
      }
    },
    t = new TouchControls(canvas, c, true);
  t.show();
  const stick = elements['touch-stick'],
    run = elements['touch-run'],
    jump = elements['touch-jump'],
    attack = elements['touch-attack'];
  stick.fire('pointerdown', { pointerId: 1, isPrimary: true, clientX: 50, clientY: 0 });
  assert.equal(t.axes.y, 1);
  run.fire('pointerdown', { pointerId: 2, isPrimary: false });
  assert.equal(t.sprint, true);
  assert.equal(t.stickId, 1);
  assert.equal(t.axes.y, 1);
  run.fire('click', { pointerId: 2, isPrimary: false });
  assert.equal(t.sprint, true);
  run.fire('pointerup', { pointerId: 2 });
  run.fire('pointerdown', { pointerId: 3, isPrimary: false });
  assert.equal(t.sprint, false);
  assert.equal(t.axes.y, 1);
  run.fire('pointercancel', { pointerId: 3 });
  jump.fire('pointerdown', { pointerId: 4, isPrimary: false });
  assert.equal(t.jump, true);
  assert.equal(t.axes.y, 1);
  jump.fire('pointerup', { pointerId: 4 });
  assert.equal(t.jump, false);
  attack.fire('pointerdown', { pointerId: 5, isPrimary: false });
  attack.fire('click', { pointerId: 5, isPrimary: false });
  assert.equal(attacks, 1);
  assert.equal(t.axes.y, 1);
  stick.fire('pointerup', { pointerId: 1 });
  assert.equal(t.axes.y, 0);
  t.reset();
  assert.equal(t.sprint, false);
  assert.equal(run.attrs['aria-pressed'], 'false');
  // Two sequential taps are not a camera zoom gesture, but a real pinch is.
  for (let i = 0; i < 2; i++) {
    canvas.fire('pointerdown', { pointerId: 10 + i, clientX: 150, clientY: 180 });
    canvas.fire('pointerup', { pointerId: 10 + i });
  }
  assert.equal(c.distance, 5.5);
  assert.equal(t.looks.size, 0);
  canvas.fire('pointerdown', { pointerId: 20, clientX: 100, clientY: 100 });
  canvas.fire('pointerdown', { pointerId: 21, clientX: 200, clientY: 100 });
  canvas.fire('pointermove', { pointerId: 21, clientX: 225, clientY: 100 });
  assert.ok(Math.abs(c.distance - 4.4) < 1e-9);
  canvas.fire('pointerup', { pointerId: 20 });
  canvas.fire('pointerup', { pointerId: 21 });
  assert.equal(t.looks.size, 0);
  // Stuck stick: the finger's pointerup never arrives (iOS after a system gesture).
  stick.fire('pointerdown', { pointerId: 30, clientX: 50, clientY: 0 });
  assert.equal(t.axes.y, 1);
  // A new finger on the stick takes it over instead of being ignored.
  stick.fire('pointerdown', { pointerId: 31, clientX: 100, clientY: 50 });
  assert.equal(t.stickId, 31);
  assert.ok(t.axes.x > 0.9 && Math.abs(t.axes.y) < 1e-9);
  // The release is seen even when it lands on another element (capture lost).
  winEvents.fire('pointerup', { pointerId: 31 });
  assert.equal(t.stickId, null);
  assert.equal(t.axes.x, 0);
  // With no finger left on the screen, everything still marked as held is released.
  stick.fire('pointerdown', { pointerId: 40, clientX: 50, clientY: 0 });
  jump.fire('pointerdown', { pointerId: 41 });
  canvas.fire('pointerdown', { pointerId: 42, clientX: 1, clientY: 1 });
  run.fire('pointerdown', { pointerId: 43 });
  docEvents.fire('touchend', { touches: [{}] });
  assert.equal(t.stickId, 40, 'a finger is still down');
  docEvents.fire('touchcancel', { touches: [] });
  assert.ok(
    t.stickId === null && t.axes.y === 0 && !t.jump && t.looks.size === 0 && t.sprintPointer === null
  );
  assert.equal(t.sprint, true, 'the Sprint toggle stays on');
  console.log('Stuck stick: new touch takes over, lost releases recovered: PASS');
} finally {
  if (oldDoc === undefined) delete globalThis.document;
  else globalThis.document = oldDoc;
  if (oldWin === undefined) delete globalThis.window;
  else globalThis.window = oldWin;
}
assert.equal(clampCameraDistance(0), CAMERA_DISTANCE.min);
assert.equal(clampCameraDistance(20), CAMERA_DISTANCE.max);
assert.equal(clampCameraDistance(NaN), CAMERA_DISTANCE.default);
assert.equal(clampCameraDistance(8.2), 8.2);
console.log(
  'Actual touch pointer handlers: non-primary Sprint toggle during movement, no double toggle, jump and cancellation; camera bounds PASS'
);

const css = fs.readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
assert.match(css, /html,body\{[^}]*touch-action:pan-x pan-y/);
assert.match(css, /#world-canvas\{[^}]*touch-action:none/);
assert.match(css, /#settings-panel\{[^}]*touch-action:pan-x pan-y/);
assert.match(css, /#touch-actions button\{[^}]*touch-action:none/);
assert.match(html, /maximum-scale=1\.0, user-scalable=no/);
console.log(
  'Double tap leaves camera distance unchanged; two-finger camera pinch retained; page-level double-tap suppression CSS: PASS'
);
