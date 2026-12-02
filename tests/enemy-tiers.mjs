// Stronger enemy tiers, telegraphed attacks, player growth and audio wiring.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  EnemyCombat,
  ENEMY_TYPES,
  rollTier,
  insideAttack,
  PROGRESS_KEY,
  bodyExtra,
  TIER_LIMIT
} from '../src/engine/enemy-combat.js';
import { SwordCombat } from '../src/engine/sword-combat.js';
import { TELEGRAPH_WGSL, TelegraphRenderer } from '../src/engine/telegraph.js';
import { MonsterModel, monsterPose } from '../src/engine/monster-model.js';
import { MONSTER_MODELS } from '../src/engine/NativeEnemies.js';
import { readSavedPosition, POSITION_KEY } from '../src/ui/saved-position.js';
import { footstepSurface, strideLength } from '../src/ui/footsteps.js';
import { GameAudio, MUSIC, AMBIENCE, SFX, AUDIO_KEY, sliderGain } from '../src/ui/audio.js';

const flat = {
  size: 16000,
  lake: { x: 900, z: 900, radius: 5, level: 0 },
  heightAt: () => 2,
  features: { collision: [], spawn: { x: 0, z: 0, yaw: Math.PI } }
};
const memory = () => {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) };
};

// Tiers: increasing HP, size and growth; every strong tier has telegraphed attacks.
for (let i = 1; i < ENEMY_TYPES.length; i++) {
  const a = ENEMY_TYPES[i - 1],
    b = ENEMY_TYPES[i];
  assert.ok(
    b.hp > a.hp && b.scale > a.scale && b.growth.attack > a.growth.attack && b.growth.health > a.growth.health
  );
  assert.ok(b.attacks.length >= 1);
}
assert.equal(ENEMY_TYPES[0].attacks.length, 0);
// Spawn roll: slimes near the start, mostly slimes elsewhere, the king only far away and rarely.
assert.equal(rollTier(0.001, 30), 0);
assert.equal(rollTier(0.001, 100), 2);
assert.equal(rollTier(0.001, 200), 3);
let counts = [0, 0, 0, 0];
for (let i = 0; i < 10000; i++) counts[rollTier((i + 0.5) / 10000, 500)]++;
assert.ok(
  counts[0] > 7500 && counts[1] > 900 && counts[2] > 450 && counts[3] > 150 && counts[3] < 300,
  JSON.stringify(counts)
);

// Marker shapes match the damage test.
assert.ok(insideAttack({ type: 'slam', x: 0, z: 0, radius: 3 }, 2, 2));
assert.ok(!insideAttack({ type: 'slam', x: 0, z: 0, radius: 3 }, 2.2, 2.2));
assert.ok(insideAttack({ type: 'ring', x: 0, z: 0, inner: 3, radius: 9 }, 0, 6));
assert.ok(!insideAttack({ type: 'ring', x: 0, z: 0, inner: 3, radius: 9 }, 0, 2));
assert.ok(insideAttack({ type: 'line', x: 0, z: 0, radius: 9, yaw: 0, half: 1.3 }, 1, 8));
assert.ok(!insideAttack({ type: 'line', x: 0, z: 0, radius: 9, yaw: 0, half: 1.3 }, 1.5, 4));
assert.ok(!insideAttack({ type: 'line', x: 0, z: 0, radius: 9, yaw: 0, half: 1.3 }, 0, -1));
assert.ok(insideAttack({ type: 'line', x: 0, z: 0, radius: 9, yaw: Math.PI / 2, half: 1.3 }, 6, 0.5));
assert.ok(insideAttack({ type: 'cone', x: 0, z: 0, radius: 8, yaw: 0, half: 0.5 }, 0, 5));
assert.ok(!insideAttack({ type: 'cone', x: 0, z: 0, radius: 8, yaw: 0, half: 0.5 }, 5, 0));

