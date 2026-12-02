import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  MAX_WADE_DEPTH,
  waterLevelAt,
  waterDepthAt,
  wadeSpeed,
  restrictWading,
  FootRipples
} from '../src/engine/wading.js';
import { referenceTerrain } from '../src/world/landmark-reference.js';
import { Vec3, Camera } from '../src/engine/math.js';
import { ExplorerControls } from '../src/controls/ExplorerControls.js';
import {
  WATER,
  WATER_LITE,
  PRESENT,
  BLOOM_EXTRACT,
  BLOOM_WIDE,
  TERRAIN
} from '../src/engine/environment-shaders.js';
import { OCEAN_N, OCEAN_CASCADES, FOAM_N, OCEAN_FOAM } from '../src/engine/ocean-sim.js';
const flat = { lake: { x: 100, z: 100, radius: 10, level: 15 }, heightAt: (x, z) => -x * 0.2 };
assert.equal(waterLevelAt(flat, 0, 0), 0);
assert.equal(waterLevelAt(flat, 100, 100), 15);
assert.equal(waterDepthAt(flat, 2, 0), 0.4);
assert.equal(wadeSpeed(0), 1);
assert.ok(wadeSpeed(0.4) > wadeSpeed(0.8));
assert.ok(wadeSpeed(100) > 0.3);
const hit = restrictWading(flat, -1, 0, 15, 0);
assert.ok(waterDepthAt(flat, ...hit) <= MAX_WADE_DEPTH + 1e-6);
assert.ok(Math.abs(hit[0] - MAX_WADE_DEPTH / 0.2) < 0.001);
assert.deepEqual(restrictWading(flat, hit[0], 0, 0, 0), [0, 0]);
const w = referenceTerrain();
const L = w.lake;
for (let i = 0; i < 32; i++) {
  const a = (i * Math.PI) / 16,
    c = Math.cos(a),
    s = Math.sin(a);
  const dry = [L.x + c * L.radius * 1.4, L.z + s * L.radius * 1.4],
    wet = [L.x + c * L.radius * 0.5, L.z + s * L.radius * 0.5];
  const pos = restrictWading(w, ...dry, ...wet);
  assert.ok(waterDepthAt(w, ...pos) <= MAX_WADE_DEPTH + 1e-6);
  assert.ok(waterDepthAt(w, ...pos) > MAX_WADE_DEPTH - 0.01);
}
const r = new FootRipples();
r.update(0.1, new Vec3(1, -0.4, 2), 0, 0.5, 0.4, true, 0);
assert.equal(r.events.length, 1);
assert.ok(r.pack()[2] < 0.1);
r.update(3, new Vec3(), 0, 0, 0, true, 0);
assert.equal(r.events.length, 0);
assert.equal(r.pack()[2], 99);
// Run the actual movement controller, not only the depth helper.
class Dom {
  addEventListener() {}
  getElementById() {
    return null;
  }
  requestPointerLock() {}
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 100, height: 100 };
  }
}
const previous = [globalThis.document, globalThis.window, globalThis.matchMedia];
globalThis.document = new Dom();
globalThis.window = new Dom();
globalThis.matchMedia = () => ({ matches: false });
try {
  const c = new ExplorerControls(new Camera(), new Dom(), flat);
  c.spawn(-2, 0, -Math.PI / 2);
  c.look.keys.add('KeyW');
  for (let i = 0; i < 600; i++) c.update(1 / 60);
  assert.ok(Math.abs(c.position.y - flat.heightAt(c.position.x, c.position.z)) < 1e-7);
  assert.ok(c.position.y < -0.7);
  assert.ok(c.position.y >= -MAX_WADE_DEPTH - 0.001);
  assert.ok(c.camera.position.y >= 0.3);
  c.look.keys.clear();
  c.look.keys.add('KeyS');
  for (let i = 0; i < 180; i++) c.update(1 / 60);
  assert.ok(c.position.y > 0);
} finally {
  [globalThis.document, globalThis.window, globalThis.matchMedia] = previous;
}
assert.equal(OCEAN_N, 64);
assert.equal(OCEAN_CASCADES, 2);
assert.equal(FOAM_N, 128);
assert.equal(2 * FOAM_N ** 2 * 4, 131072);
assert.match(OCEAN_FOAM, /textureSampleLevel\(previous/);
assert.match(OCEAN_FOAM, /exp\(-dt/);
for (const s of [WATER, WATER_LITE]) {
  assert.match(s, /texture_depth_2d/);
  assert.match(s, /opticalTransmission\(/);
  assert.match(s, /footWave\(xz,level,pixel\)/);
}
assert.match(TERRAIN, /sandTex/);
assert.match(TERRAIN, /let rough=mix\(.86,.28,wet\)/);
assert.ok(fs.existsSync('public/textures/sand/sand-packed.png'));
for (const s of [PRESENT, BLOOM_EXTRACT, BLOOM_WIDE]) assert.match(s, /@fragment/);
console.log(
  'Wading: sea/lake levels, swept boundary, 32 actual lake contours, feet/camera, return to land, speed and ripple life; resource limits and depth/bloom integration PASS'
);
