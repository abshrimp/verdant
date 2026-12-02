import assert from 'node:assert/strict';
import { sunAt, advanceHour, clockLabel, DAY_SECONDS } from '../src/engine/day-night.js';
assert.ok(sunAt(12).y > 0.8);
assert.ok(sunAt(0).y < -0.8);
assert.ok(Math.abs(sunAt(6).y) < 1e-9);
assert.ok(Math.abs(sunAt(18).y) < 1e-9);
assert.ok(Math.abs(advanceHour(15, DAY_SECONDS) - 15) < 1e-9);
assert.equal(clockLabel(24), '00:00');
assert.equal(clockLabel(18.5), '18:30');
for (let h = 0; h < 24; h += 0.1) assert.ok(Math.abs(sunAt(h).length() - 1) < 1e-9);
console.log('Day/night clock, solar path, midnight wrap and formatting PASS');

// HDR solar core with two low-resolution post-process bloom levels.
import {
  SKY,
  WATER,
  WATER_LITE,
  BLOOM_EXTRACT,
  BLOOM_WIDE,
  PRESENT
} from '../src/engine/environment-shaders.js';
import { LIGHT_WGSL } from '../src/engine/day-night.js';
assert.match(SKY, /fn solarGlare\(/);
assert.match(SKY, /let core=disc\*29\.0/);
assert.match(BLOOM_EXTRACT, /fn bright\(/);
assert.match(BLOOM_WIDE, /textureSampleLevel/);
assert.match(PRESENT, /bloomWide/);
assert.match(SKY, /col\+=glare\*\(1\.0-cloudCover\*\.90\)/);
assert.doesNotMatch(SKY, /smoothstep\(\.9995,\.9999,sun\)/);
assert.doesNotMatch(LIGHT_WGSL, /smoothstep\(\.22,-\.08,y\)/);
for (const code of [WATER, WATER_LITE]) assert.match(code, /sunTint\(f.sun.y\)\*/);
console.log(
  'Soft HDR solar core, cloud attenuation, ordered twilight interpolation and shared water light tint: PASS (static)'
);