// A king announces, waits for the marker to fill, then hits only inside it.
function arena(tier) {
  const b = new EnemyCombat(flat);
  b.started = true;
  b.refreshIn = 1e6;
  assert.ok(b.spawn('boss', 0, 0, 0.5, tier));
  const e = b.active[0];
  return { b, e };
}
const ctl = p => ({ position: p, combat: new SwordCombat(), look: { enabled: true } });
{
  const { b, e } = arena(3);
  assert.equal(e.hp, 2800);
  assert.ok(bodyExtra(e) > 1.5);
  const p = { x: 0, y: 2, z: 3.2 };
  const c = ctl(p);
  let cues = [];
  let t = 0;
  while (e.mode !== 'telegraph' && t < 3) {
    b.update(1 / 60, c, null);
    t += 1 / 60;
    cues.push(...b.drainCues());
  }
  assert.equal(e.mode, 'telegraph');
  assert.ok(cues.some(q => q.kind === 'aggro' && q.tier === 3));
  assert.ok(cues.some(q => q.kind === 'telegraph'));
  const marks = b.telegraphs();
  assert.equal(marks.length, 1);
  assert.ok(marks[0].progress < 0.1);
  const s = e.strike,
    before = b.health;
  // Keep the player inside the marked area for the whole warning.
  const inside =
    s.type === 'ring'
      ? { x: 0, z: (s.inner + s.radius) / 2 }
      : s.type === 'cone' || s.type === 'line'
        ? { x: s.x + Math.sin(s.yaw) * 3, z: s.z + Math.cos(s.yaw) * 3 }
        : { x: s.x, z: s.z + 0.5 };
  Object.assign(p, inside);
  for (let i = 0; i < Math.floor(s.time * 60) - 2; i++) {
    b.update(1 / 60, c, null);
    assert.equal(b.health, before, 'no damage during the warning');
  }
  for (let i = 0; i < 6; i++) b.update(1 / 60, c, null);
  assert.equal(b.health, before - Math.min(before, s.damage), 'marked attack lands');
  assert.ok(
    b.telegraphs().some(m => m.flash > 0),
    'strike flash'
  );
}
{
  // Outside the marker: no damage. Jumping over a slam also avoids it.
  const { b, e } = arena(2);
  const p = { x: 0, y: 2, z: 2.6 };
  const c = ctl(p);
  let t = 0;
  while (e.mode !== 'telegraph' && t < 3) {
    b.update(1 / 60, c, null);
    t += 1 / 60;
  }
  assert.equal(e.mode, 'telegraph');
  const s = e.strike;
  const far = {
    x: s.x + (s.radius + 2) * Math.sin(s.yaw + Math.PI * 0.5),
    z: s.z + (s.radius + 2) * Math.cos(s.yaw + Math.PI * 0.5)
  };
  Object.assign(p, far);
  for (let i = 0; i < Math.ceil(s.time * 60) + 4; i++) b.update(1 / 60, c, null);
  assert.equal(b.health, 100);
}
// Property check: over a long fight with a moving player, every point of damage from a
// strong enemy coincides with the player standing inside the marker that just fired.
for (const tier of [1, 2, 3]) {
  const { b, e } = arena(tier);
  const p = { x: 0, y: 2, z: 6 };
  const c = ctl(p);
  const seen = new Set();
  let hits = 0;
  for (let i = 0; i < 60 * 40; i++) {
    const t = i / 60,
      r = 3 + 4 * (0.5 + 0.5 * Math.sin(t * 0.37)),
      a = t * 0.22;
    p.x = Math.sin(a) * r;
    p.z = Math.cos(a) * r;
    const before = b.health,
      marks = b.marks.length;
    b.update(1 / 60, c, null);
    if (e.strike) seen.add(e.strike.move);
    if (b.health < before) {
      hits++;
      const m = b.marks[b.marks.length - 1];
      assert.ok(
        b.marks.length > marks && insideAttack(m, p.x, p.z),
        `tier ${tier} damage only inside ${m?.type}`
      );
    }
    if (b.health <= 0) {
      b.health = b.maxHealth;
    }
    b.invulnerable = 0;
  }
  if (tier >= 2) assert.ok(hits > 0, `tier ${tier} lands hits`);
  if (tier >= 2) assert.ok(seen.size >= 3, `tier ${tier} uses several moves: ${[...seen]}`);
}
{
  // Standing still next to an ember slime gets you hit; its marker gave a clear second of warning.
  const { b } = arena(1);
  const p = { x: 0, y: 2, z: 2 };
  const c = ctl(p);
  let warned = 0,
    t = 0;
  while (b.health === 100 && t < 6) {
    b.update(1 / 60, c, null);
    t += 1 / 60;
    if (b.telegraphs().some(m => m.flash === 0)) warned += 1 / 60;
  }
  assert.ok(b.health < 100 && warned >= 1.0, `warned ${warned}`);
}
// Tier caps keep the strong ones occasional.
{
  const b = new EnemyCombat(flat);
  b.started = true;
  b.refreshIn = 1e6;
  let n = 0;
  for (let i = 0; i < 6; i++) if (b.spawn('k' + i, i * 30, 40, 0.3, 3)) n++;
  assert.equal(n, TIER_LIMIT[3]);
}

