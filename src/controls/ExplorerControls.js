import { AttackAssist } from '../engine/attack-assist.js';
import { ClickAttack } from './attack-input.js';
import { SwordCombat } from '../engine/sword-combat.js';
import { blocksAt, supportAt, resolveLandmarkMove } from '../world/landmarks.js';
import { Vec3, clamp } from '../engine/math.js';
import { WORLD_SIZE } from '../world/config.js';
import { LookControls } from './LookControls.js';
import { TouchControls } from './TouchControls.js';
import {
  movementInput,
  CAMERA_DISTANCE,
  clampCameraDistance,
  approachVelocity,
  turnHeading
} from './input-math.js';
import { GAIT_SPEED } from '../engine/avatar-motion.js';
import { waterLevelAt, wadeSpeed, restrictWading, FootRipples } from '../engine/wading.js';
import { JUMP_SPEED, GRAVITY } from '../engine/jump-timing.js';

export class ExplorerControls {
  constructor(camera, dom, world) {
    this.camera = camera;
    this.world = world;
    this.dom = dom;
    this.look = new LookControls(dom);
    this.mode = 'walk';
    this._distance = CAMERA_DISTANCE.default;
    this.onDistanceChange = null;
    this.speed = 0;
    this.position = new Vec3();
    this.velocity = new Vec3();
    this.target = new Vec3();
    this.desired = new Vec3();
    this.heading = 0;
    this.frameDistance = 0;
    this.ripples = new FootRipples();
    this.combat = new SwordCombat();
    this.attackAssist = new AttackAssist();
    this.enemyCombat = null;
    this.clickAttack = new ClickAttack();
    this.hurt = { time: 0, duration: 0.46, dx: 0, dz: 0, force: 0 };
    this.impactEnergy = 0;
    this.impactClock = 0;
    this.impactEnabled = true;
    this.vy = 0;
    this.airborneFromJump = false;
    this.onGround = true;
    this.jumpHeld = false;
    this.touch = new TouchControls(dom, this);
    const clickAllowed = () => this.look.enabled && this.look.locked;
    dom.addEventListener('pointerdown', e => this.clickAttack.down(e, clickAllowed()));
    document.addEventListener('mousemove', e => this.clickAttack.move(e));
    document.addEventListener('pointerup', e => {
      if (this.clickAttack.up(e, clickAllowed())) this.requestAttack();
    });
    for (const name of ['pointercancel', 'pointerlockchange', 'visibilitychange'])
      document.addEventListener(name, () => this.clickAttack.reset());
    window.addEventListener('blur', () => this.clickAttack.reset());
    document.addEventListener('keydown', e => {
      if (
        e.code === 'KeyX' &&
        !e.repeat &&
        this.look.enabled &&
        !e.target?.closest?.('input,select,button,textarea,dialog')
      )
        this.requestAttack();
    });
    dom.addEventListener(
      'wheel',
      e => {
        if (this.look.enabled) {
          this.distance = this.distance * Math.exp(e.deltaY * 0.001);
          e.preventDefault();
        }
      },
      { passive: false }
    );
    document.addEventListener('keydown', e => {
      if (['Space', 'ArrowUp', 'ArrowDown'].includes(e.code) && this.look.locked) e.preventDefault();
    });
    window.addEventListener('blur', () => {
      this.look.keys.clear();
      this.jumpHeld = false;
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.look.keys.clear();
        this.jumpHeld = false;
      }
    });
    document.addEventListener('pointerlockchange', () => {
      if (!this.look.locked) this.look.keys.clear();
    });
  }
  receiveHit(dx, dz, lethal = false) {
    const h = this.hurt;
    h.duration = lethal ? 0.85 : 0.46;
    h.time = h.duration;
    h.dx = dx;
    h.dz = dz;
    h.force = lethal ? 6.6 : 5.5;
    h.entryPose = this.avatar?.rig?.lastPose ?? null;
    this.combat.interrupt();
    this.attackAssist.reset();
    this.velocity.set(0, 0, 0);
    this.impact(0.85);
  }
  impact(strength) {
    if (this.impactEnabled) this.impactEnergy = Math.max(this.impactEnergy, Math.min(1, strength));
  }
  requestAttack() {
    if (!this.look.enabled || this.hurt.time > 0) return false;
    return this.combat.request(this.onGround);
  }
  get distance() {
    return this._distance;
  }
  set distance(value) {
    const next = clampCameraDistance(value);
    if (next !== this._distance) {
      this._distance = next;
      this.onDistanceChange?.(next);
    }
  }
  ground(x, z) {
    return this.world.heightAt(x, z);
  }
  // Ground under an individual foot, including the top of a ruin block the player stands on.
  footGround(x, z) {
    return supportAt(this.world.features?.collision ?? [], x, z, this.position.y, this.ground(x, z));
  }
  cameraFloor(x, z) {
    return Math.max(this.ground(x, z), waterLevelAt(this.world, x, z));
  }
  spawn(x, z, yaw = 0, pitch = -0.12) {
    this.mode = 'walk';
    this.position.set(x, this.ground(x, z), z);
    this.heading = yaw + Math.PI;
    this.look.yaw = yaw;
    this.look.pitch = pitch;
    this.velocity.set(0, 0, 0);
    this.speed = 0;
    this.frameDistance = 0;
    this.vy = 0;
    this.airborneFromJump = false;
    this.onGround = true;
    this.jumpHeld = false;
    this.ripples.reset();
    this.combat.reset();
    this.attackAssist.reset();
    this.hurt.time = 0;
    this.hurt.entryPose = null;
    this.impactEnergy = 0;
    this.avatar?.reset();
    this.updateCamera(1, true);
  }
  updateCamera(dt, instant = false) {
    const pitch = clamp(this.look.pitch, -1.15, 0.65),
      yaw = this.look.yaw;
    this.look.pitch = pitch;
    this.target.copy(this.position);
    this.target.y += 1.35;
    this.desired
      .set(Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch))
      .multiplyScalar(this.distance)
      .add(this.target);
    const arm = this.desired.clone().sub(this.target);
    for (let i = 1; i <= 20; i++) {
      const t = i / 20,
        p = this.target.clone().addScaledVector(arm, t);
      if (
        p.y < this.cameraFloor(p.x, p.z) + 0.35 ||
        blocksAt(this.world.features?.collision ?? [], p.x, p.z, p.y - 0.15, 0.3, 0.15)
      ) {
        this.desired.copy(this.target).addScaledVector(arm, Math.max(0.12, (i - 1) / 20));
        break;
      }
    }
    this.desired.y = Math.max(this.desired.y, this.cameraFloor(this.desired.x, this.desired.z) + 0.35);
    this.camera.position.lerp(this.desired, instant ? 1 : 1 - Math.exp(-14 * dt));
    this.camera.position.y = Math.max(
      this.camera.position.y,
      this.cameraFloor(this.camera.position.x, this.camera.position.z) + 0.3
    );
    this.camera.lookAt(this.target);
    if (this.impactEnabled && this.impactEnergy > 0.002) {
      const k = this.impactEnergy * 0.105;
      const target = this.target
        .clone()
        .addScaledVector(this.camera.right, Math.sin(this.impactClock * 49) * k)
        .addScaledVector(this.camera.up, Math.sin(this.impactClock * 63 + 0.6) * k * 0.64);
      this.camera.lookAt(target);
    }
  }
  update(dt) {
    const k = this.look.keys,
      input = movementInput(k, this.touch.axes),
      sprint = k.has('ShiftLeft') || k.has('ShiftRight') || this.touch.sprint;
    const hurt = this.hurt,
      stagger = hurt.time > 0;
    this.impactClock += dt;
    this.impactEnergy *= Math.exp(-dt * 11);
    if (!this.impactEnabled) this.impactEnergy = 0;
    const wasAttacking = this.combat.attacking;
    this.combat.update(dt, this.onGround, stagger ? 0 : Math.hypot(this.velocity.x, this.velocity.z));
    const direction = new Vec3(input.x, 0, -input.y).rotateY(this.look.yaw);
    const gait = this.avatar?.rig?.gaitSpeeds ?? GAIT_SPEED;
    const depth = Math.max(0, waterLevelAt(this.world, this.position.x, this.position.z) - this.position.y);
    // Human-like speed changes: a bounded push-off/braking force with a soft finish,
    // instead of an almost instantaneous exponential stop (running stops take several
    // steps; see LOCOMOTION_DYNAMICS).
    approachVelocity(
      this.velocity,
      direction.multiplyScalar(
        (stagger ? 0 : 1) *
          (sprint ? gait.sprint : k.has('KeyZ') ? gait.walk : gait.jog) *
          wadeSpeed(depth) *
          this.combat.movement
      ),
      dt
    );
    if (input.magnitude === 0 && this.velocity.length() < 0.04) this.velocity.set(0, 0, 0);
    const limit = WORLD_SIZE * 0.5 - 20;
    const oldX = this.position.x,
      oldZ = this.position.z;
    const colliders = this.world.features?.collision ?? [];
    // Sweep the authored lunge through the same collision/wading solver as
    // ordinary movement. No player translation driven by the skinned mesh.
    const committed = wasAttacking || this.combat.attacking;
    const avatarScale = this.avatar?.rig?.scale ?? 1.10153,
      waterSpeed = wadeSpeed(depth);
    const lunge = this.combat.rootDelta * avatarScale * waterSpeed;
    // Recovery clips step the feet back under the body; carry that root travel too.
    const recover =
      !committed && !stagger && this.combat.recovering
        ? Math.max(0, this.combat.rootDelta) * avatarScale * waterSpeed
        : 0;
    const aim = this.attackAssist.step(
      this.look.enabled ? this.enemyCombat : null,
      this.position,
      this.heading,
      this.combat,
      dt,
      lunge,
      avatarScale,
      waterSpeed
    );
    if (!stagger) this.heading = aim.heading;
    const kick = stagger ? (hurt.force * (1 - Math.exp(-dt * 7))) / 7 : 0;
    const dx = stagger
        ? hurt.dx * kick
        : committed
          ? Math.sin(this.heading) * aim.advance
          : this.velocity.x * dt + Math.sin(this.heading) * recover,
      dz = stagger
        ? hurt.dz * kick
        : committed
          ? Math.cos(this.heading) * aim.advance
          : this.velocity.z * dt + Math.cos(this.heading) * recover;
    if (stagger) {
      hurt.force *= Math.exp(-dt * 7);
      hurt.time = Math.max(0, hurt.time - dt);
      if (!hurt.time) hurt.entryPose = null;
    }
    const nx = clamp(this.position.x + dx, -limit, limit),
      nz = clamp(this.position.z + dz, -limit, limit);
    const [mx, mz] = resolveLandmarkMove(colliders, oldX, oldZ, nx, nz, this.position.y);
    let [wx, wz] = restrictWading(this.world, oldX, oldZ, mx, mz);
    if (Math.hypot(wx - mx, wz - mz) > 0.001) {
      const a = restrictWading(this.world, oldX, oldZ, mx, oldZ),
        b = restrictWading(this.world, oldX, oldZ, oldX, mz);
      for (const q of [a, b])
        if (
          Math.hypot(q[0] - oldX, q[1] - oldZ) > Math.hypot(wx - oldX, wz - oldZ) &&
          !blocksAt(colliders, q[0], q[1], this.position.y, 1.65)
        ) {
          [wx, wz] = q;
        }
    }
    this.position.x = wx;
    this.position.z = wz;
    this.frameDistance = Math.hypot(this.position.x - oldX, this.position.z - oldZ);
    const g = supportAt(
        colliders,
        this.position.x,
        this.position.z,
        this.position.y,
        this.ground(this.position.x, this.position.z)
      ),
      jump = k.has('Space') || this.touch.jump;
    if (jump && !this.jumpHeld && this.onGround && !stagger) {
      this.combat.update(0, false);
      this.vy = JUMP_SPEED;
      this.airborneFromJump = true;
      this.onGround = false;
    }
    this.jumpHeld = jump;
    if (this.onGround) {
      if (this.position.y - g > 0.35) {
        this.onGround = false;
        this.airborneFromJump = false;
        this.vy = 0;
      } else {
        this.position.y = g;
        this.vy = 0;
      }
    }
    if (!this.onGround) {
      this.vy -= GRAVITY * dt;
      this.position.y += this.vy * dt;
      if (this.position.y <= g) {
        this.position.y = g;
        this.vy = 0;
        this.airborneFromJump = false;
        this.onGround = true;
      }
    }
    this.speed = dt > 0 ? this.frameDistance / dt : 0;
    if (
      this.speed > 0.1 &&
      Math.hypot(this.velocity.x, this.velocity.z) > 0.1 &&
      !this.combat.attacking &&
      !stagger
    )
      this.heading = turnHeading(this.heading, Math.atan2(this.velocity.x, this.velocity.z), this.speed, dt);
    if (!this.onGround && this.combat.attacking) this.combat.update(0, false);
    const level = waterLevelAt(this.world, this.position.x, this.position.z);
    this.ripples.update(
      dt,
      this.position,
      this.heading,
      this.frameDistance,
      Math.max(0, level - this.position.y),
      this.onGround,
      level
    );
    this.avatar?.update(dt, stagger ? 0 : this.speed, this.onGround, this);
    this.updateCamera(dt);
  }
}
