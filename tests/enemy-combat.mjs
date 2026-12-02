import { readAvatar } from './avatar-file.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  EnemyCombat,
  ENEMY_HP,
  ENEMY_LIMIT,
  bladeHitsSlime,
  unpackSlime
} from '../src/engine/enemy-combat.js';
import { SwordCombat, swordMatrix, bladePoints, ATTACKS } from '../src/engine/sword-combat.js';
import { parseGLB, AvatarRig } from '../src/engine/vrm.js';
import { Vec3 } from '../src/engine/math.js';
import { referenceTerrain } from '../src/world/landmark-reference.js';
import { createLandmarks, blocksAt } from '../src/world/landmarks.js';
import { waterDepthAt } from '../src/engine/wading.js';
import { LIGHT_WGSL } from '../src/engine/day-night.js';
import { TERRAIN } from '../src/engine/environment-shaders.js';
const asset = JSON.parse(fs.readFileSync('public/models/enemies/pinkcannon-slime.json'));
const vertices = unpackSlime(asset);
assert.equal(vertices.length, 304 * 3 * 10);
assert.ok(vertices.every(Number.isFinite));
function fnv(s) {
  let h = 2166136261;
  for (const v of Buffer.from(s, 'base64')) h = Math.imul(h ^ v, 16777619) >>> 0;
  return h.toString(16);
}
assert.deepEqual(
  asset.primitives.map(p => [fnv(p.positions), fnv(p.normals), fnv(p.faces)]),
  [
    ['c4bbb64c', 'fcad8545', '80c445eb'],
    ['74a5c7cb', '5d47221e', 'addd4783'],
    ['b391e321', '699a3f3c', 'f0eca99']
  ]
);
const flat = {
  size: 16000,
  lake: { x: 100, z: 100, radius: 5, level: 0 },
  heightAt: () => 2,
  features: { collision: [], spawn: { x: 0, z: 0, yaw: Math.PI } }
};
const b = new EnemyCombat(flat),
  c = new SwordCombat(),
  p = new Vec3(0, 2, 0),
  ctrl = { position: p, combat: c, look: { enabled: true } };
b.started = true;
b.refreshIn = 1e6;
assert.ok(b.spawn('target', 0, 1, 0.5));
const target = b.active[0];
const blade = [
  [-0.5, 2.9, 1],
  [0.5, 2.9, 1]
];
assert.ok(bladeHitsSlime(blade, null, target));
assert.ok(
  !bladeHitsSlime(
    [
      [0, 5, 0],
      [0, 5, 2]
    ],
    null,
    target
  )
);
assert.ok(
  !bladeHitsSlime(
    [
      [5, 2.9, 1],
      [5, 2.9, 2]
    ],
    null,
    target
  )
);
assert.ok(
  bladeHitsSlime(
    [
      [2, 2.9, 1],
      [2, 2.9, 2]
    ],
    [
      [-2, 2.9, 1],
      [-2, 2.9, 2]
    ],
    target
  )
);
let hits = 0;
for (let i = 0; i < 3; i++) {
  c.attacking = true;
  c.index = i;
  c.serial++;
  c.elapsed = (ATTACKS[i].duration * (ATTACKS[i].cut[0] + ATTACKS[i].cut[1])) / 2;
  target.x = 0;
  target.z = 1;
  target.y = 2;
  target.squash = 1;
  target.hop = 0;
  for (let j = 0; j < 8; j++) b.update(1 / 60, ctrl, blade, () => hits++);
  assert.equal(target.hp, [62, 24, 0][i]);
  assert.equal(hits, i + 1);
}
assert.equal(b.kills, 1);
for (let i = 0; i < 45; i++) b.update(1 / 60, ctrl, null);
assert.equal(b.active.length, 0);
assert.ok(!b.spawn('target', 0, 1, 0.5));
// Only actual strike phases may hit, and a wall prevents sword damage.
const wall = {
    ...flat,
    features: {
      ...flat.features,
      collision: [{ x: 0, z: 1, y: 1.8, top: 4, hx: 1, hz: 0.16, yaw: 0, rock: false }]
    }
  },
  blocked = new EnemyCombat(wall);
blocked.started = true;
blocked.refreshIn = 1e6;
assert.ok(blocked.spawn('blocked', 0, 2, 0.5));
c.serial++;
c.attacking = true;
c.index = 0;
c.elapsed = ATTACKS[0].duration * 0.5;
blocked.update(0, { ...ctrl, position: p }, [
  [0, 2.9, 1.9],
  [0, 2.9, 2.1]
]);
assert.equal(blocked.active[0].hp, 100);
const idle = new EnemyCombat(flat);
idle.started = true;
idle.refreshIn = 1e6;
idle.spawn('idle', 0, 1, 0.5);
c.elapsed = 0;
idle.update(0, ctrl, blade);
assert.equal(idle.active[0].hp, 100);
// Check real VRM bone-derived blade sweeps: at each heading and frame rate,
// a nearby, front-facing slime can be hit with at least one strike.
const raw = readAvatar(),
  g = parseGLB(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)),
  data = JSON.parse(fs.readFileSync('public/animations/human-basic.json'));
