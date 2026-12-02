import { readAvatar } from './avatar-file.mjs';
import assert from 'node:assert/strict';
import { SWORD_CLIPS } from '../src/engine/sword-clips.js';
import fs from 'node:fs';
import { ExplorerControls } from '../src/controls/ExplorerControls.js';
import { ClickAttack } from '../src/controls/attack-input.js';
import { EnemyCombat } from '../src/engine/enemy-combat.js';
import { ATTACK_ASSIST, angleDelta } from '../src/engine/attack-assist.js';
import { SwordCombat, ATTACKS, swordMatrix, bladePoints } from '../src/engine/sword-combat.js';
import { parseGLB, AvatarRig } from '../src/engine/vrm.js';
import { Camera } from '../src/engine/math.js';
import { blocksAt } from '../src/world/landmarks.js';
import { TREE_MESH, TREE_CARD } from '../src/native/tree-shaders.js';

const flat = {
  size: 16000,
  lake: { x: 100, z: 100, radius: 5, level: 0 },
  heightAt: () => 2,
  features: { collision: [], spawn: { x: 0, z: 0, yaw: Math.PI } }
};
class Dom {
  constructor() {
    this.listeners = {};
  }
  addEventListener(n, f) {
    (this.listeners[n] ??= []).push(f);
  }
  fire(n, e = {}) {
    for (const f of this.listeners[n] ?? []) f(e);
  }
  getElementById() {
    return null;
  }
  requestPointerLock() {}
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 100, height: 100 };
  }
}
const old = [globalThis.document, globalThis.window, globalThis.matchMedia];
globalThis.document = new Dom();
globalThis.window = new Dom();
globalThis.matchMedia = () => ({ matches: false });
const bytes = readAvatar(),
  g = parseGLB(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
  data = JSON.parse(fs.readFileSync('public/animations/human-basic.json'));
const rig = new AvatarRig(g, data),
  avatar = { rig, update: (...a) => rig.update(...a), reset: () => rig.reset() };
function scene(world = flat, assist = true) {
  const c = new ExplorerControls(new Camera(), new Dom(), world);
  c.avatar = avatar;
  c.spawn(0, 0, Math.PI);
  c.heading = 0;
  const b = new EnemyCombat(world);
  b.started = true;
  b.refreshIn = 1e6;
  b.invulnerable = 1e6;
  if (assist) c.enemyCombat = b;
  return { c, b };
}
function place(b, id, x, z) {
  assert.ok(b.spawn(id, x, z, 0.5));
  const e = b.active.at(-1);
  e.mode = 'recover';
  e.timer = 100;
  return e;
}
function tick(c, b, dt) {
  c.update(dt);
  const blade = c.combat.visible
    ? bladePoints(swordMatrix(rig, c.position, c.heading, c.combat.equipped))
    : null;
  b.update(dt, c, blade);
}
function timeCombo(hz) {
  const c = new SwordCombat();
  c.request();
  let now = 0,
    impacts = [],
    queued = new Set(),
    observed = new Set(),
    travel = 0;
  while (c.attacking && now < 4) {
    if (c.index < 2 && c.phase > 0.24 && !queued.has(c.index)) {
      queued.add(c.index);
      c.request();
    }
    c.update(1 / hz);
    now += 1 / hz;
    travel += c.rootDelta;
    if (c.attacking && c.phase >= ATTACKS[c.index].impact && !observed.has(c.index)) {
      observed.add(c.index);
      impacts.push(now);
    }
  }
  assert.equal(impacts.length, 3);
  assert.ok(now < 1.9);
  assert.ok(Math.abs(travel - ATTACKS.reduce((s, a) => s + a.advance, 0)) < 1e-8);
  return { now, impacts };
}
try {
  for (const hz of [30, 60, 120]) {
    const { now, impacts } = timeCombo(hz);
    console.log(
      `${hz} Hz: combo ${now.toFixed(3)} s, impact gaps ${impacts
        .slice(1)
        .map((v, i) => (v - impacts[i]).toFixed(3))
        .join('/')} s`
    );
    for (const heading of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const { c, b } = scene();
      const e = place(b, 'target', Math.sin(heading) * 2.9, Math.cos(heading) * 2.9);
      c.requestAttack();
      let maxExtra = 0,
        maxTurn = 0,
        previous = c.heading;
      for (let i = 0; i < hz; i++) {
        tick(c, b, 1 / hz);
        maxExtra = Math.max(maxExtra, c.attackAssist.extraUsed);
        maxTurn = Math.max(maxTurn, Math.abs(angleDelta(c.heading, previous)));
        previous = c.heading;
      }
      assert.equal(e.hp, 62, `hit ${hz} ${heading} HP=${e.hp} pos=${JSON.stringify(c.position)}`);
      assert.ok(maxExtra <= ATTACK_ASSIST.extra + 1e-9);
      assert.ok(maxExtra > 0.3);
      assert.ok(maxTurn <= ATTACK_ASSIST.turn / hz + 1e-8);
      assert.ok(Math.abs(angleDelta(c.heading, heading)) < 0.12);
      assert.ok(Math.hypot(c.position.x, c.position.z) < 2.1);
    }
    console.log(
      `${hz} Hz: real VRM blade hits stationary target at 2.90 m in all four directions; bounded assist`
    );
    const { c, b } = scene();
    const e = place(b, 'moving', 0, 1.85);
    c.requestAttack();
    let queued = new Set(),
      turned = false,
      hitSerials = [];
    let prevHp = e.hp;
    for (let i = 0; i < 3 * hz; i++) {
      if (c.combat.attacking && c.combat.index < 2 && c.combat.phase > 0.24 && !queued.has(c.combat.index)) {
        queued.add(c.combat.index);
        c.requestAttack();
      }
      if (c.combat.attacking && c.combat.index === 1 && !turned && c.combat.phase > 0.025) {
        e.x = c.position.x - 1.65;
        e.z = c.position.z;
        e.y = 2;
        e.hop = 0;
        e.mode = 'recover';
        e.timer = 100;
        turned = true;
      }
      tick(c, b, 1 / hz);
      if (e.hp < prevHp) {
        hitSerials.push(c.combat.index);
        prevHp = e.hp;
      }
    }
    assert.ok(turned);
    assert.deepEqual(hitSerials, [0, 1, 2], `moving enemy ${hz}: ${hitSerials} hp ${e.hp}`);
    assert.equal(b.kills, 1);
    console.log(
      `${hz} Hz: target moves to the side during second strike, 3 distinct hits, actual HP reaches zero`
    );
  }
  const wall = {
      ...flat,
      features: {
        ...flat.features,
        collision: [{ x: 0, z: 1, y: 1.8, top: 4, hx: 1, hz: 0.16, yaw: 0, rock: false }]
      }
    },
    blocked = scene(wall);
  const e = place(blocked.b, 'behind-wall', 0, 2.35);
  assert.equal(blocked.b.aimTarget(blocked.c.position, 0), null);
  blocked.c.requestAttack();
  for (let i = 0; i < 60; i++) tick(blocked.c, blocked.b, 1 / 60);
  assert.equal(e.hp, 100);
  assert.ok(
    !blocksAt(wall.features.collision, blocked.c.position.x, blocked.c.position.z, blocked.c.position.y)
  );
  assert.ok(blocked.c.position.z < 0.8);
  const far = scene();
  place(far.b, 'distant', 0, 4);
  far.c.requestAttack();
  for (let i = 0; i < 60; i++) tick(far.c, far.b, 1 / 60);
  {
    const rec = SWORD_CLIPS[ATTACKS[0].rec].travel.at(-1);
    assert.ok(
      far.c.position.z > ATTACKS[0].advance * rig.scale - 1e-6 &&
        far.c.position.z < (ATTACKS[0].advance + rec) * rig.scale + 1e-6,
      `far-target travel ${far.c.position.z}`
    );
  }
  assert.equal(far.b.active[0].hp, 100);
  const f = scene();
  const near = place(f.b, 'near', 0, 1.05);
  f.c.requestAttack();
  let extra = 0;
  for (let i = 0; i < 60; i++) {
    tick(f.c, f.b, 1 / 60);
    extra = Math.max(extra, f.c.attackAssist.extraUsed);
  }
  assert.equal(near.hp, 62);
  assert.equal(extra, 0);
  assert.doesNotMatch(
    fs.readFileSync('index.html', 'utf8') + fs.readFileSync('src/main.js', 'utf8'),
    /mouse-attack|mouseClickAttack|Mouse click attacks/
  );
  const click = new ClickAttack(),
    event = { pointerId: 1, pointerType: 'mouse', button: 0, timeStamp: 100 };
  click.down({ ...event, pointerType: 'touch' }, true);
  assert.ok(!click.up({ ...event, pointerType: 'touch', timeStamp: 120 }, true));
  click.down(event, false);
  assert.ok(!click.up({ ...event, timeStamp: 120 }, false));
  click.down(event, true);
  click.move({ movementX: 12, movementY: 0 });
  click.move({ movementX: -12, movementY: 0 });
  assert.ok(!click.up({ ...event, timeStamp: 130 }, true));
  click.down(event, true);
  assert.ok(!click.up({ ...event, timeStamp: 500 }, true));
  click.down(event, true);
  assert.ok(click.up({ ...event, timeStamp: 130 }, true));
  assert.ok(!click.up({ ...event, timeStamp: 140 }, true));
  click.down(event, true);
  click.reset();
  assert.ok(!click.up({ ...event, timeStamp: 130 }, true));
  // Verify real DOM handler wiring on the controller (not only the helper).
  const q = scene().c;
  q.look.locked = false;
  const serial = q.combat.serial;
  q.dom.fire('pointerdown', event);
  document.fire('pointerup', { ...event, timeStamp: 130 });
  assert.equal(q.combat.serial, serial);
  q.look.locked = true;
  q.dom.fire('pointerdown', event);
  document.fire('mousemove', { movementX: 15, movementY: 0 });
  document.fire('pointerup', { ...event, timeStamp: 150 });
  assert.equal(q.combat.serial, serial);
  q.dom.fire('pointerdown', event);
  document.fire('pointerup', { ...event, timeStamp: 150 });
  assert.equal(q.combat.serial, serial + 1);
  console.log(
    'Attack assist: nearby/far/occluded targets, no phantom hits, always-on release guard, intentional click vs drag, controller handlers PASS'
  );
  for (const shader of [TREE_MESH, TREE_CARD]) {
    assert.match(shader, /sunVisible=smoothstep\(0\.0,\.16,sun\.y\)/);
    assert.match(shader, /sunDiffuse\*2\.2\*sunVisible/);
    assert.match(shader, /sunDiffuse=mix\(max\(0\.,ndl\),clamp\(\(ndl\+\.35\)\/1\.35,0\.,1\.\)\*\.86,leaf\)/);
    assert.match(shader, /moon=normalize\(-sun\)/);
    assert.match(shader, /max\(0\.,dot\(moon,normal\)\)\*\.60\*moonVisible/);
  }
  console.log(
    'Shared mesh/impostor tree lighting: sun occluded below horizon, moon contribution above horizon (static) PASS'
  );
} finally {
  [globalThis.document, globalThis.window, globalThis.matchMedia] = old;
}
