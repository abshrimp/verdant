import { readAvatar } from './avatar-file.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EnemyCombat, unpackSlime } from '../src/engine/enemy-combat.js';
import { SwordCombat } from '../src/engine/sword-combat.js';
import { SwordEffects } from '../src/engine/NativeSword.js';
import { projectDamage, damageVisual, CombatHUD, DAMAGE_POOL } from '../src/engine/combat-hud.js';
import { ExplorerControls } from '../src/controls/ExplorerControls.js';
import { parseGLB, AvatarRig } from '../src/engine/vrm.js';
import { Camera, Vec3 } from '../src/engine/math.js';
import { blocksAt } from '../src/world/landmarks.js';
const flat = {
  size: 16000,
  lake: { x: 100, z: 100, radius: 5, level: 0 },
  heightAt: () => 2,
  features: { collision: [], spawn: { x: 0, z: 0, yaw: Math.PI } }
};
class Dom {
  constructor() {
    this.style = {};
    this.hidden = false;
    this.classList = { add() {}, remove() {} };
  }
  addEventListener() {}
  append() {}
  setAttribute() {}
}
const previous = [globalThis.document, globalThis.window, globalThis.matchMedia];
globalThis.document = new Dom();
document.createElement = () => new Dom();
globalThis.window = new Dom();
globalThis.matchMedia = () => ({ matches: false });
const raw = readAvatar(),
  g = parseGLB(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)),
  data = JSON.parse(fs.readFileSync('public/animations/human-basic.json'));
const rig = new AvatarRig(g, data),
  avatar = { rig, update: (...a) => rig.update(...a), reset: () => rig.reset() };
