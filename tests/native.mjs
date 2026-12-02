import { readAvatar } from './avatar-file.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { frustumPlanes, boxVisible, boxDistance } from '../src/native/frustum.js';
import {
  DRAW_COUNT,
  DRAW_SLOTS,
  SLOT_COUNT,
  BASES,
  CAPS,
  VISIBLE_COUNT,
  TREE_CULL,
  TREE_FINALIZE
} from '../src/native/tree-shaders.js';
import {
  COMPACT_GRASS_SHADER,
  HIERARCHICAL_CULL_SHADER,
  TILE_CULL_SHADER,
  RESET_SHADER
} from '../src/native/grass-shaders.js';
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const planes = frustumPlanes(I);
assert.ok(boxVisible(planes, -0.2, -0.2, 0.1, 0.2, 0.2, 0.8));
assert.ok(!boxVisible(planes, -0.2, -0.2, -1, 0.2, 0.2, -0.1));
assert.ok(!boxVisible(planes, 2, 0, 0.1, 3, 1, 0.9));
assert.equal(boxDistance({ x: 2, y: 0, z: 0 }, 0, 0, 0, 1, 1, 1), 1);
assert.equal(DRAW_COUNT, 30);
assert.equal(SLOT_COUNT, 18);
assert.equal(DRAW_SLOTS.length, DRAW_COUNT);
for (let i = 0; i < SLOT_COUNT; i++) {
  assert.ok(BASES[i] + CAPS[i] <= VISIBLE_COUNT);
  if (i) assert.equal(BASES[i], BASES[i - 1] + CAPS[i - 1]);
}
for (let i = 0; i < 6; i++)
  assert.deepEqual(DRAW_SLOTS.slice(i * 5, i * 5 + 5), [i * 3, i * 3, i * 3 + 1, i * 3 + 1, i * 3 + 2]);
assert.match(TREE_CULL, /if\(index<caps\[slot\]\)/);
assert.match(TREE_FINALIZE, /min\(atomicLoad/);
assert.match(RESET_SHADER, /vertexCount = 3u/);
assert.match(COMPACT_GRASS_SHADER, /makeGrassVertex\(visibleCandidates\[instanceId\]/);
assert.match(TILE_CULL_SHADER, /visibleTiles\[index\]/);
assert.match(HIERARCHICAL_CULL_SHADER, /visibleCandidates\[compactedIndex\]/);
// WGSL disallows mixing multiplication with bitwise XOR without explicit parentheses.
for (const shader of [COMPACT_GRASS_SHADER, TILE_CULL_SHADER, HIERARCHICAL_CULL_SHADER])
  assert.ok(
    shader.includes('hashU32((bitcast<u32>(cell.x) * 0x9e3779b9u) ^ (bitcast<u32>(cell.y) * 0x85ebca6bu))')
  );
const src = fs.readFileSync(new URL('../src/native/nanite/trees.ts', import.meta.url), 'utf8');
for (const [preset, seed] of [
  ['Oak Large', 1234],
  ['Oak Medium', 77],
  ['Ash Large', 4242],
  ['Aspen Medium', 9001],
  ['Pine Large', 31337],
  ['Pine Medium', 555]
])
  assert.ok(src.includes(`preset: '${preset}', seed: ${seed}`));
const vrm = readAvatar();
assert.equal(vrm.toString('ascii', 0, 4), 'glTF');
assert.equal(vrm.readUInt32LE(8), vrm.length);
const j = JSON.parse(vrm.toString('utf8', 20, 20 + vrm.readUInt32LE(12)));
assert.ok(j.extensions.VRM.humanoid.humanBones.length > 20);
console.log(
  'Native frustum, tree draw-slot/capacity invariants, Inkwell indirect structure, six exact tree presets, VRM structure: PASS'
);