// Growth: every defeat raises ATK and max HP, persists, and scales sword damage.
{
  const storage = memory();
  const b = new EnemyCombat(flat, { storage });
  b.started = true;
  b.refreshIn = 1e6;
  assert.equal(b.damageFor(0), 38);
  assert.ok(b.spawn('s', 0, 1, 0.5, 0));
  const e = b.active[0];
  b.hit(e, 999, { x: 0, z: 0 });
  assert.equal(b.attack, 102);
  assert.equal(b.maxHealth, 103);
  assert.ok(b.spawn('k', 40, 40, 0.5, 3));
  const k = b.active.find(x => x.id === 'k');
  b.hit(k, 99999, { x: 40, z: 38 });
  assert.equal(b.attack, 142);
  assert.equal(b.maxHealth, 153);
  assert.equal(b.damageFor(2), Math.round(48 * 1.42));
  const cues = b.drainCues();
  assert.equal(cues.filter(q => q.kind === 'growth').length, 2);
  const saved = JSON.parse(storage.getItem(PROGRESS_KEY));
  assert.equal(saved.attack, 142);
  assert.equal(saved.maxHealth, 153);
  const again = new EnemyCombat(flat, { storage });
  assert.equal(again.attack, 142);
  assert.equal(again.maxHealth, 153);
  assert.equal(again.health, 153);
  again.health = 10;
  again.resetAfterDeath();
  assert.equal(again.health, 153);
  again.resetProgress();
  assert.equal(again.attack, 100);
  assert.equal(again.maxHealth, 100);
}
// The king keeps its stance against light hits; a slime flinches.
{
  const { b, e } = arena(3);
  b.hit(e, 40, { x: 0, z: -3 });
  assert.notEqual(e.mode, 'hurt');
  assert.equal(e.knockX, 0);
  const s = new EnemyCombat(flat);
  s.started = true;
  s.spawn('s', 0, 1, 0.5, 0);
  s.hit(s.active[0], 10, { x: 0, z: 0 });
  assert.equal(s.active[0].mode, 'hurt');
}

// Telegraph renderer: draped grid at ground height, shape cut in WGSL.
assert.match(TELEGRAPH_WGSL, /discard/);
assert.match(TELEGRAPH_WGSL, /kind>2\.5/);
for (const t of [2, 3])
  assert.ok(
    ENEMY_TYPES[t].attacks.some(a => a.type === 'line') && ENEMY_TYPES[t].attacks.some(a => a.type === 'cone')
  );
assert.match(TELEGRAPH_WGSL, /kind>1\.5/);
assert.match(TELEGRAPH_WGSL, /depth|normalize\(toCam\)/);
{
  const r = new TelegraphRenderer(null, flat);
  const v = r.build([{ type: 'slam', x: 0, z: 0, radius: 3, progress: 0.5 }]);
  assert.ok(v.length > 0 && v.length % 13 === 0);
  for (let i = 1; i < v.length; i += 13) assert.ok(Math.abs(v[i] - 2.07) < 1e-6);
}

// Audio: every referenced file ships, credits list them, settings persist.
for (const f of [...Object.values(MUSIC), AMBIENCE, ...Object.values(SFX).flat()]) {
  assert.ok(fs.statSync('public/audio/' + f).size > 1000, f);
  assert.ok(fs.readFileSync('credits/audio.md', 'utf8').includes(f), f);
}
assert.match(fs.readFileSync('credits/audio.md', 'utf8'), /CC0 1\.0/);
{
  const storage = memory();
  const a = new GameAudio('/', storage);
  a.set('music', 0.3);
  a.set('muted', true);
  const b = new GameAudio('/', storage);
  assert.equal(b.settings.music, 0.3);
  assert.equal(b.settings.muted, true);
  assert.ok(JSON.parse(storage.getItem(AUDIO_KEY)));
  a.unlock();
  a.play('swing');
  a.music('boss');
}
assert.equal(sliderGain(0), 0);
assert.equal(sliderGain(1), 1);
assert.ok(sliderGain(0.5) < 0.5);
const html = fs.readFileSync('index.html', 'utf8');
assert.match(html, /href="https:\/\/github\.com\/abshrimp\/verdant"/);
for (const id of [
  'vol-master',
  'vol-music',
  'vol-effects',
  'vol-ambience',
  'audio-on',
  'reset-progress',
  'boss-bar',
  'player-attack',
  'player-max-hp'
])
  assert.ok(html.includes(`id="${id}"`), id);
console.log('Enemy tiers, telegraphs, growth and audio: OK', JSON.stringify(counts));

