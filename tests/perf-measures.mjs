// Load-reduction measures that must not change the picture:
// sky after opaque geometry, frame pacing, compact HDR target, leaf depth
// prepass and FSR 1 upscaling.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FramePacer, QUIET_FPS } from '../src/ui/frame-pacing.js';
import { chooseHdrFormat, HDR_FEATURE } from '../src/engine/hdr-format.js';
import { AdaptiveResolution } from '../src/engine/adaptive-resolution.js';
import { easuCPU, rcasCPU, EASU_WGSL, RCAS_WGSL, FSR_RATIO } from '../src/engine/fsr.js';

const read = p => fs.readFileSync(p, 'utf8');
const renderer = read('src/engine/Renderer.js'),
  env = read('src/engine/Environment.js'),
  trees = read('src/native/NativeTrees.js'),
  treeShaders = read('src/native/tree-shaders.js'),
  main = read('src/main.js'),
  html = read('index.html');

// 1. Sky after everything that writes depth, before overlays without depth.
const order = [
  'environment.drawOpaque(p)',
  'trees.draw(p)',
  'grass.draw(p)',
  'enemies.draw(p)',
  'avatar.draw(p)',
  'sword.draw(p)',
  'environment.drawSky(p)',
  'enemies.drawOverlay(p)',
  "avatar.draw(p, true, 'below')",
  'sword.drawFx(p, false)'
].map(s => renderer.indexOf(s));
assert.ok(
  order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])),
  `world pass order ${order.join(',')}`
);
assert.doesNotMatch(env, /'always'/, 'sky no longer ignores depth');
assert.match(env, /depthCompare: 'greater-equal'/);
console.log('Sky drawn after opaque geometry with depth test: PASS');

