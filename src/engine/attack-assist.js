import { clamp } from './math.js';
import { ATTACKS, rootProgress } from './sword-combat.js';
export const ATTACK_ASSIST = Object.freeze({
  acquire: 3.0,
  retain: 3.5,
  extra: 1.35,
  range: 1.12,
  stop: 0.78,
  turn: 22,
  cutTurn: 12,
  approachSpeed: 7.2
});
export const angleDelta = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
export class AttackAssist {
  constructor() {
    this.reset();
  }
  reset() {
    this.serial = -1;
    this.target = null;
    this.extraUsed = 0;
  }
  // Live enemy references; camera orientation is independent of aim.
  step(battle, position, heading, combat, dt, root, scale, speedFactor) {
    if (!battle || !combat.attacking) {
      this.reset();
      return { heading, advance: root };
    }
    if (this.serial !== combat.serial) {
      this.serial = combat.serial;
      this.extraUsed = 0;
      this.target = null;
    }
    const a = ATTACKS[combat.index],
      phase = combat.phase;
    const hit = this.target && battle.lastSerial === combat.serial && battle.hitSet.has(this.target.id);
    if (hit || phase > a.cut[1]) return { heading, advance: root };
    this.target = battle.aimTarget(position, heading, this.target);
    const e = this.target;
    if (!e) return { heading, advance: root };
    // Large enemies: measure to their body surface, not their centre.
    const reach = Math.max(0, (1.23 * ((e.scale ?? 0.52) - 0.52)) / Math.sqrt(0.63));
    const dx = e.x - position.x,
      dz = e.z - position.z,
      d = Math.hypot(dx, dz) - reach;
    if (d < 0.001) return { heading, advance: 0 };
    const goal = Math.atan2(dx, dz),
      delta = angleDelta(goal, heading),
      rate = phase < a.cut[0] ? ATTACK_ASSIST.turn : ATTACK_ASSIST.cutTurn;
    heading += clamp(delta, -rate * dt, rate * dt);
    const aligned = Math.max(0, Math.cos(angleDelta(goal, heading)));
    const remaining =
      Math.max(
        0,
        rootProgress(combat.index, Math.min(1, a.impact + 0.08)) - rootProgress(combat.index, phase)
      ) *
      scale *
      speedFactor;
    // Pay for assisted movement even if a collider blocks it. No teleport.
    const need = Math.max(0, d - ATTACK_ASSIST.range - root - remaining);
    const extra =
      phase <= a.impact + 0.02 && aligned > 0.86
        ? Math.max(
            0,
            Math.min(
              ATTACK_ASSIST.extra - this.extraUsed,
              need,
              ATTACK_ASSIST.approachSpeed * dt * speedFactor
            )
          )
        : 0;
    this.extraUsed += extra;
    const advance = Math.min(Math.max(0, d - ATTACK_ASSIST.stop), root + extra) * aligned;
    return { heading, advance };
  }
}
