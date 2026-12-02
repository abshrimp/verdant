// The same mean sea/lake level and bilinear bed as the water renderer.
// Do not fake a floor at the surface: deep water is a movement boundary.
export const MAX_WADE_DEPTH = 0.82;
export function waterLevelAt(world, x, z) {
  const l = world.lake;
  return Math.hypot(x - l.x, z - l.z) < l.radius * 1.6 ? Math.max(0, l.level) : 0;
}
export function waterDepthAt(world, x, z) {
  return Math.max(0, waterLevelAt(world, x, z) - world.heightAt(x, z));
}
export function wadeSpeed(depth) {
  const t = Math.max(0, Math.min(1, depth / MAX_WADE_DEPTH));
  return 1 - 0.62 * t * t * (3 - 2 * t);
}
export function restrictWading(world, x, z, nx, nz) {
  const initial = waterDepthAt(world, x, z),
    limit = Math.max(MAX_WADE_DEPTH, initial);
  // Sweep along the movement segment, including when sprinting / falling.
  // If already deep (e.g. a custom spawn), only movement towards shallower water is allowed.
  const n = Math.max(1, Math.ceil(Math.hypot(nx - x, nz - z) / 0.18));
  let last = 0;
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    if (waterDepthAt(world, x + (nx - x) * t, z + (nz - z) * t) > limit + 1e-6) {
      let lo = last,
        hi = t;
      for (let j = 0; j < 12; j++) {
        const m = (lo + hi) * 0.5;
        if (waterDepthAt(world, x + (nx - x) * m, z + (nz - z) * m) <= limit) lo = m;
        else hi = m;
      }
      return [x + (nx - x) * lo, z + (nz - z) * lo];
    }
    last = t;
  }
  return [nx, nz];
}
export class FootRipples {
  constructor() {
    this.events = [];
    this.distance = 0;
    this.clock = 0;
    this.side = 1;
  }
  reset() {
    this.events = [];
    this.distance = 0;
    this.clock = 0;
    this.side = 1;
  }
  update(dt, position, heading, moved, depth, grounded, level) {
    this.clock += dt;
    this.events = this.events.filter(r => this.clock - r.time < 2.5);
    if (!grounded || depth < 0.035 || moved < 0.001) {
      this.distance = 0;
      return;
    }
    this.distance += moved;
    if (this.distance >= 0.48) {
      this.distance %= 0.48;
      this.side *= -1;
      this.events.unshift({
        x: position.x + Math.cos(heading) * 0.13 * this.side,
        z: position.z - Math.sin(heading) * 0.13 * this.side,
        time: this.clock,
        level
      });
      this.events.length = Math.min(6, this.events.length);
    }
  }
  pack() {
    const out = new Float32Array(24);
    for (let i = 0; i < 6; i++) {
      const r = this.events[i];
      out.set(r ? [r.x, r.z, this.clock - r.time, r.level] : [0, 0, 99, 0], i * 4);
    }
    return out;
  }
}
