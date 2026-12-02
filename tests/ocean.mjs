import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  OCEAN_N as N,
  OCEAN_CASCADES as C,
  OCEAN_LOGN as LOGN,
  OCEAN_PATCHES,
  OCEAN_INIT,
  OCEAN_EVOLVE,
  OCEAN_ROWS,
  OCEAN_COLS,
  OCEAN_MIPS,
  OceanClock,
  oceanUniform
} from '../src/engine/ocean-sim.js';
import { oceanMesh } from '../src/engine/Ocean.js';
import { WATER, WATER_LITE } from '../src/engine/environment-shaders.js';
assert.equal(N, 2 ** LOGN);
assert.equal(C, 2);
assert.equal(N * N * C, 8192);
assert.equal((6 * 256 ** 2) / (N * N * C), 48);
const bytes =
  5 * N * N * C * 16 +
  3 * 8 * C * Array.from({ length: LOGN + 1 }, (_, i) => (N >> i) ** 2).reduce((a, b) => a + b, 0);
assert.ok(bytes < 1024 ** 2);
const u = oceanUniform(241.5);
assert.equal(u.byteLength, 112);
assert.equal(u[24], 1.5);
assert.deepEqual([...u.slice(0, 2)], OCEAN_PATCHES);
assert.ok(u[8] <= (Math.PI * N) / u[0]);
assert.ok(u[9] <= (Math.PI * N) / u[1]);
assert.equal(u[5], u[8]);
assert.ok([...u].every(Number.isFinite));
for (const hz of [30, 60, 90, 120]) {
  const clock = new OceanClock();
  let updates = 0;
  for (let i = 0; i < hz * 10; i++) if (clock.due(i / hz)) updates++;
  assert.ok(updates >= 240 && updates <= 300, `${hz}Hz -> ${updates}`);
  assert.ok(clock.due(0));
  assert.ok(!clock.due(NaN));
}
const mesh = oceanMesh();
assert.equal(mesh.vertices.length, 65 ** 2 * 2);
assert.equal(mesh.indices.length, 64 ** 2 * 6);
assert.ok(mesh.indices.every(i => i < 65 ** 2));
assert.ok(mesh.vertices.every(v => v >= -1 && v <= 1));
// Check the exact radix-2 indexing from the WGSL against the reference DFT.
const rev = i => {
  let j = 0;
  for (let k = 0; k < LOGN; k++) {
    j = (j << 1) | (i & 1);
    i >>= 1;
  }
  return j;
};
const input = Array.from({ length: N }, (_, i) => [Math.sin(i * 2.15), Math.cos(i * 0.91)]),
  a = new Array(N);
for (let i = 0; i < N; i++) a[rev(i)] = input[i];
for (let s = 0; s < LOGN; s++) {
  const half = 1 << s;
  for (let t = 0; t < N / 2; t++) {
    const pos = t & (half - 1),
      i0 = ((t >> s) << (s + 1)) + pos,
      i1 = i0 + half,
      ang = (Math.PI * pos) / half,
      w = [Math.cos(ang), Math.sin(ang)],
      b = a[i1],
      z = [b[0] * w[0] - b[1] * w[1], b[0] * w[1] + b[1] * w[0]],
      q = a[i0];
    a[i0] = [q[0] + z[0], q[1] + z[1]];
    a[i1] = [q[0] - z[0], q[1] - z[1]];
  }
}
for (let k = 0; k < N; k++) {
  const ref = [0, 0];
  for (let j = 0; j < N; j++) {
    const t = (2 * Math.PI * j * k) / N,
      c = Math.cos(t),
      s = Math.sin(t);
    ref[0] += input[j][0] * c - input[j][1] * s;
    ref[1] += input[j][0] * s + input[j][1] * c;
  }
  assert.ok(Math.hypot(ref[0] - a[k][0], ref[1] - a[k][1]) < 1e-9);
}
for (const s of [OCEAN_INIT, OCEAN_EVOLVE, OCEAN_ROWS, OCEAN_COLS, OCEAN_MIPS]) assert.match(s, /@compute/);
assert.match(OCEAN_ROWS, /wa\[bitrev\(e0\)\]/);
assert.match(OCEAN_COLS, /textureStore\(momOut/);
assert.match(WATER, /fresnelWater/);
assert.match(WATER, /lambdaSmith/);
assert.match(WATER, /let J=/);
assert.match(WATER, /dpdx\(sl\)/);
assert.match(WATER_LITE, /@fragment/);
const env = fs.readFileSync(new URL('../src/engine/Environment.js', import.meta.url), 'utf8');
assert.match(env, /if\(this\.fftWater\)this\.ocean\.encode/);
assert.match(env, /drawIndexed\(this\.waterIndexCount,2\)/);
assert.match(env, /if\(!this\.fftWater\)/);
console.log(
  `Ocean: ${N}² × ${C} = ${N * N * C} cells; ${bytes} bytes simulation buffers/texture payload; IFFT CPU/reference DFT, update cap, geometry and integration PASS (not WGSL execution)`
);