try {
  const distances = [];
  for (const hz of [30, 60, 120]) {
    const cam = new Camera(),
      ctrl = new ExplorerControls(cam, new Dom(), flat);
    ctrl.avatar = avatar;
    ctrl.spawn(0, 0, Math.PI);
    ctrl.impactEnabled = true;
    ctrl.requestAttack();
    for (let i = 0; i < Math.round(hz * 0.16); i++) ctrl.update(1 / hz);
    const before = ctrl.position.clone();
    const battle = new EnemyCombat(flat);
    battle.started = true;
    battle.refreshIn = 1e6;
    const source = { x: before.x, y: before.y, z: before.z + 1 };
    assert.ok(battle.hurtPlayer(ctrl, source));
    assert.ok(!battle.hurtPlayer(ctrl, source));
    assert.equal(battle.health, 88);
    assert.equal(ctrl.combat.attacking, false);
    assert.equal(ctrl.requestAttack(), false);
    let events = battle.drainEvents();
    assert.equal(events.length, 1);
    assert.equal(events[0].damage, 12);
    assert.equal(events[0].kind, 'player');
    assert.ok(events[0].dz < 0);
    assert.equal(battle.drainEvents().length, 0);
    let maxLean = 0;
    const ids = rig.motion.ids;
    for (let i = 0; i < Math.ceil(hz * 0.6); i++) {
      ctrl.update(1 / hz);
      assert.ok(rig.palettes.every(a => a.every(Number.isFinite)));
      const m = rig.world[ids.chest],
        hip = rig.world[ids.hips];
      maxLean = Math.max(maxLean, Math.abs(m[14] - hip[14]));
    }
    const knock = before.z - ctrl.position.z;
    distances.push(knock);
    assert.ok(knock > 0.65 && knock < 0.85);
    assert.ok(maxLean > 0.05);
    assert.equal(ctrl.hurt.time, 0);
    assert.ok(ctrl.requestAttack());
    assert.equal(ctrl.position.y, 2);
    console.log(
      `${hz} Hz: player displaced ${knock.toFixed(3)} m, actual VRM stagger, attack interruption/recovery, one damage event: PASS`
    );
  }
  assert.ok(Math.max(...distances) - Math.min(...distances) < 0.025);
  const collider = { x: 0, z: -0.64, y: 1.8, top: 4, hx: 0.65, hz: 0.18, yaw: 0, rock: false },
    blocked = { ...flat, features: { collision: [collider] } };
  const ctrl = new ExplorerControls(new Camera(), new Dom(), blocked);
  ctrl.spawn(0, 0, Math.PI);
  ctrl.receiveHit(0, -1);
  for (let i = 0; i < 60; i++) ctrl.update(1 / 60);
  assert.ok(!blocksAt([collider], ctrl.position.x, ctrl.position.z, ctrl.position.y));
  assert.ok(ctrl.position.z > -0.46);
  ctrl.impactEnabled = false;
  ctrl.impact(1);
  ctrl.update(1 / 60);
  assert.equal(ctrl.impactEnergy, 0);
  const battle = new EnemyCombat(flat);
  battle.started = true;
  battle.refreshIn = 1e6;
  assert.ok(battle.spawn('target', 0, 1, 0.5));
  const enemy = battle.active[0],
    p = new Vec3(0, 2, 0),
    stub = { position: p, combat: new SwordCombat(), look: { enabled: true } };
  const hit = battle.hit(enemy, 38, p);
  assert.equal(hit.damage, 38);
  assert.equal(hit.combo, 1);
  let maxHop = 0,
    maxJump = 0,
    previousHop = enemy.hop;
  for (let i = 0; i < 25; i++) {
    battle.update(1 / 60, stub, null);
    maxHop = Math.max(maxHop, enemy.hop);
    maxJump = Math.max(maxJump, Math.abs(enemy.hop - previousHop));
    previousHop = enemy.hop;
  }
  assert.ok(enemy.z > 1.7 && enemy.z < 1.9);
  assert.ok(maxHop > 0.2 && maxJump < 0.085);
  assert.equal(battle.hit(enemy, 38, p).damage, 38);
  const kill = battle.hit(enemy, 48, p);
  assert.equal(kill.damage, 48);
  assert.equal(kill.dealt, 24);
  assert.equal(kill.killed, true);
  assert.equal(kill.heavy, true);
  assert.equal(kill.combo, 3);
  assert.equal(battle.kills, 1);
  assert.equal(battle.drainEvents().length, 3);
  let previousZ = enemy.z;
  for (let i = 0; i < 20; i++) battle.update(1 / 60, stub, null);
  assert.ok(enemy.z > previousZ + 0.8);
  for (let i = 0; i < 30; i++) battle.update(1 / 60, stub, null);
  assert.equal(battle.active.length, 0);
  const fx = new SwordEffects(),
    cam = new Camera();
  cam.position.set(0, 4, 5);
  cam.lookAt(new Vec3(0, 2, 0));
  fx.impact(hit);
  fx.impact(kill);
  fx.impact({ kind: 'player', x: 0, y: 3, z: 0, dx: 0, dz: -1, damage: 12 });
  assert.equal(fx.sparks.length, 90);
  assert.equal(fx.rings.length, 6);
  let packed = fx.pack(cam);
  assert.ok(packed.every(Number.isFinite));
  assert.ok(packed.some((v, i) => i % 10 === 9 && v === 2));
  for (let i = 0; i < 100; i++) fx.impact(kill);
  assert.ok(fx.sparks.length <= 180 && fx.rings.length <= 12);
  packed = fx.pack(cam);
  assert.ok(packed.length <= fx.vertices.length);
  for (let i = 0; i < 60; i++) fx.step(1 / 60, null, null, {});
  assert.equal(fx.pack(cam).length, 0);
  cam.aspect = 1366 / 768;
  const m = cam.matrix(),
    center = projectDamage(m, [0, 2, 0], 1366, 768);
  assert.ok(Math.abs(center[0] - 683) < 0.01 && Math.abs(center[1] - 384) < 0.01);
  assert.equal(projectDamage(m, [0, 6, 10], 1366, 768), null);
  assert.ok(damageVisual(0.08, true).scale > 1.3);
  assert.equal(damageVisual(1.06).opacity, 0);
  assert.equal(damageVisual(0.08, false, true).scale, 1);
  const layer = new Dom(),
    red = new Dom(),
    flash = new Dom(),
    combo = new Dom(),
    ui = new CombatHUD(layer, red, flash, combo);
  ui.update(1 / 60, [{ kind: 'player', x: 0, y: 2, z: 0, damage: 12 }, kill], m, 1366, 768, {
    comboTime: 2,
    comboHits: 3
  });
  assert.equal(ui.entries.length, DAMAGE_POOL);
  assert.ok(ui.entries.some(e => e.el.textContent === '−12'));
  assert.ok(ui.entries.some(e => e.el.textContent === '48'));
  assert.equal(combo.textContent, '3 HIT COMBO');
  assert.ok(+red.style.opacity > 0);
  ui.reduced = true;
  ui.update(1 / 60, [], m, 1366, 768, { comboTime: 0 });
  assert.equal(red.style.opacity, '0');
  assert.equal(flash.style.opacity, '0');
  assert.equal(combo.hidden, true);
  ui.reset();
  assert.ok(ui.entries.every(e => e.el.hidden));
  const mesh = unpackSlime(JSON.parse(fs.readFileSync('public/models/enemies/pinkcannon-slime.json'))),
    faces = new Set();
  for (let i = 0; i < mesh.length; i += 30) {
    const pts = [0, 10, 20].map(j =>
      Array.from(mesh.slice(i + j, i + j + 3))
        .map(a => a.toFixed(4))
        .join(',')
    );
    const face = pts.sort().join(';');
    assert.ok(!faces.has(face));
    faces.add(face);
  }
  assert.equal(faces.size, 304);
  console.log(
    `Slime recoil, kill knockback, deformation continuity, real damage numbers, reduced motion, capped effects & projection: PASS (hop ${maxHop.toFixed(3)} m, maximum adjacent hop ${maxJump.toFixed(3)} m)`
  );
} finally {
  [globalThis.document, globalThis.window, globalThis.matchMedia] = previous;
}
