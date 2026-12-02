import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = f => fs.readFileSync(f, 'utf8'),
  html = read('index.html'),
  main = read('src/main.js'),
  controls = read('src/controls/ExplorerControls.js'),
  touch = read('src/controls/TouchControls.js'),
  avatar = read('src/engine/NativeAvatar.js');
assert.match(html, /<html lang="en">/);
for (const s of [html, main, touch, controls]) assert.doesNotMatch(s, /[\u3040-\u30ff\u3400-\u9fff]/u);
assert.doesNotMatch(
  html + main,
  /visit-ruins|overview|motion-preview|touch-mode|touch-down|respawn|arm-swing|grass-density|target-fps/
);
assert.doesNotMatch(controls, /KeyF|FlyControls|setView\(|mode==='fly'/);
assert.ok(!fs.existsSync('motion-preview.html'));
assert.ok(!fs.existsSync('src/motion-preview.js'));
assert.doesNotMatch(read('vite.config.js'), /motion-preview/);
assert.match(avatar, /get\('animations\/human-basic.json'\)/);
assert.match(avatar, /armSwing:DEFAULT_ARM_SWING/);
assert.doesNotMatch(avatar, /URLSearchParams|setMotion\(/);
const ids = [...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]);
assert.equal(new Set(ids).size, ids.length);
for (const match of main.matchAll(/\bel\('([^']+)'\)/g)) assert.ok(ids.includes(match[1]), match[1]);
for (const match of touch.matchAll(/getElementById\('([^']+)'\)/g))
  assert.ok(ids.includes(match[1]), match[1]);
assert.match(main, /queue\.onSubmittedWorkDone\(\)/);
assert.match(main, /measureIdleCadence\(/);
assert.match(main, /allowPeriodic:controls\.speed/);
console.log(
  'English minimal UI, modal controls, fixed motion, no flight/warp/preview, valid DOM bindings, unloaded cadence check: PASS'
);
assert.match(html, /id="camera-distance"/);
assert.match(html, /Camera distance/);
assert.match(main, /verdant\.cameraDistance/);
assert.match(main, /controls\.onDistanceChange/);
assert.match(main, /controls\.distance=Number\(cameraRange\.value\)/);
assert.match(controls, /set distance\(value\)/);
assert.match(touch, /controls\.distance=\(?controls\.distance\*before\)?\/after/);
console.log('Camera distance slider, wheel/pinch shared setting and persistence wiring: PASS');
