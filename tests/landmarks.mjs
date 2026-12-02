import assert from 'node:assert/strict';
import fs from 'node:fs';
import { World } from '../src/world/World.js';
import { createLandmarks, blocksAt, supportAt, resolveLandmarkMove } from '../src/world/landmarks.js';
import { decodeRock, buildLandmarkMeshes, LANDMARK_STRIDE } from '../src/engine/landmark-mesh.js';
import { TERRAIN } from '../src/engine/environment-shaders.js';
import { HIERARCHICAL_CULL_SHADER } from '../src/native/grass-shaders.js';
import { TREE_CULL } from '../src/native/tree-shaders.js';
const w = new World(new Float32Array(128 ** 2).fill(28), new Float32Array(128 ** 2).fill(0.4), 20, 128);
const f = createLandmarks(w);
const g = createLandmarks(w);
assert.equal(f.sites.length, 2);
assert.deepEqual(f.sites, g.sites);
assert.deepEqual(f.objects, g.objects);
assert.deepEqual(f.mask.pixels, g.mask.pixels);
assert.ok(f.objects.filter(o => o.kind === 'rock').length >= 10);
assert.equal(f.objects.filter(o => o.kind === 'arch').length, 11);
assert.ok(f.objects.some(o => o.kind === 'column'));
const read = (x, z) => {
  const m = f.mask,
    i = Math.floor(((x - m.minX) * m.resolution) / m.size),
    j = Math.floor(((z - m.minZ) * m.resolution) / m.size);
  assert.ok(i >= 0 && i < m.resolution && j >= 0 && j < m.resolution);
  return m.pixels.subarray((j * m.resolution + i) * 4, (j * m.resolution + i) * 4 + 4);
};
for (const path of f.routes)
  for (const p of path) {
    const [sand, trees, grass] = read(p.x, p.z);
    assert.ok(sand > 215);
    assert.ok(trees >= 250);
    assert.ok(grass > 215);
  }
const s = f.sites[0],
  c = Math.cos(s.yaw),
  sn = Math.sin(s.yaw);
const at = (x, z) => [s.x + x * c - z * sn, s.z + x * sn + z * c];
assert.ok(!blocksAt(f.collision, ...at(0, -9), 28));
assert.ok(blocksAt(f.collision, ...at(2.05, -9), 28));
const [x, z] = at(2.05, -9),
  [a, b] = at(1.2, -9);
