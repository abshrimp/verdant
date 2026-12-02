export const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
export function stickVector(dx, dy, radius, deadZone = 0.12) {
  const distance = Math.hypot(dx, dy);
  if (!distance || radius <= 0) return { x: 0, y: 0, knobX: 0, knobY: 0 };
  const limited = Math.min(distance, radius),
    ux = dx / distance,
    uy = dy / distance;
  const strength = clamp((limited / radius - deadZone) / (1 - deadZone), 0, 1);
  return { x: ux * strength, y: -uy * strength, knobX: ux * limited, knobY: uy * limited };
}
export function movementInput(keys, touch = { x: 0, y: 0 }) {
  let x = Number(keys.has('KeyD')) - Number(keys.has('KeyA')) + touch.x;
  let y = Number(keys.has('KeyW')) - Number(keys.has('KeyS')) + touch.y;
  const n = Math.hypot(x, y);
  if (n > 1) {
    x /= n;
    y /= n;
  }
  return { x, y, magnitude: Math.min(1, n) };
}
export function locomotionWeights(speed, gait = { walk: 1.25, jog: 2.7, sprint: 4.4 }) {
  // Blend overlapping clips rather than jumping between them at a threshold.
  const stops = [0, gait.walk, gait.jog, gait.sprint];
  const names = ['idle', 'walk', 'jog', 'sprint'];
  const w = { idle: 0, walk: 0, jog: 0, sprint: 0 };
  if (speed <= 0.08) {
    w.idle = 1;
    return w;
  }
  for (let i = 1; i < stops.length; i++)
    if (speed <= stops[i]) {
      const f = clamp((speed - stops[i - 1]) / (stops[i] - stops[i - 1]), 0, 1);
      w[names[i - 1]] = 1 - f;
      w[names[i]] = f;
      return w;
    }
  w.sprint = 1;
  return w;
}

export const CAMERA_DISTANCE = Object.freeze({ min: 1.8, max: 13, default: 5.5 });
export function clampCameraDistance(value) {
  return Number.isFinite(value)
    ? clamp(value, CAMERA_DISTANCE.min, CAMERA_DISTANCE.max)
    : CAMERA_DISTANCE.default;
}

// Bounded horizontal acceleration. A runner reaches jog speed in roughly two steps and
// needs several steps to stop (adult maximal running stop ≈ 0.7 s, Cesar & Sigward 2015);
// an exponential approach finishes the last part smoothly.
// Braking is kept crisp for responsive control (about a 0.25 s jog stop); the foot
// planting layer turns that into a short braking step instead of skating.
export const LOCOMOTION_DYNAMICS = Object.freeze({
  accel: 11,
  brake: 24,
  response: 10,
  brakeResponse: 16,
  maxTurn: 9.5,
  sprintTurn: 6,
  turnResponse: 11
});
export function approachVelocity(velocity, target, dt, d = LOCOMOTION_DYNAMICS) {
  const dx = target.x - velocity.x,
    dz = target.z - velocity.z,
    dv = Math.hypot(dx, dz);
  if (dv < 1e-9 || !(dt > 0)) return velocity;
  const speed = Math.hypot(velocity.x, velocity.z),
    goal = Math.hypot(target.x, target.z);
  const braking = goal < speed - 0.05 || velocity.x * target.x + velocity.z * target.z < 0;
  const step =
    Math.min(
      dv * (1 - Math.exp(-(braking ? (d.brakeResponse ?? d.response) : d.response) * dt)),
      (braking ? d.brake : d.accel) * dt
    ) / dv;
  velocity.x += dx * step;
  velocity.z += dz * step;
  if (goal === 0 && Math.hypot(velocity.x, velocity.z) < 0.04) {
    velocity.x = 0;
    velocity.z = 0;
  }
  return velocity;
}
// Body yaw follows the travel direction with a capped angular speed (slower at sprint).
export function turnHeading(heading, travel, speed, dt, d = LOCOMOTION_DYNAMICS) {
  const delta = Math.atan2(Math.sin(travel - heading), Math.cos(travel - heading));
  const limit = d.maxTurn + (d.sprintTurn - d.maxTurn) * clamp((speed - 2.5) / 3.5, 0, 1);
  const step = clamp(delta * (1 - Math.exp(-d.turnResponse * dt)), -limit * dt, limit * dt);
  return heading + step;
}
