// Full-screen island map, opened by tapping the minimap (or M). North up, the
// whole island at once: terrain, paths, ruins, strong enemies and the player.
import { mapColor } from './minimap.js';

export const WORLD_MAP_PX = 900;

// Island bounds (land plus a margin of sea), from the heightmap.
export function islandBounds(world, margin = 0.06) {
  const n = world.res,
    h = world.heights,
    step = Math.max(1, Math.floor(n / 256));
  let x0 = n,
    x1 = 0,
    z0 = n,
    z1 = 0;
  for (let j = 0; j < n; j += step)
    for (let i = 0; i < n; i += step)
      if (h[j * n + i] > 0) {
        x0 = Math.min(x0, i);
        x1 = Math.max(x1, i);
        z0 = Math.min(z0, j);
        z1 = Math.max(z1, j);
      }
  if (x1 < x0) return { x: 0, z: 0, half: world.size / 2 };
  const toWorld = i => (i / n - 0.5) * world.size;
  const cx = (toWorld(x0) + toWorld(x1)) / 2,
    cz = (toWorld(z0) + toWorld(z1)) / 2,
    half = (Math.max(toWorld(x1) - toWorld(x0), toWorld(z1) - toWorld(z0)) / 2) * (1 + margin);
  return { x: cx, z: cz, half: Math.min(half, world.size / 2) };
}

export class WorldMap {
  constructor(dialog, canvas, world) {
    this.dialog = dialog;
    this.canvas = canvas;
    this.world = world;
    this.ctx = canvas.getContext('2d');
    this.image = null;
    this.last = -Infinity;
  }
  get open() {
    return this.dialog.open;
  }
  bake() {
    const P = WORLD_MAP_PX,
      b = (this.bounds = islandBounds(this.world)),
      tile = document.createElement('canvas');
    tile.width = tile.height = P;
    const g = tile.getContext('2d'),
      img = g.createImageData(P, P),
      px = (b.half * 2) / P;
    for (let j = 0; j < P; j++)
      for (let i = 0; i < P; i++) {
        const rgb = mapColor(this.world, b.x - b.half + (i + 0.5) * px, b.z - b.half + (j + 0.5) * px, {
          step: px,
          contour: 100
        });
        img.data.set([...rgb, 255], (j * P + i) * 4);
      }
    g.putImageData(img, 0, 0);
    this.image = tile;
  }
  // Map area on the canvas (square, centred, as large as fits).
  layout() {
    const c = this.canvas,
      dpr = Math.min(2, devicePixelRatio || 1),
      w = Math.round(c.clientWidth * dpr),
      h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const side = Math.min(w, h) * 0.94;
    return { w, h, dpr, side, left: (w - side) / 2, top: (h - side) / 2 };
  }
  update(now, controls, battle, force = false) {
    if (!this.open || (!force && now - this.last < 150)) return;
    this.last = now;
    if (!this.image) this.bake();
    const { w, h, dpr, side, left, top } = this.layout(),
      b = this.bounds,
      k = side / (b.half * 2),
      g = this.ctx,
      at = (x, z) => [left + (x - (b.x - b.half)) * k, top + (z - (b.z - b.half)) * k];
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    g.save();
    g.beginPath();
    g.roundRect(left, top, side, side, 18 * dpr);
    g.clip();
    g.imageSmoothingEnabled = true;
    g.drawImage(this.image, left, top, side, side);
    for (const route of this.world.features?.routes ?? []) {
      g.beginPath();
      route.forEach((q, i) => (i ? g.lineTo(...at(q.x, q.z)) : g.moveTo(...at(q.x, q.z))));
      g.lineJoin = g.lineCap = 'round';
      g.strokeStyle = '#655b3cbb';
      g.lineWidth = 3.5 * dpr;
      g.stroke();
      g.strokeStyle = '#ecdbad';
      g.lineWidth = 1.6 * dpr;
      g.stroke();
    }
    g.fillStyle = '#e8d7a9';
    g.strokeStyle = '#413d33';
    g.lineWidth = 1.2 * dpr;
    for (const q of this.world.features?.sites ?? []) {
      const [x, z] = at(q.x, q.z),
        s = 5 * dpr;
      g.beginPath();
      g.moveTo(x, z - s);
      g.lineTo(x + s, z);
      g.lineTo(x, z + s);
      g.lineTo(x - s, z);
      g.closePath();
      g.fill();
      g.stroke();
    }
    for (const e of battle.active) {
      if (e.hp <= 0 || !e.tier) continue;
      const [x, z] = at(e.x, e.z);
      g.beginPath();
      g.arc(x, z, (3 + e.tier * 1.5) * dpr, 0, Math.PI * 2);
      g.fillStyle = ['', '#ff9a3d', '#b07cff', '#ff3b4e'][e.tier];
      g.fill();
      g.strokeStyle = '#592d2c';
      g.stroke();
    }
    g.restore();
    // Scale bar: 1 km.
    const km = 1000 * k,
      sx = left + 16 * dpr,
      sy = top + side - 18 * dpr;
    g.fillStyle = '#fff2c5';
    g.strokeStyle = '#26362f';
    g.lineWidth = 3 * dpr;
    g.beginPath();
    g.moveTo(sx, sy);
    g.lineTo(sx + km, sy);
    g.stroke();
    g.lineWidth = 1.5 * dpr;
    g.strokeStyle = '#fff2c5';
    g.stroke();
    g.font = `700 ${12 * dpr}px system-ui, sans-serif`;
    g.textBaseline = 'bottom';
    g.lineWidth = 3 * dpr;
    g.strokeStyle = '#26362f';
    g.strokeText('1 km', sx, sy - 4 * dpr);
    g.fillText('1 km', sx, sy - 4 * dpr);
    // Player: arrow in a ring so it is easy to find on a big map.
    const p = controls.position,
      [x, z] = at(p.x, p.z);
    g.save();
    g.translate(x, z);
    g.beginPath();
    g.arc(0, 0, 13 * dpr, 0, Math.PI * 2);
    g.fillStyle = '#fff2c533';
    g.strokeStyle = '#fff2c5';
    g.lineWidth = 2 * dpr;
    g.fill();
    g.stroke();
    g.rotate(Math.PI - (controls.heading || 0));
    g.scale(dpr * 1.25, dpr * 1.25);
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