// Monster models: real CC0 skinned GLBs, normalised to the requested height, facing +Z,
// and every clip the pose selector can ask for exists and samples to finite matrices.
for (let tier = 1; tier <= 3; tier++) {
  const spec = MONSTER_MODELS[tier],
    b = fs.readFileSync('public/models/enemies/' + spec.file);
  const m = new MonsterModel(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), spec);
  assert.ok(Math.abs((m.bounds.hi[1] - m.bounds.lo[1]) * m.unit - spec.height) < 1e-6);
  assert.ok(m.vertexCount > 3000 && m.joints.length >= 40);
  const e = {
    hp: 100,
    mode: 'idle',
    aggro: true,
    moveBlend: 1,
    seed: 0.3,
    timer: 0.2,
    hurtDuration: 0.4,
    dead: 0,
    strike: null
  };
  const clips = new Set();
  for (const st of [
    {},
    { moveBlend: 0 },
    { aggro: false },
    { mode: 'hurt' },
    { hp: 0, dead: 0.5 },
    { mode: 'telegraph', strike: { t: 0.3, time: 1, move: 'slam' } },
    { mode: 'telegraph', strike: { t: 0.3, time: 1, move: 'cone' } },
    { mode: 'telegraph', strike: { t: 0.3, time: 1, move: 'leap' } },
    { mode: 'strike', timer: 0.2 },
    { mode: 'strike', timer: 0.2, dash: {} }
  ]) {
    const pose = monsterPose(m, { ...e, ...st }, 1.3);
    assert.ok(m.has(pose.clip), `tier ${tier} clip ${pose.clip}`);
    clips.add(pose.clip);
    assert.ok(m.palette([pose]).every(Number.isFinite));
  }
  assert.ok(clips.size >= 5, [...clips].join());
  assert.ok(fs.readFileSync('credits/monsters.md', 'utf8').includes(spec.file));
}
console.log('Monster models: OK');

// Saved position: restored on land, rejected in water, outside the island or when corrupt.
{
  const st = memory(),
    w = { size: 1000, heightAt: (x, z) => (x > 100 ? -5 : 3) },
    water = () => 0;
  assert.equal(readSavedPosition(st, w, water), null);
  st.setItem(POSITION_KEY, JSON.stringify({ x: 20, z: -30, yaw: 1.2 }));
  assert.deepEqual(readSavedPosition(st, w, water), { x: 20, z: -30, yaw: 1.2 });
  st.setItem(POSITION_KEY, JSON.stringify({ x: 200, z: 0, yaw: 0 }));
  assert.equal(readSavedPosition(st, w, water), null);
  st.setItem(POSITION_KEY, JSON.stringify({ x: -490, z: 0, yaw: 0 }));
  assert.equal(readSavedPosition(st, w, water), null);
  st.setItem(POSITION_KEY, '{bad');
  assert.equal(readSavedPosition(st, w, water), null);
  assert.match(fs.readFileSync('src/main.js', 'utf8'), /readSavedPosition\(storage,world,waterLevelAt\)/);
  // One reset button: asks first, resets growth and returns to the start point.
  assert.ok(!html.includes('id="return-start"'));
  const main = fs.readFileSync('src/main.js', 'utf8').replace(/\s+/g, '');
  assert.match(
    main,
    /resetButton\.onclick=\(\)=>\{constok=confirm\([^)]*\);if\(!ok\)return;battle\.resetProgress\(\);controls\.spawn\(p\.x,p\.z,p\.yaw/
  );
}
console.log('Saved position: OK');
// Slime defeats use a dull squash, not the rising growth jingle.
{
  const main = fs.readFileSync('src/main.js', 'utf8');
  assert.match(main, /ev\.tier\?'hitHeavy':'squashThud'/);
  assert.match(main, /audio\.playAt\('defeatBurst'/);
  assert.match(main, /q\.kind==='growth'&&q\.tier\)audio\.play\('levelup'/);
  assert.ok(fs.statSync('public/audio/sfx/squash-thud.mp3').size > 2000);
  assert.ok(!html.includes('id="defeat-sound"') && !main.includes('DEFEAT_SOUNDS'));
}
console.log('Defeat sounds: OK');

// Footsteps per surface, cadence that rises with speed; overkill shows the full hit.
assert.equal(footstepSurface(0.3, 0), 'stepWater');
assert.equal(footstepSurface(0, 0.8), 'stepSand');
assert.equal(footstepSurface(0, 0.1), 'stepGrass');
{
  const cad = v => v / strideLength(v);
  assert.ok(
    cad(1.25) > 1.4 && cad(1.25) < 2.0 && cad(4.4) > cad(2.7) && cad(2.7) > cad(1.25),
    [cad(1.25), cad(2.7), cad(4.4)].join()
  );
}
{
  const b = new EnemyCombat(flat);
  b.started = true;
  b.refreshIn = 1e6;
  b.spawn('o', 0, 1, 0.5, 0);
  const e = b.active[0];
  e.hp = 10;
  const ev = b.hit(e, 48, { x: 0, z: 0 });
  assert.equal(ev.damage, 48);
  assert.equal(ev.dealt, 10);
  assert.equal(e.hp, 0);
}
console.log('Footsteps and overkill: OK');
