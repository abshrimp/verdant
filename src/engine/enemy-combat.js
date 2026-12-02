import { clamp } from './math.js';
import { ATTACK_ASSIST, angleDelta } from './attack-assist.js';
import { blocksAt } from '../world/landmarks.js';
import { waterLevelAt } from './wading.js';
export const ENEMY_LIMIT = 18,
  ENEMY_HP = 100,
  PLAYER_HP = 100,
  DAMAGE = [38, 38, 48];
const CELL = 42,
  SCALE = 0.52;
// Enemy tiers. Tier 0 is the original slime. Stronger tiers appear
// occasionally, announce every attack with a ground marker and give more
// growth when defeated. Attack sizes are metres; times are seconds.
export const ENEMY_TYPES = Object.freeze([
  {
    tier: 0,
    name: 'Slime',
    hp: 100,
    scale: SCALE,
    speed: 1.9,
    aggro: 8.5,
    leash: 21,
    growth: { attack: 2, health: 3 },
    attacks: []
  },
  {
    tier: 1,
    name: 'Orc Raider',
    hp: 340,
    scale: 0.8,
    speed: 2.0,
    aggro: 11,
    leash: 26,
    growth: { attack: 6, health: 8 },
    cooldown: 1.7,
    attacks: [{ type: 'slam', radius: 3.1, time: 1.15, damage: 18 }]
  },
  {
    tier: 2,
    name: 'Frost Yeti',
    hp: 950,
    scale: 1.12,
    speed: 2.3,
    aggro: 13,
    leash: 30,
    growth: { attack: 15, health: 20 },
    cooldown: 1.3,
    attacks: [
      { type: 'slam', radius: 4.0, time: 1.0, damage: 28 },
      { type: 'cone', radius: 7.2, half: 0.56, time: 0.95, damage: 30 },
      { type: 'leap', radius: 3.1, time: 1.25, damage: 32, min: 4.5, max: 13 },
      { type: 'line', radius: 9.5, width: 2.6, time: 1.0, damage: 30, min: 3 }
    ]
  },
  {
    tier: 3,
    name: 'Crimson Dragon',
    hp: 2800,
    scale: 1.72,
    speed: 2.5,
    aggro: 16,
    leash: 36,
    growth: { attack: 40, health: 50 },
    cooldown: 1.0,
    attacks: [
      { type: 'slam', radius: 5.2, time: 0.95, damage: 42 },
      { type: 'cone', radius: 10.5, half: 0.66, time: 0.9, damage: 40 },
      { type: 'leap', radius: 4.1, time: 1.15, damage: 46, min: 5, max: 16 },
      { type: 'ring', inner: 3.4, radius: 10.5, time: 1.15, damage: 38 },
      { type: 'line', radius: 14, width: 3.6, time: 0.95, damage: 44, min: 3.5 }
    ]
  }
]);
export const TIER_LIMIT = [ENEMY_LIMIT, 3, 2, 1];
export const bodyRadius = e => (1.23 * (e.scale ?? SCALE)) / Math.sqrt(0.63);
// Extra reach for sword hits and aim assist on large bodies.
export const bodyExtra = e => Math.max(0, bodyRadius(e) - bodyRadius({ scale: SCALE }));
// Deterministic tier roll for a map cell: mostly slimes, occasionally stronger.
export function rollTier(r, distanceFromSpawn) {
  if (distanceFromSpawn < 60) return 0;
  if (r < 0.022 && distanceFromSpawn > 140) return 3;
  if (r < 0.075) return 2;
  if (r < 0.19) return 1;
  return 0;
}
// Ground-marker test shared by the damage check and the renderer.
export function insideAttack(a, x, z) {
  const dx = x - a.x,
    dz = z - a.z,
    r = Math.hypot(dx, dz);
  if (a.type === 'line') {
    const along = dx * Math.sin(a.yaw) + dz * Math.cos(a.yaw),
      side = dx * Math.cos(a.yaw) - dz * Math.sin(a.yaw);
    return along >= 0 && along <= a.radius && Math.abs(side) <= a.half;
  }
  if (r > a.radius || r < (a.inner ?? 0)) return false;
  if (a.type !== 'cone') return true;
  return (
    Math.abs(Math.atan2(Math.sin(Math.atan2(dx, dz) - a.yaw), Math.cos(Math.atan2(dx, dz) - a.yaw))) <= a.half
  );
}
export const PROGRESS_KEY = 'verdant.progress.v1';
const smooth = t => {
  t = clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => a + (b - a) * t;
// Exact critically damped response to a pose target. Keep velocity through
// mode transitions instead of restarting the interpolation on every state.
export function slimeSpring(value, velocity, target, dt, omega = 34) {
  const offset = value - target,
    rate = velocity + omega * offset,
    decay = Math.exp(-omega * dt);
  return [target + (offset + rate * dt) * decay, (velocity - omega * rate * dt) * decay];
}
export function slimeLungePose(t) {
  t = clamp(t, 0, 1);
  return {
    hop: 0.43 * Math.sin(Math.PI * t) ** 2,
    squash: t < 0.32 ? mix(0.68, 1.17, smooth(t / 0.32)) : mix(1.17, 0.83, smooth((t - 0.32) / 0.68))
  };
}
// Use a fixed conservative grass footprint, not the varying silhouette of
// the bouncing mesh. This prevents blades from repeatedly crossing its skin.
export const slimeGrassRadius = e => (1.23 * (e.scale ?? SCALE)) / Math.sqrt(0.63) + 0.075;

const hash = (x, z, s = 0) => {
  let a = (Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(s + 17, 1274126177)) >>> 0;
  a = Math.imul(a ^ (a >>> 13), 1274126177) >>> 0;
  return ((a ^ (a >>> 16)) >>> 0) / 4294967296;
};
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const length = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const lerp3 = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
// Test the actual rendered blade, including its movement between adjacent cut frames.
// Conservative capsule around the slime; sampled at <= 0.10 m along the blade
// and <= 0.10 m across its sweep, with a small tolerance for the visual mesh.
export function bladeHitsSlime(points, previous, e) {
  if (!points) return false;
  const [a, b] = points,
    prev = previous ?? points;
  const n = Math.min(28, Math.max(1, Math.ceil(Math.max(length(prev[0], a), length(prev[1], b)) / 0.1)));
  const scale = e.scale ?? SCALE,
    sy = e.squash ?? 1,
    base = e.y + (e.hop ?? 0),
    r = (1.23 * scale) / Math.sqrt(Math.max(0.35, sy)) + 0.11;
  const bottom = base + 0.31 * scale * sy,
    top = base + 1.76 * scale * sy;
  for (let k = 0; k <= n; k++) {
    const u = k / n,
      p = lerp3(prev[0], a, u),
      q = lerp3(prev[1], b, u),
      m = Math.max(1, Math.ceil(length(p, q) / 0.1));
    for (let j = 0; j <= m; j++) {
      const v = lerp3(p, q, j / m),
        dy = v[1] - clamp(v[1], bottom, top);
      if ((v[0] - e.x) ** 2 + (v[2] - e.z) ** 2 + dy * dy <= r * r) return true;
    }
  }
  return false;
}
export class EnemyCombat {
  constructor(world, { limit = ENEMY_LIMIT, storage = null } = {}) {
    this.world = world;
    this.limit = limit;
    this.storage = storage;
    this.attack = 100;
    this.maxHealth = PLAYER_HP;
    this.cues = [];
    this.marks = [];
    this.active = [];
    this.defeated = new Set();
    this.kills = 0;
    this.health = PLAYER_HP;
    this.invulnerable = 0;
    this.sinceHit = 0;
    this.clock = 0;
    this.refreshIn = 0;
    this.started = false;
    this.hitSet = new Set();
    this.lastSerial = -1;
    this.previous = null;
    this.returnPending = false;
    this.notice = '';
    this.noticeTime = 0;
    this.events = [];
    this.comboHits = 0;
    this.comboTime = 0;
    this.load();
  }
  load() {
    try {
      const v = JSON.parse(this.storage?.getItem(PROGRESS_KEY) ?? 'null');
      if (v && Number.isFinite(v.attack) && Number.isFinite(v.maxHealth)) {
        this.attack = Math.max(100, Math.round(v.attack));
        this.maxHealth = Math.max(PLAYER_HP, Math.round(v.maxHealth));
        this.kills = Math.max(0, v.kills | 0);
        this.health = this.maxHealth;
      }
    } catch {}
  }
  save() {
    try {
      this.storage?.setItem(
        PROGRESS_KEY,
        JSON.stringify({ attack: this.attack, maxHealth: this.maxHealth, kills: this.kills })
      );
    } catch {}
  }
  resetProgress() {
    this.attack = 100;
    this.maxHealth = PLAYER_HP;
    this.kills = 0;
    this.health = Math.min(this.health, this.maxHealth);
    this.save();
  }
  damageFor(index) {
    return Math.round(((DAMAGE[index] ?? 38) * this.attack) / 100);
  }
  cue(c) {
    if (this.cues.length >= 32) this.cues.shift();
    this.cues.push(c);
  }
  drainCues() {
    const c = this.cues;
    this.cues = [];
    return c;
  }
  emit(event) {
    if (this.events.length >= 32) this.events.shift();
    this.events.push(event);
  }
  drainEvents() {
    const events = this.events;
    this.events = [];
    return events;
  }
  ground(x, z) {
    return this.world.heightAt(x, z);
  }
  safe(x, z) {
    const w = this.world,
      y = this.ground(x, z),
      lim = w.size * 0.5 - 20;
    if (
      !Number.isFinite(y) ||
      Math.abs(x) > lim ||
      Math.abs(z) > lim ||
      y < waterLevelAt(w, x, z) + 0.18 ||
      y > 780
    )
      return false;
    const s = Math.max(
      Math.abs(this.ground(x + 0.65, z) - this.ground(x - 0.65, z)),
      Math.abs(this.ground(x, z + 0.65) - this.ground(x, z - 0.65))
    );
    return s < 0.85 && !blocksAt(w.features?.collision ?? [], x, z, y, 1.5, 0.56);
  }
  lineClear(a, b) {
    const d = dist(a, b),
      n = Math.max(1, Math.ceil(d / 0.38)),
      colliders = this.world.features?.collision ?? [];
    for (let i = 1; i < n; i++) {
      const t = i / n,
        x = mix(a.x, b.x, t),
        z = mix(a.z, b.z, t),
        y = mix(a.y, b.y, t) + 0.3;
      if (this.ground(x, z) > y + 0.35 || blocksAt(colliders, x, z, y, 0.8, 0.12)) return false;
    }
    return true;
  }
  // Keep the selected target during the swing; choose again per combo stage.
  aimTarget(p, heading, previous = null) {
    const eligible = (e, r) =>
      e &&
      e.hp > 0 &&
      dist(e, p) <= r + bodyExtra(e) &&
      Math.abs(e.y - p.y) <= 0.85 + (e.tier ? bodyExtra(e) * 0.5 : 0) &&
      this.lineClear(p, e);
    if (this.active.includes(previous) && eligible(previous, ATTACK_ASSIST.retain)) return previous;
    let best = null,
      score = Infinity;
    for (const e of this.active) {
      if (!eligible(e, ATTACK_ASSIST.acquire)) continue;
      const d = dist(e, p) - bodyExtra(e),
        a = Math.abs(angleDelta(Math.atan2(e.x - p.x, e.z - p.z), heading));
      // Favor an enemy in front; allow a nearby flanking enemy.
      const rank = d + 0.48 * (1 - Math.cos(a));
      if (rank < score) {
        best = e;
        score = rank;
      }
    }
    return best;
  }
  spawn(id, x, z, seed = 0, tier = 0) {
    const type = ENEMY_TYPES[tier] ?? ENEMY_TYPES[0];
    if (
      this.defeated.has(id) ||
      this.active.some(e => e.id === id) ||
      this.active.length >= this.limit ||
      (tier && this.active.filter(e => e.tier === tier && e.hp > 0).length >= TIER_LIMIT[tier]) ||
      !this.safe(x, z) ||
      this.active.some(e => dist(e, { x, z }) < 3 + bodyRadius(type))
    )
      return false;
    this.active.push({
      id,
      x,
      z,
      y: this.ground(x, z),
      homeX: x,
      homeZ: z,
      yaw: seed * 6.283,
      seed,
      tier,
      type,
      scale: type.scale * (0.92 + seed * 0.16),
      hp: type.hp,
      maxHp: type.hp,
      cooldown: 1.2,
      attackIndex: Math.floor(seed * 7),
      strike: null,
      announced: false,
      hit: 0,
      dead: 0,
      squash: 1,
      hop: 0,
      phase: seed * 6.28,
      mode: 'idle',
      timer: 0,
      aggro: false,
      knockX: 0,
      knockZ: 0,
      tiltX: 0,
      tiltZ: 0,
      hurtDuration: 0.42,
      hurtStartHop: 0,
      hurtStartSquash: 1,
      windupGlow: 0,
      hopVelocity: 0,
      squashVelocity: 0,
      windupStartSquash: 1,
      windupStartHop: 0,
      moveBlend: 0,
      leanX: 0,
      leanZ: 0,
      leanVelocityX: 0,
      leanVelocityZ: 0
    });
    return true;
  }
  populate(p) {
    this.active = this.active.filter(
      e => (e.hp > 0 && dist(e, p) < 78 + (e.tier ?? 0) * 12) || (e.hp <= 0 && e.dead < (e.tier ? 2.2 : 0.72))
    );
    if (!this.started) {
      this.started = true;
      const spawn = this.world.features?.spawn ?? p;
      for (let i = 0; i < 3; i++) {
        for (let k = 0; k < 24; k++) {
          const a = (spawn.yaw ?? 0) + Math.PI + i * 2.094 + k * 0.47,
            r = 7 + i * 3 + k * 0.3;
          if (this.spawn('starter:' + i, spawn.x + Math.sin(a) * r, spawn.z + Math.cos(a) * r, hash(i, 0)))
            break;
        }
      }
    }
    // ?enemy=1|2|3 places one strong enemy near the start (for trying them out).
    if (this.forced) {
      const tier = this.forced,
        spawn = this.world.features?.spawn ?? p;
      this.forced = 0;
      for (let k = 0; k < 40; k++) {
        const a = (spawn.yaw ?? 0) + k * 0.61,
          r = 11 + k * 0.35;
        if (
          this.spawn(
            'trial:' + tier + ':' + Math.round(this.clock * 10),
            spawn.x + Math.sin(a) * r,
            spawn.z + Math.cos(a) * r,
            0.5,
            tier
          )
        )
          break;
      }
    }
    const cx = Math.floor(p.x / CELL),
      cz = Math.floor(p.z / CELL),
      candidates = [];
    for (let dz = -2; dz <= 2; dz++)
      for (let dx = -2; dx <= 2; dx++)
        for (let i = 0; i < 2; i++) {
          const x = cx + dx,
            z = cz + dz,
            id = `${x}:${z}:${i}`,
            wx = (x + 0.12 + 0.76 * hash(x, z, i * 3)) * CELL,
            wz = (z + 0.12 + 0.76 * hash(x, z, i * 3 + 1)) * CELL,
            d = dist(p, { x: wx, z: wz });
          if (d > 15 && d < 62 && !this.defeated.has(id))
            candidates.push({
              id,
              x: wx,
              z: wz,
              d,
              seed: hash(x, z, i * 3 + 2),
              tier:
                i === 0
                  ? rollTier(
                      hash(x, z, 11),
                      dist({ x: wx, z: wz }, this.world.features?.spawn ?? { x: 0, z: 0 })
                    )
                  : 0
            });
        }
    candidates.sort((a, b) => a.d - b.d);
    for (const e of candidates) {
      if (this.active.length >= this.limit) break;
      this.spawn(e.id, e.x, e.z, e.seed, e.tier);
    }
  }
  move(e, x, z) {
    const nx = e.x + x,
      nz = e.z + z;
    if (
      this.safe(nx, nz) &&
      Math.abs(this.ground(nx, nz) - e.y) < 0.5 + (e.tier ?? 0) * 0.25 &&
      !this.active.some(
        o =>
          o !== e &&
          o.hp > 0 &&
          dist(o, { x: nx, z: nz }) < Math.max(0.9, (bodyRadius(o) + bodyRadius(e)) * 0.62)
      )
    ) {
      e.x = nx;
      e.z = nz;
      e.y = this.ground(nx, nz);
      return true;
    }
    return false;
  }
  hit(e, damage, p, heavy = damage >= 48) {
    const actual = Math.min(e.hp, damage);
    if (actual <= 0) return null;
    e.hp -= actual;
    e.hit = 0.3;
    const tier = e.tier ?? 0;
    // Strong enemies keep their stance while announcing or recovering from an attack; the king never flinches.
    const flinch = e.hp <= 0 || tier === 0 || (tier < 3 && e.mode !== 'telegraph' && e.mode !== 'strike');
    if (flinch) {
      e.mode = 'hurt';
      e.hurtDuration = (heavy ? 0.56 : 0.42) * (tier ? 0.6 : 1);
      e.timer = e.hurtDuration;
      e.hurtStartHop = e.hop;
      e.hurtStartSquash = e.squash;
      if (e.strike) {
        e.strike = null;
      }
    }
    const d = dist(e, p) || 1,
      dx = (e.x - p.x) / d,
      dz = (e.z - p.z) / d,
      force = ((heavy ? 6.8 : 4.9) / (1 + tier * tier * 1.6)) * (flinch ? 1 : 0);
    e.knockX = dx * force;
    e.knockZ = dz * force;
    e.tiltX = dx;
    e.tiltZ = dz;
    e.aggro = true;
    this.comboHits = this.comboTime > 0 ? this.comboHits + 1 : 1;
    this.comboTime = 2.1; // Show the full hit even on an overkill; HP only drops by what was left.
    const event = {
      kind: 'enemy',
      damage: Math.round(damage),
      dealt: actual,
      x: e.x,
      y: e.y + 0.68 + e.hop,
      z: e.z,
      dx,
      dz,
      heavy,
      killed: !e.hp,
      combo: this.comboHits
    };
    this.emit(event);
    if (!e.hp) {
      e.dead = 0;
      e.strike = null;
      this.defeated.add(e.id);
      this.kills++;
      const g = (e.type ?? ENEMY_TYPES[0]).growth;
      this.attack += g.attack;
      this.maxHealth += g.health;
      this.health = Math.min(this.maxHealth, this.health + g.health);
      this.save();
      this.notice = `${(e.type ?? ENEMY_TYPES[0]).name} defeated\nATK +${g.attack} · Max HP +${g.health}`;
      this.noticeTime = tier ? 2.6 : 1.7;
      this.cue({ kind: 'growth', tier, attack: this.attack, maxHealth: this.maxHealth, x: e.x, z: e.z });
    }
    event.tier = tier;
    return event;
  }
  hurtPlayer(controls = null, source = null, amount = 12) {
    if (this.invulnerable > 0 || this.health <= 0) return false;
    const damage = Math.min(Math.round(amount), this.health);
    this.health -= damage;
    this.invulnerable = source?.tier ? 0.75 : 1.1;
    this.sinceHit = 0;
    this.comboHits = 0;
    this.comboTime = 0;
    this.notice = this.health ? `Hit by ${(source?.type ?? ENEMY_TYPES[0]).name.toLowerCase()}` : 'Defeated';
    if (!this.health) this.cue({ kind: 'defeat' });
    this.noticeTime = this.health ? 0.65 : 1.4;
    if (controls && source) {
      const p = controls.position,
        d = dist(p, source),
        dx = d > 0.001 ? (p.x - source.x) / d : -Math.sin(controls.heading ?? 0),
        dz = d > 0.001 ? (p.z - source.z) / d : -Math.cos(controls.heading ?? 0);
      this.emit({
        kind: 'player',
        damage,
        x: p.x,
        y: p.y + 1.05,
        z: p.z,
        dx,
        dz,
        heavy: damage >= 25,
        killed: !this.health
      });
      controls.receiveHit?.(dx, dz, !this.health);
    }
    return true;
  }
  resetAfterDeath() {
    this.health = this.maxHealth;
    this.marks = [];
    this.invulnerable = 3;
    this.sinceHit = 0;
    this.returnPending = false;
    this.active = [];
    this.started = false;
    this.refreshIn = 0;
    this.hitSet.clear();
    this.lastSerial = -1;
    this.previous = null;
    this.notice = 'Recovered';
    this.noticeTime = 1.4;
    this.events = [];
    this.comboHits = 0;
    this.comboTime = 0;
  }
  update(dt, controls, blade, onHit = () => {}) {
    dt = clamp(dt, 0, 0.05);
    const p = controls.position,
      c = controls.combat;
    if (!c || controls.look?.enabled === false) return; // comparison scene or settings modal
    this.clock += dt;
    this.comboTime = Math.max(0, this.comboTime - dt);
    if (!this.comboTime) this.comboHits = 0;
    this.noticeTime = Math.max(0, this.noticeTime - dt);
    this.invulnerable = Math.max(0, this.invulnerable - dt);
    this.sinceHit += dt;
    if (this.health <= 0) {
      if (this.noticeTime <= 0) this.returnPending = true;
      return;
    }
    if (this.sinceHit > 10) this.health = Math.min(this.maxHealth, this.health + dt * this.maxHealth * 0.04);
    this.refreshIn -= dt;
    if (this.refreshIn <= 0) {
      this.populate(p);
      this.refreshIn = 0.65;
    }
    if (!c.attacking || c.serial !== this.lastSerial) {
      this.hitSet.clear();
      this.previous = null;
      this.lastSerial = c.serial;
    }
    if (c.striking && blade) {
      for (const e of this.active) {
        if (!e.hp || this.hitSet.has(e.id) || dist(e, p) > 3.6 + bodyExtra(e) || !this.lineClear(p, e))
          continue;
        if (bladeHitsSlime(blade, this.previous, e)) {
          this.hitSet.add(e.id);
          const event = this.hit(e, this.damageFor(c.index), p, (DAMAGE[c.index] ?? 38) >= 48);
          if (event) onHit(e, event);
        }
      }
      this.previous = blade.map(a => a.slice());
    } else this.previous = null;
    for (const e of this.active) {
      const beforeHop = e.hop,
        beforeSquash = e.squash;
      try {
        if (!e.hp) {
          e.dead += dt;
          e.hit = Math.max(0, e.hit - dt);
          this.move(e, e.knockX * dt, e.knockZ * dt);
          e.knockX *= Math.exp(-dt * 6);
          e.knockZ *= Math.exp(-dt * 6);
          e.hop = Math.max(
            0,
            e.hurtStartHop * (1 - smooth(e.dead / 0.3)) + 0.36 * Math.sin(Math.PI * clamp(e.dead / 0.5, 0, 1))
          );
          e.squash =
            mix(e.hurtStartSquash, 1, smooth(e.dead / 0.25)) +
            0.24 * Math.sin(Math.PI * clamp(e.dead / 0.42, 0, 1));
          continue;
        }
        e.hit = Math.max(0, e.hit - dt);
        e.timer = Math.max(0, e.timer - dt);
        const d = dist(e, p),
          home = { x: e.homeX, z: e.homeZ };
        const type = e.type ?? ENEMY_TYPES[0],
          wasAggro = e.aggro;
        e.aggro =
          ((d < type.aggro && this.lineClear(e, p)) || (e.aggro && d < type.aggro + 4.5)) &&
          dist(e, home) < type.leash &&
          dist(p, home) < type.leash + 4;
        // Any enemy that turns on the player gives a short "noticed you" cue.
        if (e.aggro && !wasAggro && e.hp > 0) this.cue({ kind: 'notice', tier: e.tier ?? 0, x: e.x, z: e.z });
        if (e.tier && e.aggro && !wasAggro && !e.announced) {
          e.announced = true;
          this.cue({ kind: 'aggro', tier: e.tier, name: type.name, x: e.x, z: e.z });
        }
        if (e.tier && this.strongStep(e, p, d, dt, controls)) continue;
        if (e.mode === 'hurt') {
          this.move(e, e.knockX * dt, e.knockZ * dt);
          e.knockX *= Math.exp(-dt * 6);
          e.knockZ *= Math.exp(-dt * 6);
          const t = clamp(1 - e.timer / e.hurtDuration, 0, 1);
          e.squash =
            mix(e.hurtStartSquash, 1, smooth(t)) +
            0.25 * Math.sin(Math.PI * t) -
            0.24 * Math.sin(Math.PI * smooth(clamp((t - 0.72) / 0.28, 0, 1)));
          e.hop = e.hurtStartHop * (1 - smooth(t)) + 0.32 * Math.sin(Math.PI * t);
          if (e.timer <= 0) e.mode = 'idle';
          continue;
        }
        if (e.mode === 'windup') {
          const t = smooth(1 - e.timer / 0.48);
          e.squash = mix(e.windupStartSquash, 0.68, t);
          e.hop = mix(e.windupStartHop, 0, t);
          const a = Math.atan2(p.x - e.x, p.z - e.z);
          e.yaw += clamp(angleDelta(a, e.yaw), -dt * 8, dt * 8);
          if (!e.aggro || d > 3.1) {
            e.mode = 'idle';
            e.timer = 0.35;
          } else if (e.timer <= 0) {
            e.mode = 'lunge';
            e.timer = 0.32;
          }
          continue;
        }
        if (e.mode === 'lunge') {
          const t = 1 - e.timer / 0.32;
          const pose = slimeLungePose(t);
          e.squash = pose.squash;
          e.hop = pose.hop;
          if (d > 1.1) this.move(e, Math.sin(e.yaw) * 2.9 * dt, Math.cos(e.yaw) * 2.9 * dt);
          if (
            t > 0.34 &&
            t < 0.87 &&
            dist(e, p) < 1.42 &&
            Math.abs(p.y - e.y - e.hop) < 1.05 &&
            this.lineClear(e, p)
          )
            this.hurtPlayer(controls, e);
          if (e.timer <= 0) {
            e.mode = 'recover';
            e.timer = 1.15;
          }
          continue;
        }
        if (e.mode === 'recover') {
          e.hop = 0;
          e.squash = mix(0.83, 1, smooth(1 - e.timer / 1.15));
          if (e.timer <= 0) e.mode = 'idle';
          continue;
        }
        let target = e.aggro
          ? p
          : {
              x: e.homeX + Math.sin(this.clock * 0.22 + e.seed * 21) * 2.2,
              z: e.homeZ + Math.cos(this.clock * 0.19 + e.seed * 18) * 2.2
            };
        const delta = dist(e, target);
        if (!e.tier && e.aggro && d < 1.65 && Math.abs(p.y - e.y) < 1.1 && e.timer <= 0) {
          e.mode = 'windup';
          e.timer = 0.48;
          e.windupStartSquash = e.squash;
          e.windupStartHop = e.hop;
          continue;
        }
        // Soft amplitude around the walking threshold. Do not flip
        // between a walking sine wave and an unrelated idle sine wave every frame.
        const threshold = e.aggro ? 1.22 + bodyExtra(e) * 1.1 : 0.45,
          moveGoal = smooth((delta - threshold + 0.12) / 0.32);
        e.moveBlend = mix(e.moveBlend ?? 0, moveGoal, 1 - Math.exp(-dt * 9));
        if (delta > threshold) {
          const a = Math.atan2(target.x - e.x, target.z - e.z);
          e.yaw += angleDelta(a, e.yaw) * (1 - Math.exp(-9 * dt));
          const speed = (e.aggro ? (e.type?.speed ?? 1.9) : 0.55) * e.moveBlend;
          this.move(e, Math.sin(e.yaw) * speed * dt, Math.cos(e.yaw) * speed * dt);
        }
        e.phase += dt * (e.aggro ? 8 : 4);
        const bounce = Math.max(0, Math.sin(e.phase));
        e.hop = bounce * bounce * (e.aggro ? 0.24 : 0.09) * e.moveBlend;
        e.squash =
          1 + mix(0.038 * Math.sin(this.clock * 3 + e.seed * 10), 0.1 * Math.sin(e.phase), e.moveBlend);
      } finally {
        const blend = 1 - Math.exp(-dt * 20);
        e.windupGlow = mix(e.windupGlow, e.mode === 'windup' ? smooth(1 - e.timer / 0.48) : 0, blend);
        [e.hop, e.hopVelocity] = slimeSpring(beforeHop, e.hopVelocity ?? 0, e.hop, dt);
        if (e.hop < 0) {
          e.hop = 0;
          e.hopVelocity = Math.max(0, e.hopVelocity);
        }
        [e.squash, e.squashVelocity] = slimeSpring(beforeSquash, e.squashVelocity ?? 0, e.squash, dt);
        e.squash = clamp(e.squash, 0.63, 1.32);
        const recoil =
          e.hp > 0 && e.mode === 'hurt'
            ? Math.sin(Math.PI * clamp(1 - e.timer / e.hurtDuration, 0, 1))
            : e.hp <= 0
              ? Math.sin(Math.PI * clamp(e.dead / 0.72, 0, 1))
              : 0;
        [e.leanX, e.leanVelocityX] = slimeSpring(
          e.leanX ?? 0,
          e.leanVelocityX ?? 0,
          e.tiltX * recoil,
          dt,
          25
        );
        [e.leanZ, e.leanVelocityZ] = slimeSpring(
          e.leanZ ?? 0,
          e.leanVelocityZ ?? 0,
          e.tiltZ * recoil,
          dt,
          25
        );
      }
    }
    this.active = this.active.filter(e => e.hp > 0 || e.dead < (e.tier ? 2.2 : 0.72));
    this.marks = this.marks.filter(m => (m.flash -= dt) > 0);
    // Large enemies are solid: push the player out of their body.
    for (const e of this.active) {
      if (!e.tier || e.hp <= 0) continue;
      const r = bodyRadius(e) * 0.82,
        dx = p.x - e.x,
        dz = p.z - e.z,
        d = Math.hypot(dx, dz);
      if (d < r && d > 1e-4 && Math.abs(p.y - e.y - e.hop) < bodyRadius(e) * 1.6) {
        p.x += (dx / d) * (r - d);
        p.z += (dz / d) * (r - d);
      }
    }
  }
  // Telegraphed attacks: pick a move, show its ground marker, then strike
  // exactly the marked area. Returns true when it fully handled the frame.
  strongStep(e, p, d, dt, controls) {
    const type = e.type,
      s = e.strike;
    e.cooldown = Math.max(0, (e.cooldown ?? 0) - dt);
    if (e.mode === 'telegraph' && s) {
      s.t += dt;
      const t = clamp(s.t / s.time, 0, 1);
      if (s.type === 'leap') {
        const lift = clamp((t - 0.45) / 0.55, 0, 1);
        if (lift > 0) {
          if (s.sx == null) {
            s.sx = e.x;
            s.sz = e.z;
          }
          const k = smooth(lift),
            nx = mix(s.sx, s.x, k),
            nz = mix(s.sz, s.z, k);
          e.x = nx;
          e.z = nz;
          e.y = this.ground(nx, nz);
        }
        e.hop = Math.sin(Math.PI * lift) * (2.2 + e.tier * 0.9);
        e.squash = lift > 0 ? mix(1.18, 0.9, lift) : mix(1, 0.7, smooth(t / 0.45));
      } else {
        e.squash = mix(1, 0.66, smooth(t));
        e.hop = t > 0.86 ? (t - 0.86) * 3.5 : 0;
      }
      if (s.type !== 'leap') {
        e.yaw += clamp(
          angleDelta(s.type === 'cone' || s.type === 'line' ? s.yaw : e.yaw, e.yaw),
          -dt * 10,
          dt * 10
        );
      }
      if (s.t >= s.time) {
        const ground = this.ground(p.x, p.z),
          airborne = p.y - ground > 0.95;
        if (!airborne && insideAttack(s, p.x, p.z)) this.hurtPlayer(controls, e, s.damage);
        this.marks.push({ ...s, progress: 1, flash: 0.22, tier: e.tier });
        this.cue({ kind: 'slam', tier: e.tier, attack: s.type, x: s.x, z: s.z });
        e.mode = 'strike';
        e.timer = 0.3 + e.tier * 0.08;
        e.dash =
          s.type === 'line'
            ? {
                sx: e.x,
                sz: e.z,
                ex: s.x + Math.sin(s.yaw) * Math.max(0, s.radius - bodyRadius(e)),
                ez: s.z + Math.cos(s.yaw) * Math.max(0, s.radius - bodyRadius(e)),
                t: 0
              }
            : null;
        if (e.dash) e.timer = 0.42;
        e.strike = null;
        e.squash = 1.22;
        e.hop = 0;
        e.cooldown = type.cooldown;
      }
      return true;
    }
    if (e.mode === 'strike') {
      e.timer = Math.max(0, e.timer - dt);
      if (e.dash) {
        const d0 = e.dash,
          k = smooth(1 - e.timer / 0.42),
          nx = mix(d0.sx, d0.ex, k),
          nz = mix(d0.sz, d0.ez, k);
        this.move(e, nx - e.x, nz - e.z);
        if (e.timer <= 0) e.dash = null;
      }
      e.squash = mix(1.22, 1, smooth(1 - e.timer / 0.4));
      e.hop = 0;
      if (e.timer <= 0) {
        e.mode = 'recover';
        e.timer = 0.55;
      }
      return true;
    }
    if (e.mode === 'recover' || e.mode === 'hurt') return false;
    if (!e.aggro || e.cooldown > 0 || e.hp <= 0) return false;
    // Choose the next move that can reach the player from here.
    const options = type.attacks.filter(a =>
      a.type === 'line'
        ? d >= a.min && d < a.radius * 0.8
        : a.type === 'leap'
          ? d >= a.min && d <= a.max
          : a.type === 'ring'
            ? d < a.radius * 0.9
            : a.type === 'cone'
              ? d < a.radius * 0.85
              : d < a.radius * 0.78 + bodyExtra(e) * 0.3
    );
    if (!options.length) return false;
    const a = options[e.attackIndex++ % options.length],
      yaw = Math.atan2(p.x - e.x, p.z - e.z);
    const centre = a.type === 'leap' ? { x: p.x, z: p.z } : { x: e.x, z: e.z };
    e.strike = {
      type: a.type === 'leap' ? 'slam' : a.type,
      move: a.type,
      x: centre.x,
      z: centre.z,
      yaw,
      half: a.type === 'line' ? a.width / 2 : (a.half ?? Math.PI),
      inner: a.inner ?? 0,
      radius: a.radius,
      time: a.time,
      damage: a.damage,
      t: 0
    };
    if (a.type === 'leap') e.strike.type = 'leap';
    e.mode = 'telegraph';
    this.cue({ kind: 'telegraph', tier: e.tier, attack: a.type, x: e.x, z: e.z });
    return true;
  }
  // Ground markers currently on screen: active warnings and brief strike flashes.
  telegraphs() {
    const out = [];
    for (const e of this.active) {
      const s = e.strike;
      if (e.hp > 0 && e.mode === 'telegraph' && s)
        out.push({
          ...s,
          type: s.type === 'leap' ? 'slam' : s.type,
          progress: clamp(s.t / s.time, 0, 1),
          flash: 0,
          tier: e.tier
        });
    }
    for (const m of this.marks) out.push({ ...m, type: m.type === 'leap' ? 'slam' : m.type });
    return out;
  }
}
export function unpackSlime(data) {
  const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const out = [],
    colors = {
      SlimeBody: [0.065, 0.48, 0.28],
      SlimeTooth: [0.92, 0.87, 0.69],
      SlimeEyes: [0.025, 0.035, 0.045]
    };
  for (const p of data.primitives) {
    const pos = bytes(p.positions),
      no = bytes(p.normals),
      ids = bytes(p.faces),
      v = new DataView(pos.buffer),
      n = new Int8Array(no.buffer);
    if (
      pos.length !== p.vertices * 6 ||
      no.length !== p.vertices * 3 ||
      ids.length !== p.indices ||
      ids.some(i => i >= p.vertices)
    )
      throw Error('Invalid slime mesh');
    for (const i of ids) {
      const a = [0, 1, 2].map(k => v.getInt16(i * 6 + k * 2, true) * data.scale);
      a[1] -= 0.0179886;
      a[2] += p.material === 'SlimeEyes' ? 0.044 : p.material === 'SlimeTooth' ? 0.025 : 0;
      out.push(
        ...a,
        ...[0, 1, 2].map(k => n[i * 3 + k] / 127),
        ...colors[p.material],
        p.material === 'SlimeBody' ? 1 : 0
      );
    }
  }
  return new Float32Array(out);
}
