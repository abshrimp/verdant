// Loading speed: GPU island generation, early downloads, compressed avatar.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { permutation, GENERATOR_WGSL, plausibleIsland } from '../src/world/gpu-generator.js';
import { createNoise } from '../src/world/noise.js';
import { SEED } from '../src/world/config.js';
import { World } from '../src/world/World.js';
import {
  EARLY_ASSETS,
  AVATAR_FILE,
  prefetchAssets,
  fetchEarly,
  gunzipIfNeeded
} from '../src/engine/asset-prefetch.js';
import { GameAudio, MUSIC } from '../src/ui/audio.js';
import { readAvatar } from './avatar-file.mjs';

// The GPU uses the CPU noise's permutation table and the same constants.
{
  const perm = permutation(SEED);
  assert.equal(perm.length, 512);
  // Reproduce createNoise's table through its simplex: lattice hashes must agree.
  const { simplex } = createNoise(SEED);
  const F2 = 0.5 * (Math.sqrt(3) - 1),
    G2 = (3 - Math.sqrt(3)) / 6,
    GRAD = [1, 1, -1, 1, 1, -1, -1, -1, 1, 0, -1, 0, 0, 1, 0, -1];
  const mine = (x, y) => {
    const s = (x + y) * F2,
      i = Math.floor(x + s),
      j = Math.floor(y + s),
      t = (i + j) * G2,
      x0 = x - (i - t),
      y0 = y - (j - t),
      i1 = x0 > y0 ? 1 : 0,
      j1 = 1 - i1,
      ii = i & 255,
      jj = j & 255;
    const c = (h, px, py) => {
      let q = 0.5 - px * px - py * py;
      if (q <= 0) return 0;
      const g = (perm[h] & 7) * 2;
      q *= q;
      return q * q * (GRAD[g] * px + GRAD[g + 1] * py);
    };
    return (
      70 *
      (c(ii + perm[jj], x0, y0) +
        c(ii + i1 + perm[jj + j1], x0 - i1 + G2, y0 - j1 + G2) +
        c(ii + 1 + perm[jj + 1], x0 - 1 + 2 * G2, y0 - 1 + 2 * G2))
    );
  };
  for (let k = 0; k < 2000; k++) {
    const x = Math.sin(k * 12.9898) * 300,
      y = Math.cos(k * 78.233) * 300;
    assert.ok(Math.abs(mine(x, y) - simplex(x, y)) < 1e-12);
  }
  for (const c of [
    'x * 0.00025 + 3.1',
    '450.0 * fbm',
    'pow(ridge, 1.7) * 1250.0',
    'x * 2.03 + 31.7',
    '0.08 * env'
  ])
    assert.ok(GENERATOR_WGSL.includes(c), c);
}

// A GPU result is only trusted when it looks like an island.
{
  const N = 64,
    good = new Float32Array(N * N);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) good[j * N + i] = 900 - Math.hypot(i - 32, j - 32) * 40;
  assert.ok(plausibleIsland(good, N));
  assert.ok(!plausibleIsland(new Float32Array(N * N), N), 'flat');
  const nan = good.slice();
  nan[97 * 3] = NaN;
  assert.ok(!plausibleIsland(nan, N), 'NaN');
}

// World accepts density made on the GPU (and still builds it from the forest mask otherwise).
{
  const N = 64,
    h = new Float32Array(N * N).fill(30),
    d = new Uint8Array(N * N).fill(255);
  const w = new World(h, null, 20, N, d);
  assert.equal(w.density, d);
  assert.equal(w.expectedTrees, Math.round(((16384 / 64) ** 2 / 16) * N * N));
  assert.ok(new World(h, new Float32Array(N * N).fill(0.4), 20, N).expectedTrees > 0);
  const main = fs.readFileSync('src/main.js', 'utf8').replace(/\s+/g, '');
  assert.match(main, /World\.generate\([^;]*renderer\.d\)/);
  const world = fs.readFileSync('src/world/World.js', 'utf8').replace(/\s+/g, '');
  assert.match(world, /if\(device&&!\/\[\?&\]gen=cpu/);
  assert.match(world, /catch\(e\)\{console\.warn\('GPUislandgenerationfailed;usingtheCPU\.',e\);\}/);
}

// Downloads: started at once, handed out once, avatar gzip handled either way.
{
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(url);
    return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-length': '3' } });
  };
  prefetchAssets('/b/');
  assert.equal(calls.length, EARLY_ASSETS.length);
  assert.ok(
    EARLY_ASSETS.every(f => fs.existsSync('public/' + f)),
    'every early asset exists'
  );
  const r = await fetchEarly('/b/' + AVATAR_FILE);
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [1, 2, 3]);
  await fetchEarly('/b/' + AVATAR_FILE);
  assert.equal(calls.length, EARLY_ASSETS.length + 1, 'second request goes to the network');
  const glb = new TextEncoder().encode('glTF....').buffer;
  assert.equal(await gunzipIfNeeded(glb), glb);
  const z = zlib.gzipSync(Buffer.from('glTF....'));
  const unpacked = await gunzipIfNeeded(z.buffer.slice(z.byteOffset, z.byteOffset + z.length));
  assert.equal(new TextDecoder().decode(unpacked), 'glTF....');
}

// Avatar: small download, same model, only the images the game samples are kept.
{
  const gz = fs.statSync('public/models/AvatarSample_D.vrm.gz').size;
  assert.ok(gz < 2.5e6, `avatar download ${gz} bytes`);
  assert.ok(!fs.existsSync('public/models/AvatarSample_D.vrm'));
  const b = readAvatar(),
    jl = b.readUInt32LE(12),
    j = JSON.parse(b.subarray(20, 20 + jl).toString());
  const used = new Set(
    j.materials
      .map(m => m.pbrMetallicRoughness?.baseColorTexture?.index)
      .filter(i => i != null)
      .map(i => j.textures[i].source)
  );
  j.images.forEach((img, i) => {
    const size = j.bufferViews[img.bufferView].byteLength;
    if (used.has(i)) assert.equal(img.mimeType, 'image/webp');
    else assert.ok(img.mimeType === 'image/png' && size < 200, `${img.name} placeholder`);
  });
  assert.equal(j.images.length, 29);
  assert.ok(j.extensions.VRM.humanoid.humanBones.length > 50);
  const avatar = fs.readFileSync('src/engine/NativeAvatar.js', 'utf8');
  assert.ok(avatar.includes('gunzipIfNeeded(') && avatar.includes('fetchEarly('));
}

// Battle and boss music wait until the game has loaded.
{
  const asked = [];
  globalThis.fetch = async url => {
    asked.push(url);
    return new Response(null, { status: 404 });
  };
  const a = new GameAudio('/', null);
  assert.ok(!asked.some(u => u.includes(MUSIC.battle) || u.includes(MUSIC.boss)));
  assert.ok(asked.some(u => u.includes(MUSIC.field)));
  a.prefetchLater();
  assert.ok(asked.some(u => u.includes(MUSIC.battle)) && asked.some(u => u.includes(MUSIC.boss)));
  const main = fs.readFileSync('src/main.js', 'utf8');
  assert.ok(main.indexOf('prefetchAssets(') < main.indexOf('async function main'));
  assert.ok(/loadTrace\.push\(\['ready'[^\n]*\n\s*audio\.prefetchLater\(\)/.test(main));
}
console.log(
  'Fast loading: GPU island (CPU noise table), early downloads, 1.9 MB avatar, battle music later: PASS'
);
