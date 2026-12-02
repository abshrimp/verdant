import assert from 'node:assert/strict';
import fs from 'node:fs';
import { referenceTerrain } from '../src/world/landmark-reference.js';
import { bankMaterial } from '../src/world/bank-material.js';
import { createStarCatalog, starWeight, starRasterWidth, STAR_COUNT } from '../src/engine/star-field.js';
import { TERRAIN, WATER, WATER_LITE, SKY, STARS } from '../src/engine/environment-shaders.js';
import { HIERARCHICAL_CULL_SHADER } from '../src/native/grass-shaders.js';
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
for (const res of [2048, 4096]) {
  const world = referenceTerrain(res),
    e = world.size / res,
    L = world.lake;
  const h = (x, z) => world.heightAt(x, z);
  const old = (x, z) => [
    (h(x + 0.0001, z) - h(x - 0.0001, z)) / 0.0002,
    (h(x, z + 0.0001) - h(x, z - 0.0001)) / 0.0002
  ];
  const gradient = (x, z) => [(h(x + e, z) - h(x - e, z)) / (2 * e), (h(x, z + e) - h(x, z - e)) / (2 * e)];
  let oldMax = 0,
    newMax = 0,
    maskJump = 0,
    oldMaskJump = 0,
    n = 0;
  for (let j = -160; j <= 160; j++) {
    let z = L.z + j * e * 0.9,
      lo = L.x,
      hi = L.x + L.radius * 1.5;
    if (h(lo, z) > L.level || h(hi, z) < L.level) continue;
    for (let k = 0; k < 30; k++) {
      const mid = (lo + hi) / 2;
      if (h(mid, z) < L.level) lo = mid;
      else hi = mid;
    }
    const edge = (lo + hi) / 2;
    for (let i = -3; i < 8; i++) {
      const x = (Math.floor((edge / world.size + 0.5) * res - 0.5) + i + 0.5) * e - world.size / 2;
      const a = x - 0.001,
        b = x + 0.001;
      const ga = gradient(a, z),
        gb = gradient(b, z),
        oa = old(a, z),
        ob = old(b, z);
      oldMax = Math.max(oldMax, dist(oa, ob));
      newMax = Math.max(newMax, dist(ga, gb));
      const sand = (x, g) => bankMaterial(L.level - h(x, z), Math.hypot(...g), x, z, true).sand;
      maskJump = Math.max(maskJump, Math.abs(sand(a, ga) - sand(b, gb)));
      oldMaskJump = Math.max(oldMaskJump, Math.abs(sand(a, oa) - sand(b, ob)));
      n++;
    }
  }
  assert.ok(n > 100);
  assert.ok(newMax < 0.002);
  assert.ok(maskJump < 0.004);
  console.log(
    `${res}² actual lake: ${n} cell-edge pairs; slope jump ${oldMax.toFixed(5)} → ${newMax.toFixed(5)}; sand jump ${oldMaskJump.toFixed(5)} → ${maskJump.toFixed(5)}`
  );
}
assert.match(TERRAIN, /return worldSurface\(xz\)/);
assert.match(TERRAIN, /let shadow=sampleWorld\(shadows,xz\)/);
assert.match(TERRAIN, /textureSampleLevel\(grassAtlas/);
assert.match(TERRAIN, /let pathBlend=mineralEdge\(landmark.r,xz\)/);
assert.match(HIERARCHICAL_CULL_SHADER, /mineralEdge\(feature.r,root.xz\)/);
assert.match(HIERARCHICAL_CULL_SHADER, /length\(worldSurface\(xz\).yz\)/);
for (const code of [WATER, WATER_LITE]) {
  assert.match(code, /let depth=bankVisualDepth/);
  assert.match(code, /bankProxy\(depth,lake\)/);
}
const catalog = createStarCatalog();
assert.equal(catalog.length, STAR_COUNT * 8);
assert.deepEqual(catalog, createStarCatalog());
let large = 0,
  bright = 0;
for (let i = 0; i < catalog.length; i += 8) {
  assert.ok(Math.abs(Math.hypot(...catalog.subarray(i, i + 3)) - 1) < 1e-6);
  assert.ok(catalog[i + 3] >= 0.05779 && catalog[i + 3] < 1.436);
  assert.ok(catalog[i + 7] >= 0.91999 && catalog[i + 7] <= 1.721);
  if (catalog[i + 7] > 1.45) large++;
  if (catalog[i + 3] > 1.0) bright++;
}
assert.ok(large < STAR_COUNT * 0.05);
assert.ok(bright < STAR_COUNT * 0.05);
for (const scale of [0.45, 0.75, 1, 1.5, 2, 3]) {
  const w = starRasterWidth(0.92, scale);
  assert.ok(w >= 1.15);
  assert.ok(starWeight(0.5, 0.5, w) > 0.34);
  assert.equal(starWeight(0, 0, w), 1);
  assert.ok(Math.abs(starWeight(w * 0.5, 0, w) - 0.5) < 0.002);
  assert.equal(starWeight(w * 1.5, 0, w), 0);
}
assert.doesNotMatch(SKY, /brightStars/);
assert.match(STARS, /starWeight\(v.offset,v.fwhm\)/);
assert.match(fs.readFileSync('src/engine/Environment.js', 'utf8'), /if\(this.showStars\)/);
console.log(
  `Star geometry: ${STAR_COUNT} stable unit directions; ${large} rare wider cores, ${bright} bright stars; display-scaled circular PSF: PASS`
);
