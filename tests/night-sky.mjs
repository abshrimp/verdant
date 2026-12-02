import assert from 'node:assert/strict';
import fs from 'node:fs';
import { STARS, SKY, TERRAIN, WATER, WATER_LITE } from '../src/engine/environment-shaders.js';
import { sunAt } from '../src/engine/day-night.js';
const asset = fs.readFileSync(new URL('../public/textures/sky/milky-way.png', import.meta.url));
assert.equal(asset.toString('hex', 0, 8), '89504e470d0a1a0a');
assert.equal(asset.readUInt32BE(16), 4096);
assert.equal(asset.readUInt32BE(20), 2048);
const env = fs.readFileSync(new URL('../src/engine/Environment.js', import.meta.url), 'utf8');
assert.match(env, /imageTexture\(d,galaxy,true\)/);
assert.match(env, /addressModeU:'repeat',addressModeV:'clamp-to-edge'/);
assert.match(env, /skyL=layout\(\[u,textureEntry\(1,F,'float'\),samplerEntry\(2,F\)\]\)/);
assert.match(env, /\[1,this.galaxy.createView\(\)\],\[2,this.galaxySampler\]/);
assert.match(SKY, /let starPixel=max\(length\(dpdx\(dir\)\),length\(dpdy\(dir\)\)\);\s*if\(night/);
assert.match(SKY, /textureSampleLevel\(galaxyMap,galaxySampler,uv,lod\)/);
assert.match(SKY, /return galaxy\*1\.18/);
assert.doesNotMatch(SKY, /brightStars|nightHash/);
assert.match(STARS, /positionPeak:vec4f/);
assert.match(STARS, /f.worldInfo.zw/);
assert.match(env, /p.draw\(6,this.starCount\)/);
assert.doesNotMatch(STARS, /galaxyMap/);
assert.match(SKY, /col=mix\(col,mix\(cloudLight,col,farCloud\),cloudCover\*\.91\)/);
// Stars and the painted sky must use one cloud field so stars never shine through clouds.
assert.match(SKY, /cloudCoverage\(dir,n,night\)/);
assert.match(STARS, /cloudCoverage\(dir,n,night\)/);
for (const shader of [TERRAIN, WATER, WATER_LITE]) assert.doesNotMatch(shader, /galaxyMap|nightRadiance/);
// Solar orbit supplies a near-unit time rotation (normalized in WGSL). The midnight direction is fixed;
// a full 24h returns to exactly the same galactic coordinates.
for (let h = 0; h < 24; h += 0.1) {
  const s = sunAt(h);
  assert.ok(Math.abs(Math.hypot(-s.y / 0.88, s.x) - 1) < 0.00002);
}
assert.ok(Math.abs(sunAt(0).x - sunAt(24).x) < 1e-12);
console.log(
  'Night sky: 4096x2048 RGB map, sRGB + periodic sampler, diffuse-only texture, separate instanced display-scaled stars, sky-only texture binding, time rotation, cloud compositing: PASS (static)'
);