// 2. Frame pacing.
{
  const p = new FramePacer({ idleMs: 1000, windowMs: 100, slowWindows: 3, coolMs: 5000 });
  p.input(0);
  assert.deepEqual(p.cap(10, { setting: 60 }), { fps: 60, reason: 'none' });
  assert.deepEqual(p.cap(10, { setting: 60, quiet: true }), { fps: QUIET_FPS, reason: 'menu' });
  assert.equal(p.cap(2000, { setting: 60 }).reason, 'idle');
  assert.equal(p.cap(2000, { setting: 60, active: true }).reason, 'none', 'moving or fighting is not idle');
  assert.equal(p.cap(2000, { setting: 0 }).fps, QUIET_FPS, 'unlimited also rests when idle');
  assert.equal(p.cap(2000, { setting: 30 }).fps, 30);
  p.idleMs = 1e9; // the rest is about slowness, not idling
  // Slow frames only count at the lowest render scale.
  for (let t = 0; t < 2000; t += 25) p.observe(25, 2000 + t, { setting: 60, atMinScale: false });
  assert.equal(p.cap(4000, { setting: 60 }).reason, 'none');
  let cooled = false;
  for (let t = 0; t < 1000 && !cooled; t += 25) {
    p.cap(4000 + t, { setting: 60 });
    cooled = p.observe(25, 4000 + t, { setting: 60, atMinScale: true });
  }
  assert.ok(cooled, 'sustained ~40 FPS at minimum scale cools down');
  assert.deepEqual(p.cap(4500, { setting: 60 }), { fps: 30, reason: 'cooling' });
  assert.equal(p.cap(9500, { setting: 60 }).reason, 'none', 'tries 60 again after the cool-down');
  assert.match(main, /if \(pace\.reason !== 'none'|pace\.reason === 'none'/);
  console.log('Frame pacing (menu, idle, cooling): PASS');
}

// 3. HDR format.
{
  const yes = new Set([HDR_FEATURE]),
    no = new Set();
  assert.equal(chooseHdrFormat(yes, new URLSearchParams('')), 'rg11b10ufloat');
  assert.equal(chooseHdrFormat(yes, new URLSearchParams('hdr=16')), 'rgba16float');
  assert.equal(chooseHdrFormat(no, new URLSearchParams('')), 'rgba16float');
  assert.match(renderer, /requiredFeatures\.push\(HDR_FEATURE\)/);
  // Every scene render target follows the chosen format.
  for (const f of [
    'src/engine/NativeSword.js',
    'src/engine/Landmarks.js',
    'src/engine/telegraph.js',
    'src/engine/NativeEnemies.js',
    'src/engine/NativeAvatar.js',
    'src/engine/Environment.js',
    'src/engine/Renderer.js'
  ])
    assert.doesNotMatch(
      read(f),
      /format: 'rgba16float'|init\('rgba16float'|fmt = 'rgba16float'/,
      `${f} uses HDR_FORMAT`
    );
  // Nothing blends with destination alpha (the compact format has none).
  for (const f of fs.readdirSync('src/engine').filter(n => n.endsWith('.js')))
    assert.doesNotMatch(read(`src/engine/${f}`), /dst-alpha/, f);
  console.log('Compact HDR target with rgba16float fallback: PASS');
}

// 4. Leaf depth prepass.
assert.match(treeShaders, /@invariant @builtin\(position\) position/);
assert.match(treeShaders, /fn meshDepth[\s\S]*?discard/);
const shade = treeShaders.slice(treeShaders.indexOf('fn meshShade'));
assert.doesNotMatch(shade.slice(0, shade.indexOf('\n}')), /discard/, 'shading pass has no discard');
assert.match(trees, /mode === 'shade' \? 'equal'/);
assert.match(trees, /writeMask: 0/);
assert.ok(trees.indexOf('this.leafDepthPipeline);') < trees.indexOf('p.setPipeline(draw.pipeline)'));
console.log('Leaf depth prepass (alpha test once, shade once): PASS');

// 5. FSR 1.
{
  const W = 24,
    H = 24,
    edge = [],
    flat = [],
    ramp = [];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      edge.push(x < 12 ? [0.1, 0.2, 0.3] : [0.9, 0.8, 0.7]);
      flat.push([0.4, 0.5, 0.6]);
      ramp.push([x / W, y / H, 0.5]);
    }
  const OW = Math.round(W * FSR_RATIO),
    OH = Math.round(H * FSR_RATIO);
  // A flat image stays flat; RCAS leaves it alone.
  for (const [x, y] of [
    [0, 0],
    [7, 11],
    [OW - 1, OH - 1]
  ]) {
    easuCPU(flat, W, H, OW, OH, x, y).forEach((v, i) => assert.ok(Math.abs(v - flat[0][i]) < 1e-9));
    rcasCPU(flat, W, H, x % W, y % H).forEach((v, i) => assert.ok(Math.abs(v - flat[0][i]) < 1e-9));
  }
  // A hard edge stays hard: at most one transition pixel per row (bilinear
  // would blur it over the upscale ratio), and no ringing beyond the inputs.
  const row = Array.from({ length: OW }, (_, x) => easuCPU(edge, W, H, OW, OH, x, 15)[0]);
  assert.ok(Math.min(...row) >= 0.1 - 1e-9 && Math.max(...row) <= 0.9 + 1e-9, 'no ringing');
  assert.ok(row.filter(v => v > 0.15 && v < 0.85).length <= 1, `sharp edge ${row.map(v => v.toFixed(2))}`);
  // Smooth gradients are reproduced.
  const r = easuCPU(ramp, W, H, OW, OH, 10, 10);
  assert.ok(Math.abs(r[0] - (10.5 * (W / OW) - 0.5) / W) < 0.01, `ramp ${r[0]}`);
  // Sharpening keeps values in range.
  const img = edge.map((c, i) => (i % 7 ? c : [1, 1, 1]));
  for (let y = 1; y < H - 1; y += 3)
    for (let x = 1; x < W - 1; x += 3)
      rcasCPU(img, W, H, x, y).forEach(v => assert.ok(v >= -1e-6 && v <= 1 + 1e-6));
  assert.match(EASU_WGSL, /textureLoad/);
  assert.match(RCAS_WGSL, /dither/);
  // Render size vs screen size.
  const a = new AdaptiveResolution();
  a.configure(1000, 500, 2, 8192);
  assert.equal(a.dimensions.width, 2000);
  a.setUpscale(FSR_RATIO);
  a.configure(1000, 500, 2, 8192);
  assert.equal(a.outputDimensions.width, 2000);
  assert.equal(a.dimensions.width, Math.floor((1000 * 2) / FSR_RATIO));
  assert.match(html, /id="upscale"/);
  assert.match(env, /encodeOutput/);
  console.log(
    `FSR 1 (EASU + RCAS), render ${a.dimensions.width}×${a.dimensions.height} → ${a.outputDimensions.width}×${a.outputDimensions.height}: PASS`
  );
}

// Footsteps from 効果音ラボ: six grass, six sand and four water steps.
{
  const { SFX } = await import('../src/ui/audio.js');
  assert.equal(SFX.stepGrass.length, 6);
  assert.equal(SFX.stepSand.length, 6);
  assert.equal(SFX.stepWater.length, 4);
  for (const f of [...SFX.stepGrass, ...SFX.stepSand, ...SFX.stepWater])
    assert.ok(fs.existsSync('public/audio/' + f), f);
  assert.match(read('credits/audio.md'), /効果音ラボ/);
  console.log('Footsteps (効果音ラボ, 16 single steps): PASS');
}

// Sword hits are heard over the swing: the swing is quieter, ducks when the
// blade lands, and the player's own hits do not fade with camera distance.
{
  const { GameAudio } = await import('../src/ui/audio.js');
  assert.match(main, /if \(ev\.kind === 'enemy'\) audio\.duck\(lastSwing, 0\.3\)/);
  const { compact } = await import('./whitespace-tolerant-assert.mjs');
  const mc = compact(main);
  const sw = mc.match(/audio\.play\('swing',\{gain:c\.index===2\?([\d.]+):([\d.]+)/),
    swingGain = Math.max(Number(sw[1]), Number(sw[2]));
  const hitGain = Number(mc.match(/'hitHeavy':'hit',ev\.x,ev\.z,camera,\{gain:([\d.]+)/)[1]);
  assert.ok(hitGain / swingGain > 1.5, `hit ${hitGain} vs swing ${swingGain}`);
  const a = new GameAudio('/', null);
  const calls = [];
  a.ctx = { currentTime: 1 };
  a.play = (name, o) => (calls.push([name, o]), {});
  a.playAt('hit', 0, 8, { position: { x: 0, z: 0 }, right: { x: 1, z: 0 } }, { gain: 1, near: true });
  a.playAt('alert', 0, 8, { position: { x: 0, z: 0 }, right: { x: 1, z: 0 } }, { gain: 1 });
  assert.equal(calls[0][1].gain, 1, 'own hits keep full level');
  assert.ok(calls[1][1].gain < 1, 'other sounds still fade with distance');
  const g = {
    gain: {
      value: 0.8,
      cancelScheduledValues() {},
      setTargetAtTime(v) {
        this.target = v;
      }
    }
  };
  a.duck({ g }, 0.3);
  assert.ok(Math.abs(g.gain.target - 0.24) < 1e-9);
  console.log(`Combat mix: hit ${hitGain} vs swing ≤ ${swingGain}, swing ducks on contact: PASS`);
}

// Battle and boss music (ユーフルカ): intro + seamless loop, gapless-safe MP3.
{
  const { MUSIC, MUSIC_LOOP, MUSIC_GAIN, MP3_LEAD, loopPoints } = await import('../src/ui/audio.js');
  for (const k of ['battle', 'boss']) {
    const f = MUSIC[k];
    assert.ok(f.endsWith('.mp3') && fs.existsSync('public/audio/' + f), f);
    const [start, length, total] = MUSIC_LOOP[f];
    assert.ok(start > 0 && length > 44100 * 30 && start + length === total, `${k} loop ${start}+${length}`);
    // Gapless header honoured (Chrome, Firefox) vs. ignored: same musical loop.
    const [a0, a1] = loopPoints(f, total);
    const [b0, b1] = loopPoints(f, total + MP3_LEAD + 1129);
    assert.ok(Math.abs(b0 - a0 - MP3_LEAD / 44100) < 1e-9 && Math.abs(b1 - b0 - (a1 - a0)) < 1e-9);
    assert.ok(MUSIC_GAIN[k] >= 0.5 && MUSIC_GAIN[k] < 0.8, 'battle music sits above the field level');
  }
  const music = fs.readdirSync('public/audio/music');
  assert.ok(
    music.every(n => n.endsWith('.mp3')),
    'all music is MP3: ' + music
  );
  assert.match(read('credits/audio.md'), /ユーフルカ[\s\S]*Grim Determination[\s\S]*Furious Battle/);
  console.log(
    'Battle/boss music (ユーフルカ): intro + loop points, gapless MP3, above the field level: PASS'
  );
}

// Game over: the music stops quickly so only the game-over jingle plays.
{
  const { compact } = await import('./whitespace-tolerant-assert.mjs');
  const main = compact(read('src/main.js'));
  assert.match(main, /if\(battle\.health<=0\)\{[^}]*audio\.music\(null,0?\.0\d\)/);
  assert.match(compact(read('src/ui/audio.js')), /music\(name,fade=0?\.55\)/);
  console.log('Game over stops the music: PASS');
}

// Game-over jingle (Howling-Indicator ゲームオーバー8bit), played once at unmodified pitch.
{
  const { compact } = await import('./whitespace-tolerant-assert.mjs');
  assert.ok(fs.statSync('public/audio/sfx/defeat.mp3').size > 40000);
  const main = compact(read('src/main.js'));
  assert.match(main, /q\.kind==='defeat'\)jingleIn=GAME_OVER_JINGLE_DELAY/);
  assert.match(main, /GAME_OVER_JINGLE_DELAY=0?\.[4-9]/);
  assert.match(main, /jingleIn-=dt\)<=0\)audio\.play\('defeat',\{gain:0?\.55,spread:0,minGap:1\}\)/);
  assert.match(main, /audio\.quiet=true/);
  assert.match(main, /if\(battle\.health>0\)\{audio\.quiet=false;jingleIn=0;\}/);
  assert.match(
    read('credits/audio.md'),
    /Howling-Indicator[\s\S]*sfx\/defeat\.mp3|sfx\/defeat\.mp3[\s\S]*Howling-Indicator/
  );
  console.log('Game-over jingle (Howling-Indicator): PASS');
}

// Game over silences the forest ambience quickly and brings it back after a revive.
{
  const { GameAudio } = await import('../src/ui/audio.js');
  const calls = [];
  const a = new GameAudio('/', null);
  a.ctx = { currentTime: 0 };
  a.ambience = { g: { gain: { setTargetAtTime: (v, t, k) => calls.push([v, k]) } } };
  a.ambienceLevel = 1;
  a.quiet = true;
  a.update(1);
  assert.deepEqual(calls.at(-1), [0, 0.06]);
  a.update(1);
  assert.equal(calls.length, 1, 'no repeated ramps while silent');
  a.quiet = false;
  a.update(1);
  assert.ok(calls.at(-1)[0] === 1 && calls.at(-1)[1] === 0.8);
  console.log('Game over silences the ambience and restores it: PASS');
}

// An enemy turning hostile gives a short cue (not when it was just hit: that has its own sound).
{
  const { compact } = await import('./whitespace-tolerant-assert.mjs');
  const { SFX } = await import('../src/ui/audio.js');
  assert.deepEqual(SFX.notice, ['sfx/notice.mp3']);
  assert.ok(fs.statSync('public/audio/sfx/notice.mp3').size > 3000);
  const combat = compact(read('src/engine/enemy-combat.js'));
  assert.match(combat, /if\(e\.aggro&&!wasAggro&&e\.hp>0\)this\.cue\(\{kind:'notice'/);
  const main = compact(read('src/main.js'));
  assert.match(
    main,
    /q\.kind==='notice'&&battle\.health>0\)[^;]*?audio\.playAt\('notice',q\.x,q\.z,camera,\{gain:1,[^}]*near:true\}/
  );
  console.log('Enemy notices the player: short cue: PASS');
}

// Phones: the page itself never pinch-zooms; if it does, the player can pinch back and it snaps to 1x.
{
  const { pageZoomed, resetPageZoom } = await import('../src/ui/viewport.js');
  const css = read('src/style.css');
  assert.ok(!css.includes('touch-action: manipulation'), 'manipulation allows pinch-zoom');
  assert.match(css, /html,\s*body\s*\{[^}]*touch-action: pan-x pan-y/);
  assert.ok(pageZoomed(1.5) && !pageZoomed(1));
  const attrs = { content: 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no' };
  const seen = [];
  const meta = {
    getAttribute: () => attrs.content,
    setAttribute: (k, v) => {
      attrs.content = v;
      seen.push(v);
    }
  };
  let frame,
    scrolled = null;
  const win = {
    visualViewport: { scale: 1.8 },
    scrollX: 40,
    scrollY: 7,
    requestAnimationFrame: f => (frame = f),
    scrollTo: (x, y) => (scrolled = [x, y])
  };
  resetPageZoom({ querySelector: () => meta }, win);
  frame();
  assert.ok(seen[0].includes('maximum-scale=1.01') && seen[1].includes('maximum-scale=1.0,'));
  assert.deepEqual(scrolled, [0, 7]);
  const guard = read('src/ui/viewport.js');
  assert.equal(
    (guard.match(/e\.cancelable && !pageZoomed\(\)/g) ?? []).length,
    3,
    'zoomed: pinch back allowed'
  );
  console.log('Pinch-zoom: blocked by touch-action, snaps back if it slips through: PASS');
}

// The defeat notice keeps its line break on phones too (the touch rule used to reset it).
{
  const css = read('src/style.css').replace(/\s+/g, ' ');
  for (const m of css.matchAll(/([^{}]*#combat-notice[^{}]*)\{([^}]*)\}/g))
    if (/white-space/.test(m[2])) assert.match(m[2], /white-space: (pre-line|nowrap)/, m[1]);
  assert.match(css, /#combat-notice, \.touch-device #combat-notice \{ white-space: pre-line;/);
  console.log('Defeat notice line break on phones: PASS');
}

// Footsteps sit a little under the other effects (-3 dB).
{
  const main = read('src/main.js');
  assert.match(main, /const FOOTSTEP_GAIN = 0\.7;/);
  assert.equal((main.match(/\* FOOTSTEP_GAIN/g) ?? []).length, 2);
  console.log('Footsteps 3 dB quieter: PASS');
}

// Closer camera allowed: minimum 1.8 m, slider matches.
{
  const { CAMERA_DISTANCE } = await import('../src/controls/input-math.js');
  assert.equal(CAMERA_DISTANCE.min, 1.8);
  assert.match(read('index.html'), /id="camera-distance" type="range" min="1\.8"/);
  console.log('Camera distance min 1.8 m: PASS');
}

// Settings open on the first tap even while another finger holds the stick:
// pointerup drives the buttons because the browser sends no click for that tap.
{
  const main = read('src/main.js').replace(/\s+/g, '');
  assert.match(main, /functiononTap\(button,action\)/);
  assert.match(
    main,
    /button\.addEventListener\('pointerup',e=>\{if\(!down\|\|e\.pointerId!==down\.id\)return;/
  );
  assert.match(main, /onTap\(toggle,openSettings\)/);
  assert.match(main, /onTap\(el\('settings-close'\),\(\)=>panel\.close\(\)\)/);
  assert.match(main, /constopenSettings=\(\)=>\{if\(panel\.open\)return;/);
  assert.match(main, /e\.target!==panel\|\|performance\.now\(\)-panelOpenedAt<400/);
  assert.ok(!main.includes('toggle.onclick'));
  // The continue screen often appears while the stick is still held.
  assert.match(main, /onTap\(el\('continue-here'\),\(\)=>revive\(true\)\)/);
  console.log('Settings button: first tap works with a finger on the stick: PASS');
}

// Grass footsteps sit under sand and water; the island map opens from the minimap.
{
  const { SURFACE_GAIN } = await import('../src/ui/footsteps.js');
  assert.ok(SURFACE_GAIN.stepGrass <= 0.6 && SURFACE_GAIN.stepSand === 0.8 && SURFACE_GAIN.stepWater === 0.8);
  const main = read('src/main.js').replace(/\s+/g, '');
  assert.equal((main.match(/\*FOOTSTEP_GAIN\*SURFACE_GAIN\[s\]/g) ?? []).length, 2);
  assert.match(main, /onTap\(el\('map-open'\),openMap\)/);
  assert.match(main, /constfrozen=viewport\.showing\|\|mapDialog\.open;/);
  assert.match(main, /if\(!frozen&&continueScreen\.hidden\)controls\.update\(dt\)/);
  assert.match(main, /e\.code!=='KeyM'/);
  assert.match(
    main,
    /mapDialog\.addEventListener\('click',e=>\{if\(mapArmed\|\|e\.detail===0\)mapDialog\.close\(\);\}\)/
  );
  assert.ok(!main.includes("mapDialog.addEventListener('pointerup'"));
  const html = read('index.html');
  assert.match(html, /<button id="map-open" class="map-frame" type="button"/);
  assert.match(html, /<dialog id="world-map"/);
  const { islandBounds } = await import('../src/ui/world-map.js');
  const n = 64,
    heights = new Float32Array(n * n).fill(-10);
  for (let j = 20; j < 40; j++) for (let i = 10; i < 50; i++) heights[j * n + i] = 20;
  const b = islandBounds({ res: n, heights, size: 6400 });
  assert.ok(Math.abs(b.x - -250) < 1 && Math.abs(b.z - -250) < 1, `centre ${b.x},${b.z}`);
  assert.ok(b.half > 1900 && b.half < 2300, `half ${b.half}`);
  console.log('Grass footsteps quieter; island map from the minimap (pauses the world): PASS');
}

// Loading: grass preparation is shown in counted steps, with paints in between;
// the island map zooms out of the minimap and back in.
{
  const renderer = read('src/engine/Renderer.js').replace(/\s+/g, '');
  assert.match(renderer, /grassStep\(0\);awaitnextPaint\(\);consttex=worldTextures/);
  assert.match(renderer, /this\.grass\.init\(this\.hdrFormat,'depth32float',true,n=>grassStep\(1\+n\)\)/);
  const grass = read('src/native/NativeGrass.js').replace(/\s+/g, '');
  for (const n of ['step(1)', 'step(2)', 'step(++compiled)', 'step(6)']) assert.ok(grass.includes(n), n);
  const env = read('src/engine/Environment.js').replace(/\s+/g, '');
  for (const k of [1, 2, 3, 4])
    assert.ok(env.includes(`onStep(${k},SETUP+PIPELINES)`), `landscape step ${k}`);
  assert.match(env, /onStep\(\+\+n,SETUP\+list\.length\)/);
  const css = read('src/style.css').replace(/\s+/g, ' ');
  assert.match(css, /#world-map\[open\] \{ animation: map-in/);
  assert.match(css, /#world-map\.closing \{ animation: map-out/);
  const main = read('src/main.js').replace(/\s+/g, '');
  assert.match(
    main,
    /mapDialog\.close=function\(v\)\{if\(!mapDialog\.open\|\|mapDialog\.classList\.contains\('closing'\)\)return;/
  );
  assert.match(main, /mapDialog\.style\.transformOrigin=/);
  console.log('Grass loading in steps; island map open/close animation: PASS');
}
