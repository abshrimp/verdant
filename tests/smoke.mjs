import { readAvatar } from './avatar-file.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { HEIGHTMAP_RES } from '../src/world/config.js';
let result;
globalThis.self = {
  postMessage(data) {
    result = data;
  }
};
await import('../src/world/generator.worker.js');
self.onmessage({
  data: { rowStart: Math.floor(HEIGHTMAP_RES / 2), rowEnd: Math.floor(HEIGHTMAP_RES / 2) + 2 }
});
assert.equal(result.heights.length, HEIGHTMAP_RES * 2);
assert.ok(result.heights.every(Number.isFinite));
assert.ok(result.forest.every(Number.isFinite));
const first = result.heights.slice();
self.onmessage({
  data: { rowStart: Math.floor(HEIGHTMAP_RES / 2), rowEnd: Math.floor(HEIGHTMAP_RES / 2) + 2 }
});
assert.deepEqual(first, result.heights);
const b = readAvatar();
assert.equal(b.toString('ascii', 0, 4), 'glTF');
assert.equal(b.readUInt32LE(8), b.length);
const gltf = JSON.parse(b.toString('utf8', 20, 20 + b.readUInt32LE(12)));
assert.ok(gltf.extensions.VRM.humanoid.humanBones.length > 20);
console.log('Terrain worker, deterministic samples, fixed VRM structure: PASS');
