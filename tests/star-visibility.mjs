import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createStarCatalog, starRasterWidth, starWeight, STAR_COUNT } from '../src/engine/star-field.js';
import { STARS, PRESENT } from '../src/engine/environment-shaders.js';
import { gradeCPU, GRADE_WGSL } from '../src/engine/grade.js';
const catalog = createStarCatalog();
const env = fs.readFileSync('src/engine/Environment.js', 'utf8');
const renderer = fs.readFileSync('src/engine/Renderer.js', 'utf8');
assert.match(env, /camera.forward.toArray\(\),frame.starPixelScale\?\?1/);
assert.match(
  renderer,
  /starPixelScale:this.color.height\/Math.max\(1,this.canvas.clientHeight\|\|innerHeight\)/
);
assert.match(STARS, /starRasterWidth\(tintWidth.w,f.forward.w\)/);
assert.match(STARS, /v.color\*starWeight\(v.offset,v.fwhm\)/);
assert.doesNotMatch(STARS, /\/\(v.fwhm\*v.fwhm\)/);
// For each adaptive resolution ratio, check the nearest pixel for a star
// centred at all subpixel positions, including the worst four-pixel corner.
// Evaluate the same tone curve as PRESENT, excluding clouds, bloom and fog.
assert.ok(PRESENT.includes(GRADE_WGSL) && /gradeColor\(hdr,gradeFrame\.sun\.y\)/.test(PRESENT));
// Night grade at midnight (sun.y=-.88); stars are compared on the darkest
// zenith sky luminance, measured on the green channel of the display output.
const tone = x => gradeCPU([x, x, x], -0.88).map(v => v ** (1 / 2.2))[1];
const background = 0.015;
for (const scale of [0.45, 0.75, 1, 1.5, 2, 3]) {
  let faintest = 1,
    med = [];
  for (let i = 0; i < catalog.length; i += 8) {
    const width = starRasterWidth(catalog[i + 7], scale),
      peak = catalog[i + 3];
    const minTint = Math.min(...catalog.subarray(i + 4, i + 7));
    const worst = peak * minTint * starWeight(0.5, 0.5, width);
    const contrast = tone(background + worst) - tone(background);
    faintest = Math.min(faintest, contrast);
    med.push(contrast);
    if (scale >= 1.5) assert.ok(Math.abs(width / scale - catalog[i + 7]) < 1e-6);
  }
  med.sort((a, b) => a - b);
  assert.equal(med.length, STAR_COUNT);
  assert.ok(faintest > 0.04, `Worst clear-sky contrast ${faintest} at ${scale}`);
  console.log(
    `Scale ${scale.toFixed(2)}: minimum clear-sky worst-phase display contrast ${(faintest * 255).toFixed(1)}/255; median ${(med[med.length >> 1] * 255).toFixed(1)}/255`
  );
}
console.log(
  'Star visibility: circular PSF, bounded CSS size, subpixel corner contrast and resolution wiring PASS (CPU proxy, not rendered pixels)'
);
