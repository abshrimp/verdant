// North-up map of the actual generated terrain, not a separate fictional map.
export const MAP_RADIUS = 120;
const SIZE = 160,
  EXTENT = MAP_RADIUS * 1.5,
  STEP = (EXTENT * 2) / SIZE;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export function mapPoint(x, z, center, radius = MAP_RADIUS) {
  return [(x - center.x) / radius, (z - center.z) / radius];
}
export function waterAt(world, x, z, h) {
  const L = world.lake;
  return h < 0 || (Math.hypot(x - L.x, z - L.z) < L.radius * 1.6 && h < L.level);
}
// step: sample spacing for shading and contours; contour: contour interval (m).
export function mapColor(world, x, z, { step = STEP, contour: interval = 10 } = {}) {
  if (Math.abs(x) >= world.size / 2 || Math.abs(z) >= world.size / 2) return [41, 79, 94];
  const h = world.heightAt(x, z),
    wet = waterAt(world, x, z, h);
  if (wet) {
    const L = world.lake,
      level = Math.hypot(x - L.x, z - L.z) < L.radius * 1.6 ? Math.max(0, L.level) : 0,
      d = clamp((level - h) / 22, 0, 1);
    return [Math.round(80 - 37 * d), Math.round(141 - 55 * d), Math.round(148 - 41 * d)];
  }
  const n = world.res,
    i = clamp(Math.floor((x / world.size + 0.5) * n), 0, n - 1),
    j = clamp(Math.floor((z / world.size + 0.5) * n), 0, n - 1),
    density = (world.density?.[j * n + i] ?? 0) / 255;
  const light = clamp(((world.heightAt(x - step, z - step) - h) * 2 * STEP) / step, -22, 22),
    L = world.lake,
    level = Math.hypot(x - L.x, z - L.z) < L.radius * 1.6 ? Math.max(0, L.level) : 0;
  const sand = 1 - clamp((h - level) / 2.7, 0, 1),
    rock = clamp((h - 540) / 350, 0, 1),
    contour = Math.floor(h / interval) !== Math.floor(world.heightAt(x + step, z) / interval) ? -9 : 0;
  const base = [134 - density * 66, 157 - density * 60, 100 - density * 42];
  return base.map((v, k) =>
    Math.round(
      clamp(
        (v * (1 - sand) + [206, 191, 145][k] * sand) * (1 - rock) +
          [169, 172, 169][k] * rock +
          light +
          contour,
        0,
        255
      )
    )
  );
}
export class Minimap {
  constructor(canvas, world) {
    this.canvas = canvas;
    this.world = world;
    this.ctx = canvas.getContext('2d');
    this.tile = document.createElement('canvas');
    this.tile.width = this.tile.height = SIZE;
    this.tileCtx = this.tile.getContext('2d');
    this.image = this.tileCtx.createImageData(SIZE, SIZE);
    this.center = null;
    this.last = -Infinity;
  }
  bake(p) {
    const x = Math.round(p.x / 30) * 30,
      z = Math.round(p.z / 30) * 30;
    this.center = { x, z };
    for (let j = 0; j < SIZE; j++)
      for (let i = 0; i < SIZE; i++) {
        const rgb = mapColor(this.world, x - EXTENT + (i + 0.5) * STEP, z - EXTENT + (j + 0.5) * STEP),
          k = (j * SIZE + i) * 4;
        this.image.data.set([...rgb, 255], k);
      }
    this.tileCtx.putImageData(this.image, 0, 0);
  }
  update(now, controls, battle) {
    if (now - this.last < 90) return;
    this.last = now;
    const p = controls.position,
      c = this.canvas;
    if (!this.ctx || !c.clientWidth) return;
    if (!this.center || Math.abs(p.x - this.center.x) > 34 || Math.abs(p.z - this.center.z) > 34)
      this.bake(p);
    const size = Math.round(c.clientWidth * Math.min(2, devicePixelRatio || 1));
    if (c.width !== size || c.height !== size) c.width = c.height = size;
    const g = this.ctx,
      r = size / 2,
      k = r / MAP_RADIUS;
    g.setTransform(1, 0, 0, 1, r, r);
    g.clearRect(-r, -r, size, size);
    g.save();
    g.beginPath();
    g.arc(0, 0, r, 0, 2 * Math.PI);
    g.clip();
    const project = (x, z) => [(x - p.x) * k, (z - p.z) * k];
    const [tx, tz] = project(this.center.x - EXTENT, this.center.z - EXTENT);
    g.imageSmoothingEnabled = true;
    g.drawImage(this.tile, tx, tz, EXTENT * 2 * k, EXTENT * 2 * k);
    for (const route of this.world.features?.routes ?? []) {
      g.beginPath();
      route.forEach((q, i) => {
        const a = project(q.x, q.z);
        i ? g.lineTo(...a) : g.moveTo(...a);
      });
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.strokeStyle = '#655b3cbb';
      g.lineWidth = 4;
      g.stroke();
      g.strokeStyle = '#ecdbad';
      g.lineWidth = 2;
      g.stroke();
    }
    g.fillStyle = '#e8d7a9';
    g.strokeStyle = '#413d33';
    for (const q of this.world.features?.sites ?? []) {
      const [x, z] = project(q.x, q.z);
      if (Math.hypot(x, z) > r - 9) continue;
      g.beginPath();
      g.moveTo(x, z - 5);
      g.lineTo(x + 5, z);
      g.lineTo(x, z + 5);
      g.lineTo(x - 5, z);
      g.closePath();
      g.fill();
      g.stroke();
    }
    for (const e of battle.active) {
      if (e.hp <= 0) continue;
      const [x, z] = project(e.x, e.z);
      if (Math.hypot(x, z) > r - 5) continue;
      g.beginPath();
      const tier = e.tier ?? 0;
      g.arc(x, z, (e.aggro ? 3.5 : 2.5) + tier * 1.3, 0, Math.PI * 2);
      g.fillStyle = tier ? ['', '#ff9a3d', '#b07cff', '#ff3b4e'][tier] : e.aggro ? '#ff8570' : '#f6ad81';
      g.fill();
      g.strokeStyle = '#592d2c';
      g.lineWidth = 1;
      g.stroke();
    }
    const heading = controls.heading || 0;
    g.rotate(Math.PI - heading);
    g.beginPath();
    g.moveTo(0, -9);
    g.lineTo(6, 6);
    g.lineTo(0, 3);
    g.lineTo(-6, 6);
    g.closePath();
    g.fillStyle = '#fff2c5';
    g.strokeStyle = '#473a20';
    g.lineWidth = 1.6;
    g.fill();
    g.stroke();
    g.restore();
  }
}