const rig = new AvatarRig(g, data);
for (const hz of [30, 60, 120]) {
  let total = 0;
  for (const heading of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
    const pos = new Vec3(0, 2, 0),
      combat = new SwordCombat();
    combat.equipped = 1;
    combat.attackEntry = false;
    combat.attacking = true;
    for (let stage = 0; stage < 3; stage++) {
      combat.index = stage;
      let prev = null,
        contact = false;
      for (let i = 0; i <= Math.ceil(ATTACKS[stage].duration * hz); i++) {
        combat.elapsed = Math.min(ATTACKS[stage].duration, i / hz);
        rig.update(0, 0, true, { combat, frameDistance: 0 });
        if (!combat.striking) {
          prev = null;
          continue;
        }
        const pts = bladePoints(swordMatrix(rig, pos, heading, 1));
        const e = {
          x: Math.sin(heading) * 1.05,
          z: Math.cos(heading) * 1.05,
          y: 2,
          scale: 0.52,
          squash: 1,
          hop: 0
        };
        contact ||= bladeHitsSlime(pts, prev, e);
        prev = pts;
      }
      if (contact) total++;
    }
  }
  assert.ok(total >= 8, `actual VRM cut coverage ${hz} Hz: ${total}/12`);
  console.log(
    `Actual VRM blade vs 1.05 m front slime, ${hz} Hz: ${total}/12 heading×strike combinations hit`
  );
}
// AI approaches a stationary player, attacks only once during invulnerability,
// then allows death recovery, keeping the defeated set.
const ai = new EnemyCombat(flat);
ai.started = true;
ai.refreshIn = 1e6;
ai.spawn('hunter', 0, 5, 0.5);
c.reset();
for (let i = 0; i < 60 * 9; i++) ai.update(1 / 60, ctrl, null);
assert.ok(ai.health < 100 && ai.health > 0);
assert.ok(ai.active[0].z < 4);
ai.invulnerable = 0;
assert.ok(ai.hurtPlayer());
assert.ok(!ai.hurtPlayer());
ai.health = 0;
ai.noticeTime = 0.02;
for (let i = 0; i < 8; i++) ai.update(1 / 60, ctrl, null);
assert.ok(ai.returnPending);
ai.defeated.add('old');
ai.resetAfterDeath();
assert.equal(ai.health, 100);
assert.ok(ai.defeated.has('old'));
assert.ok(!ai.returnPending);
const before = ai.clock;
ai.update(0.05, { ...ctrl, look: { enabled: false } }, null);
assert.equal(ai.clock, before);
// Placement on actual 2048/4096 terrain, safe shoreline, same local cap.
const ref = referenceTerrain();
for (const n of [2048, 4096]) {
  const w = referenceTerrain(n);
  w.features = createLandmarks(w, { layoutWorld: ref });
  const s = w.features.spawn;
  const a = new EnemyCombat(w, { limit: n === 2048 ? 12 : ENEMY_LIMIT });
  a.populate({ ...s, y: w.heightAt(s.x, s.z) });
  assert.ok(a.active.filter(e => e.id.startsWith('starter:')).length >= 2);
  assert.ok(a.active.length <= a.limit);
  assert.ok(a.active.length >= 3);
  for (const e of a.active) {
    assert.equal(waterDepthAt(w, e.x, e.z), 0);
    assert.ok(!blocksAt(w.features.collision, e.x, e.z, e.y, 1.5, 0.56));
    assert.ok(a.safe(e.x, e.z));
  }
  console.log(
    `Actual island ${n}²: ${a.active.length} valid dry-ground enemies, ${a.active.filter(e => e.id.startsWith('starter:')).length} starters`
  );
}
assert.match(LIGHT_WGSL, /vec3f\(\.27,\.38,\.64\)/);
assert.match(TERRAIN, /mix\(\.64,\.34,daylight/);
assert.match(fs.readFileSync('src/engine/Renderer.js', 'utf8'), /this\.enemies\.draw\(p\)/);
console.log(
  'Enemy mesh checksum, swept blade, once-per-strike HP, combo kill, wall, idle, pursuit/lunge, recovery, safe placement, night ambient and native render wiring: PASS'
);
