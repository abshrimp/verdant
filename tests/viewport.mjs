import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  appleMobile,
  chromeState,
  hudLayout,
  toolbarRunway,
  TOOLBAR_REOPEN_SETTLE_MS
} from '../src/ui/viewport.js';
import { mapPoint, mapColor, waterAt } from '../src/ui/minimap.js';
import { buildPrecache } from '../tools/pwa-build.mjs';
const base = {
  ios: true,
  landscape: true,
  installed: false,
  fullscreen: false,
  visible: 300,
  largest: 390,
  screenShort: 390,
  chrome: false
};
assert.ok(chromeState(base));
assert.equal(chromeState({ ...base, visible: 389 }), false);
assert.equal(chromeState({ ...base, installed: true }), false);
assert.equal(chromeState({ ...base, landscape: false }), false);
assert.equal(chromeState({ ...base, ios: false }), false);
assert.equal(chromeState({ ...base, fullscreen: true }), false);
assert.equal(chromeState({ ...base, visible: 370, chrome: true }), false);
assert.ok(chromeState({ ...base, visible: 380, previous: true }));
assert.equal(chromeState({ ...base, visible: 380, previous: false }), false);
assert.ok(appleMobile('iPhone'));
assert.ok(appleMobile('Macintosh', 'MacIntel', 5));
assert.ok(!appleMobile('Macintosh', 'MacIntel', 0));
assert.ok(toolbarRunway(base));
assert.ok(toolbarRunway({ ...base, visible: 390 }));
for (const mode of [{ landscape: false }, { installed: true }, { fullscreen: true }, { ios: false }])
  assert.ok(!toolbarRunway({ ...base, ...mode }));
assert.ok(chromeState({ ...base, visible: 300, offset: 90 }));
assert.ok(TOOLBAR_REOPEN_SETTLE_MS >= 250);
let cases = 0;
for (const [w, h] of [
  [280, 480],
  [320, 568],
  [360, 640],
  [375, 667],
  [390, 844],
  [430, 932],
  [600, 800],
  [768, 1024],
  [820, 1180],
  [568, 240],
  [667, 275],
  [844, 290],
  [932, 430],
  [1024, 768],
  [1366, 768],
  [1920, 1080],
  [2560, 1440],
  [3840, 2160]
])
  for (const touch of [true, false])
    for (const pref of [0.7, 1, 1.3]) {
      const safe =
        touch && w > h
          ? { left: 45, right: 45, top: 0, bottom: 21 }
          : { left: 0, right: 0, top: touch ? 45 : 0, bottom: touch ? 21 : 0 };
      const l = hudLayout(w, h, touch, pref, safe);
      const aw = w - safe.left - safe.right;
      assert.ok(l.bar + 2 * l.margin + 18 <= aw);
      assert.ok(l.map + 2 * l.margin <= aw);
      if (touch)
        assert.ok(
          l.stick + 2 * l.small + l.attack + 2 * l.gap + 2 * l.margin <= aw,
          JSON.stringify({ w, h, l })
        );
      cases++;
    }
// Keep the desktop size unchanged, and reduce only the touch HUD.
for (const [w, h] of [
  [280, 480],
  [390, 844],
  [844, 390],
  [1024, 768],
  [1920, 1080]
])
  for (const touch of [false, true])
    for (const pref of [0.7, 1, 1.3]) {
      const l = hudLayout(w, h, touch, pref);
      const old = Math.max(
        88,
        Math.floor(
          Math.min(
            435 * l.scale,
            w - 2 * l.margin - 22,
            touch ? (l.portrait ? w * 0.72 : w * 0.46) : w * 0.43
          )
        )
      );
      assert.equal(
        l.bar,
        touch
          ? Math.max(
              88,
              Math.floor(
                Math.min(435 * l.scale, w - 2 * l.margin - 22, l.portrait ? w * 0.72 : w * 0.46) * 0.84
              )
            )
          : old
      );
      if (touch && old > 105) assert.ok(l.bar < old);
    }
const world = {
  size: 1000,
  res: 2,
  density: new Uint8Array([0, 255, 0, 255]),
  lake: { x: 0, z: 0, radius: 10, level: 2 },
  heightAt: (x, z) => (x < 0 ? -3 : 5)
};
assert.deepEqual(mapPoint(120, -120, { x: 0, z: 0 }), [1, -1]);
assert.ok(waterAt(world, -5, 0, -3));
assert.ok(waterAt(world, 0, 0, 1));
assert.ok(!waterAt(world, 100, 100, 1));
assert.ok(mapColor(world, -5, 0)[2] > mapColor(world, 5, 0)[2]);
assert.deepEqual(mapColor(world, 1000, 0), [41, 79, 94]);
const manifest = JSON.parse(await fs.readFile('public/manifest.webmanifest', 'utf8'));
assert.equal(manifest.display, 'standalone');
assert.equal(manifest.scope, './');
for (const i of manifest.icons) {
  const b = await fs.readFile('public/' + i.src);
  assert.equal(b.readUInt32BE(16), Number(i.sizes.split('x')[0]));
  assert.equal(b.readUInt32BE(20), Number(i.sizes.split('x')[1]));
}
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'verdant-pwa-'));
try {
  await fs.copyFile('public/sw.js', path.join(temp, 'sw.js'));
  await fs.writeFile(path.join(temp, 'index.html'), 'test');
  await fs.mkdir(path.join(temp, 'assets'));
  await fs.writeFile(path.join(temp, 'assets', 'worker.js'), 'export const x=1;');
  const r = await buildPrecache(temp);
  assert.deepEqual(r.files, ['assets/worker.js', 'index.html']);
  assert.match(await fs.readFile(path.join(temp, 'sw.js'), 'utf8'), new RegExp(r.version));
  await fs.copyFile('public/sw.js', path.join(temp, 'sw.js'));
  await fs.writeFile(path.join(temp, 'index.html'), 'changed');
  assert.notEqual((await buildPrecache(temp)).version, r.version);
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
console.log(
  `Viewport: iOS landscape/standalone/hysteresis, ${cases} layout combinations, real terrain mapping, PWA icons/revisioned precache: PASS`
);