assert.deepEqual(resolveLandmarkMove(f.collision, a, b, x, z, 28), [a, b]);
const col = [{ x: 0, z: 0, y: 0, top: 1, hx: 1, hz: 1, yaw: 0, rock: false }];
assert.ok(blocksAt(col, 0, 0, 0));
assert.ok(!blocksAt(col, 0, 0, 1.1));
assert.equal(supportAt(col, 0, 0, 1.1, 0), 1);
const raw = fs.readFileSync(new URL('../public/models/landmarks/rock.glb', import.meta.url)),
  source = decodeRock(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
assert.equal(source.p.length, 1104 * 3);
assert.equal(source.indices.length, 5268);
assert.equal(source.mime, 'image/webp');
assert.ok(source.image.length > 0);
const meshes = buildLandmarkMeshes(f.objects, source);
let tris = 0;
for (const m of meshes) {
  assert.ok(m.vertices.every(Number.isFinite));
  assert.ok(m.indices.every(i => i < m.vertices.length / LANDMARK_STRIDE));
  assert.ok(m.indices.length % 3 === 0);
  for (let i = 0; i < m.vertices.length; i += LANDMARK_STRIDE) {
    assert.ok(Math.abs(Math.hypot(...m.vertices.subarray(i + 3, i + 6)) - 1) < 1e-4);
    for (let j = 0; j < 3; j++)
      assert.ok(m.vertices[i + j] >= m.bounds[j] - 0.002 && m.vertices[i + j] <= m.bounds[j + 3] + 0.002);
  }
  tris += m.indices.length / 3;
}
assert.ok(TERRAIN.includes('let landmark=featureAt(xz)'));
assert.ok(HIERARCHICAL_CULL_SHADER.includes('let feature=featureAt(root.xz)'));
assert.ok(TREE_CULL.includes('featureAt(xz).g'));
console.log(
  `Landmarks: ${f.sites.length} sites, ${f.routes.length} roads, ${f.objects.length} pieces (${f.objects.filter(o => o.kind === 'rock').length} rocks), ${meshes.length} chunks, ${tris} triangles; mask, collision, asset, determinism PASS`
);
// The original terrain generator sampled at the actual mobile/desktop texel sizes.
// Both presets use the same landmark layout; bases still follow the local terrain.
const { referenceTerrain } = await import('../src/world/landmark-reference.js');
const reference = referenceTerrain();
let canonical = null;
for (const N of [2048, 4096]) {
  const real = referenceTerrain(N),
    layout = createLandmarks(real, { layoutWorld: reference });
  assert.equal(layout.sites.length, 2);
  assert.equal(layout.routes.length, 2);
  const coords = layout.objects.map(o => [o.kind, o.x, o.z, o.sx, o.sz, o.yaw]);
  if (canonical) assert.deepEqual(coords, canonical);
  canonical = coords;
  for (const route of layout.routes)
    for (let i = 0; i < route.length; i++) {
      const p = route[i],
        y = real.heightAt(p.x, p.z);
      assert.ok(
        y > real.lake.level + 1.5 || Math.hypot(p.x - real.lake.x, p.z - real.lake.z) > real.lake.radius * 1.6
      );
      assert.ok(!blocksAt(layout.collision, p.x, p.z, y));
      if (i) {
        const a = route[i - 1];
        for (let t = 0.1; t < 1; t += 0.1) {
          const x = a.x + (p.x - a.x) * t,
            z = a.z + (p.z - a.z) * t;
          assert.ok(!blocksAt(layout.collision, x, z, real.heightAt(x, z)));
        }
      }
    }
  const ruin = layout.sites[0],
    x = ruin.x + Math.sin(ruin.yaw) * 14,
    z = ruin.z - Math.cos(ruin.yaw) * 14;
  assert.ok(!blocksAt(layout.collision, x, z, real.heightAt(x, z)));
  console.log(`Actual island ${N}²: same landmarks, dry and traversable trail, approach spawn PASS`);
}
// The actual shoreline, not the nominal lake radius, determines spawn.
for (const N of [2048, 4096]) {
  const real = referenceTerrain(N),
    layout = createLandmarks(real, { layoutWorld: reference }),
    p = layout.spawn;
  const h = real.heightAt(p.x, p.z);
  assert.ok(h > real.lake.level + 1 && h < real.lake.level + 4);
  assert.ok(!blocksAt(layout.collision, p.x, p.z, h));
  let shore = Infinity;
  for (let t = 0; t < 60; t++) {
    const x = p.x - Math.sin(p.yaw) * t,
      z = p.z - Math.cos(p.yaw) * t;
    if (real.heightAt(x, z) < real.lake.level) {
      shore = t;
      break;
    }
  }
  assert.ok(shore >= 5 && shore <= 25, 'camera faces the actual waterline');
  console.log(
    `Shore spawn ${N}²: ${shore} m to water, ${(h - real.lake.level).toFixed(2)} m above lake, dry and collision-free`
  );
}
// All carved stone triangles have nondegenerate UVs; normals remain finite.
let stoneTris = 0;
for (const m of meshes) {
  for (let k = 0; k < m.indices.length; k += 3) {
    const verts = [0, 1, 2].map(i => m.indices[k + i] * LANDMARK_STRIDE);
    if (m.vertices[verts[0] + 9] !== 0) continue;
    const [a, b, c] = verts.map(i => m.vertices.subarray(i + 6, i + 8));
    const det = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    assert.ok(Math.abs(det) > 1e-8, 'stone triangle must have usable UV derivatives');
    stoneTris++;
  }
}
assert.ok(stoneTris > 1000);
assert.ok(fs.existsSync('public/textures/stone/weathered-stone.jpg'));
assert.ok(fs.existsSync('public/textures/stone/weathered-stone-normal-ao.png'));
const { LANDMARK } = await import('../src/engine/landmark-shader.js');
assert.match(LANDMARK, /textureSampleGrad\(stoneNormalAO/);
assert.match(LANDMARK, /cavity=packed\.b/);
console.log(
  `Stone: ${stoneTris} UV-mapped triangles, material assets, explicit gradients and cavity channel PASS`
);

// Footsteps on the sandy paths and ruin floors use the sand sound, as painted.
{
  const { landmarkSandAt } = await import('../src/world/landmark-mask.js');
  const { footstepSurface } = await import('../src/ui/footsteps.js');
  const route = f.routes.find(r => r.length > 3);
  let onPath = 0,
    samples = 0;
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1],
      b = route[i];
    for (const t of [0.25, 0.5, 0.75]) {
      const x = a.x + (b.x - a.x) * t,
        z = a.z + (b.z - a.z) * t;
      samples++;
      if (footstepSurface(0, landmarkSandAt(f, x, z) * 1.4) === 'stepSand') onPath++;
    }
  }
  assert.ok(onPath / samples > 0.95, `path centre sounds like sand ${onPath}/${samples}`);
  for (const site of f.sites)
    assert.equal(footstepSurface(0, landmarkSandAt(f, site.x + 2, site.z + 1) * 1.4), 'stepSand', site.name);
  assert.equal(landmarkSandAt(f, f.mask.minX - 50, f.mask.minZ - 50), 0, 'outside the mask');
  console.log(`Footsteps: sand on paths (${onPath}/${samples}) and ruin floors: PASS`);
}
