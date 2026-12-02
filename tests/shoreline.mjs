import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BANK, bankMaterial, bankMaterialAt } from '../src/world/bank-material.js';
import { SHORE, shoreProfile, shoreBands, shoreWetness, waterComposite } from '../src/engine/shoreline.js';
import { referenceTerrain } from '../src/world/landmark-reference.js';
import { createLandmarks } from '../src/world/landmarks.js';
import { TERRAIN, WATER, WATER_LITE } from '../src/engine/environment-shaders.js';
import { HIERARCHICAL_CULL_SHADER } from '../src/native/grass-shaders.js';
import { TREE_CULL } from '../src/native/tree-shaders.js';
for (const lake of [false, true]) {
  const p = lake ? BANK.lake : BANK.sea;
  for (const slope of [0.005, 0.025, 0.08, 0.15, 0.4, 0.75, 1.2])
    for (const [x, z] of [
      [0, 0],
      [-3098, 2662],
      [149, 782]
    ]) {
      for (let d = 0; d <= p.core; d += 0.25) {
        const b = bankMaterial(-d * slope, slope, x, z, lake);
        assert.ok(b.sand > 0.99999);
        assert.equal(b.grass, 0);
        assert.equal(b.trees, 0);
      }
      const far = bankMaterial(-p.outer * 1.25 * Math.max(p.slopeFloor, slope), slope, x, z, lake);
      assert.equal(far.sand, 0);
      assert.equal(far.grass, 1);
      assert.equal(far.trees, 1);
      assert.equal(bankMaterial(p.submergedCore, slope, x, z, lake).sand, 1);
      assert.equal(bankMaterial(p.submergedOuter, slope, x, z, lake).sand, 0);
    }
  for (const d of [-10, -1, 0, 0.1, 1, 10])
    for (let a = 0; a < Math.PI * 2; a += 0.1) {
      const p = shoreProfile(d, 0.12, a, lake);
      assert.ok(Math.abs(p.runup) <= (lake ? SHORE.lake : SHORE.sea).runup + 0.000001);
      assert.ok(Number.isFinite(p.distance));
    }
}
// Check actual lake contour on 144 evenly distributed radial profiles per preset.
// Also check the waterline facing the exact spawn (rather than the nominal radius).
for (const N of [2048, 4096]) {
  const w = referenceTerrain(N),
    l = w.lake,
    p = createLandmarks(w, { layoutWorld: referenceTerrain() }).spawn;
  const dirs = Array.from({ length: 144 }, (_, i) => (i * Math.PI) / 72);
  dirs.push(Math.atan2(p.z - l.z, p.x - l.x));
  let total = 0;
  for (const a of dirs) {
    const c = Math.cos(a),
      s = Math.sin(a);
    let lo = 0,
      hi = l.radius * 1.3;
    assert.ok(w.heightAt(l.x + hi * c, l.z + hi * s) > l.level);
    for (let j = 0; j < 25; j++) {
      const t = (lo + hi) / 2;
      if (w.heightAt(l.x + t * c, l.z + t * s) < l.level) lo = t;
      else hi = t;
    }
    for (let d = 0; d <= 5; d += 0.5) {
      const x = l.x + (hi + d) * c,
        z = l.z + (hi + d) * s,
        b = bankMaterialAt(w, x, z);
      assert.ok(b.sand > 0.995, `lake ${N} at ${a} rad, ${d} m: ${b.sand}`);
      assert.equal(b.grass, 0);
      assert.equal(b.trees, 0);
      total++;
    }
  }
  console.log(
    `Actual ${N}² lake: ${dirs.length} radial waterlines, ${total} dry-bank samples through 5 m: fully mineral, no grass/trees`
  );
  // Face the lake from spawn, then sample along the shore either side.
  const forward = [-Math.sin(p.yaw), -Math.cos(p.yaw)],
    right = [forward[1], -forward[0]];
  for (let side = -25; side <= 25; side += 2.5) {
    let hit = false;
    for (let t = -8; t <= 70; t += 0.25) {
      const x = p.x + side * right[0] + t * forward[0],
        z = p.z + side * right[1] + t * forward[1];
      if (w.heightAt(x, z) <= l.level) {
        for (let d = 0.25; d <= 3; d += 0.25) {
          const b = bankMaterialAt(w, x - d * forward[0], z - d * forward[1]);
          assert.ok(b.sand > 0.99);
          assert.equal(b.grass, 0);
        }
        hit = true;
        break;
      }
    }
    assert.ok(hit);
  }
}
for (const s of [TERRAIN, HIERARCHICAL_CULL_SHADER, TREE_CULL]) assert.match(s, /fn bankSandWeight\(/);
assert.match(TERRAIN, /let beach=bankSandWeight\(xz,bankDepth,gradient,lakeBank\)/);
assert.match(TERRAIN, /bankDepthAt\(xz,surface.x\)/);
assert.match(HIERARCHICAL_CULL_SHADER, /\*bankGrassKeep\(sand\)/);
assert.match(TREE_CULL, /\*bankTreeKeep\(sand\)/);
for (const s of [WATER, WATER_LITE]) {
  assert.match(s, /opticalTransmission\(depth/);
  assert.match(s, /shoreFoam\(/);
  assert.match(s, /shoreCoverage\(depth\)/);
  assert.match(s, /compositeWater\(/);
}
assert.ok(fs.existsSync('public/textures/water/foam-lace.png'));
const c = waterComposite({
  body: [0.1, 0.2, 0.3],
  refl: [0.4, 0.5, 0.6],
  spec: [0, 0, 0],
  fr: 0.02,
  transmission: 0.98,
  foam: 0,
  foamColor: [1, 1, 1]
});
assert.ok(Math.abs(c[3] - 0.02) < 1e-8);
assert.ok(Math.abs(c[0] - 0.008) < 1e-8);
console.log('Shared beach profile, dry strip, shallow transmission, foam and shader integration: PASS');

// A crest advances landward as time increases, with a trailing film after it.
for (const lake of [false, true]) {
  const p = lake ? SHORE.lake : SHORE.sea;
  const d = p.foamWidth * 0.25,
    phase = -d * p.waveNumber,
    dt = 0.2;
  assert.ok(shoreBands(d, phase, lake).crest > 0.999);
  assert.ok(shoreBands(d - (dt * p.rate) / p.waveNumber, phase + dt * p.rate, lake).crest > 0.999);
  assert.ok(shoreBands(d, phase + 0.7, lake).trail > shoreBands(d, phase - 0.7, lake).trail);
  assert.equal(shoreBands(p.foamWidth * 2, 0, lake).band, 0);
  assert.ok(shoreWetness(-p.runup * 0.5, 0.92, lake) > shoreWetness(-p.runup * 0.5, Math.PI, lake));
  assert.ok(shoreWetness(-2, 0, lake) < 0.001);
  for (let d = -1; d < 12; d += 0.11)
    for (let t = 0; t < 7; t += 0.13)
      for (const pixel of [0, 0.05, 0.2, 0.8, 2]) {
        const b = shoreBands(d, t, lake, pixel),
          w = shoreWetness(d, t, lake);
        assert.ok(Number.isFinite(b.band) && b.band >= 0 && b.band <= 1);
        assert.ok(w >= 0 && w <= 1);
      }
}
for (const s of [WATER, WATER_LITE]) {
  assert.match(s, /bankPhase=shorePhase/);
  assert.match(s, /bankRipples\(meanDepth,bed.yz,lake,pixel,bankPhase\)/);
  assert.match(s, /let trail=smoothstep/);
  assert.equal([...s.matchAll(/textureSampleLevel\(shoreFoamTex/g)].length, s === WATER ? 3 : 2);
}
assert.match(TERRAIN, /shoreWetness\(bankDepth,phase,lakeBank\)/);
assert.match(TERRAIN, /sandMaterial\(xz,bankPixel,wet.x,1.0,normal,sandView\)/);
console.log(
  'Advancing crests, retreat film, damp margin, distant filtering and two shoreline foam texture reads plus offshore lace: PASS'
);

// A crest must survive dark texture texels and the lowest resolution preset.
for (const lake of [false, true]) {
  const p = lake ? SHORE.lake : SHORE.sea;
  const d = p.foamWidth * 0.25;
  const worst = [0, 0, 0];
  for (const phase of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
    assert.ok(shoreBands(0, phase, lake, 0.05, worst, worst).band >= 0.6);
    assert.ok(shoreBands(0, phase, lake, 2, worst, worst).band >= 0.59);
  }
  // The waterline moves, but the travelling crest uses the mean shoreline.
  const phase = -d * p.waveNumber + 0.34;
  const crest = shoreBands(d, phase, lake, 0.05, worst, worst, d);
  assert.ok(crest.band >= 0.69);
  assert.equal(crest.crest, shoreBands(d + 0.2, phase, lake, 0.05, worst, worst, d).crest);
  const sample = waterComposite({
    body: [0.1, 0.3, 0.4],
    refl: [0.3, 0.5, 0.7],
    spec: [0, 0, 0],
    fr: 0.04,
    transmission: 0.9,
    foam: crest.band,
    foamColor: [1.18, 1.21, 1.16]
  });
  assert.ok(sample[3] > 0.72);
  assert.ok(sample[0] > 0.8);
}
for (const code of [WATER, WATER_LITE]) {
  assert.match(code, /fn whiteFoam\(/);
  assert.match(code, /let dense=max\(rim,head/);
  assert.match(code, /shoreDistance\(meanDepth,length\(bed.yz\),lake\),bankPhase/);
  assert.match(code, /bankProxy\(depth,lake\)/);
  assert.match(code, /bankVisualDepth\(p.xz,meanDepth,bed.yz,p.y-bed.x,lake\)/);
}
console.log(
  'Dense white foam survives dark texture, distant rim, premultiplied white coverage and mean-shore wave phase: PASS'
);
