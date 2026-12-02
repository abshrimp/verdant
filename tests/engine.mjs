import { readAvatar } from './avatar-file.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Vec3, Camera, trs, mul, transform, perspectiveReverse } from '../src/engine/math.js';
import { World } from '../src/world/World.js';
import { selectTerrain, terrainMesh } from '../src/engine/terrain-lod.js';
import { parseGLB, readAccessor, AvatarRig } from '../src/engine/vrm.js';
import { encodeTreePack, decodeTreePack } from '../src/native/tree-pack.js';
const cam = new Camera();
cam.position.set(10, 4, 8);
cam.lookAt(new Vec3(2, 1, 0));
const vp = cam.matrix();
const clip = (m, p) => [0, 1, 2, 3].map(i => m[i] * p.x + m[i + 4] * p.y + m[i + 8] * p.z + m[i + 12]);
const near = clip(vp, cam.position.clone().addScaledVector(cam.forward, 0.1)),
  far = clip(vp, cam.position.clone().addScaledVector(cam.forward, 300000));
assert.ok(Math.abs(near[2] / near[3] - 1) < 0.0001);
assert.ok(Math.abs(far[2] / far[3]) < 0.00001);
assert.ok(Math.abs(near[0] / near[3]) < 0.0001);
assert.ok(Math.abs(near[1] / near[3]) < 0.0001);
const rot = trs([2, 3, 4], [0, Math.SQRT1_2, 0, Math.SQRT1_2]);
const xyz = transform(mul(rot, trs([0, 0, 1])), [0, 0, 0]);
assert.ok(Math.hypot(xyz[0] - 3, xyz[1] - 3, xyz[2] - 4) < 1e-5);
const world = new World(new Float32Array(128 ** 2).fill(10), new Float32Array(128 ** 2), 20, 128);
assert.equal(world.heightAt(-500, 500), 10);
assert.equal(world.rangeOf(-8192, -8192, 128, {}).min, 8);
const patches = selectTerrain(world, new Vec3(0, 20, 0), null);
let total = 0;
for (let i = 0; i < patches.length; i += 4) total += patches[i + 2] ** 2;
assert.equal(total, world.size ** 2);
const mesh = terrainMesh();
assert.equal(mesh.vertices.length, 17 ** 2 * 2);
assert.equal(mesh.indices.length, 16 ** 2 * 6);
assert.ok(mesh.indices.every(i => i < 17 ** 2));
const bytes = readAvatar();
const glb = parseGLB(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const anim = JSON.parse(
  fs.readFileSync(new URL('../public/animations/avatar.json', import.meta.url), 'utf8')
);
const rig = new AvatarRig(glb, anim);
assert.equal(rig.palettes.length, 3);
assert.ok(rig.scale > 1 && rig.scale < 1.2);
for (let n = 0; n < 120; n++) {
  rig.update(1 / 60, n < 30 ? 0 : n < 90 ? 3.4 : 5.8, n < 90 || n > 105);
  assert.ok(rig.palettes.every(p => p.every(Number.isFinite)));
  assert.ok(Math.abs(Object.values(rig.weights).reduce((a, b) => a + b, 0) - 1) < 1e-6);
}
for (const n of glb.json.nodes) {
  if (n.mesh === undefined) continue;
  for (const p of glb.json.meshes[n.mesh].primitives) {
    const count = glb.json.accessors[p.attributes.POSITION].count;
    assert.ok(readAccessor(glb, p.indices).every(i => i < count));
    assert.ok(readAccessor(glb, p.attributes.JOINTS_0).every(i => i < rig.skinData[n.skin].joints.length));
  }
}
// Round-trip exact geometry including all three cuts and unsigned indices.
const p = {
  pos: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]),
  nrm: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
  uv: new Float32Array([0, 0, 1, 0, 0, 1]),
  idx: new Uint32Array([0, 1, 2])
};
const model = { full: { bark: p, leaves: p }, mid: { bark: p, leaves: p }, bake: { bark: p, leaves: p } };
const pack = encodeTreePack(Array(6).fill(model));
assert.deepEqual(decodeTreePack(pack)[2].bake.leaves, p);
assert.throws(() => decodeTreePack(pack.slice(0, -4)));
// Runtime renderer, controls, terrain, avatar have no Three imports.
for (const dir of ['engine', 'controls', 'world'])
  for (const file of fs.readdirSync(new URL('../src/' + dir + '/', import.meta.url))) {
    if (!file.endsWith('.js')) continue;
    assert.doesNotMatch(
      fs.readFileSync(new URL('../src/' + dir + '/' + file, import.meta.url), 'utf8'),
      /from\s+['"]three(?:\/|['"])/
    );
  }
console.log(
  'Native camera/reverse-Z, CDLOD coverage, VRM parser, animated skin palettes, tree asset pack: PASS'
);
