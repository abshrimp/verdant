import { clamp } from './math.js';
// Convert the actual render matrix (including camera shake) into CSS pixels.
export function projectDamage(m, p, w, h) {
  const [x, y, z] = p;
  const cx = m[0] * x + m[4] * y + m[8] * z + m[12],
    cy = m[1] * x + m[5] * y + m[9] * z + m[13],
    cw = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (cw <= 0.1 || Math.abs(cx) > cw * 1.12 || Math.abs(cy) > cw * 1.12) return null;
  return [((cx / cw) * 0.5 + 0.5) * w, (0.5 - (cy / cw) * 0.5) * h];
}
export const DAMAGE_POOL = 24;
export function damageVisual(age, heavy = false, reduced = false) {
  const t = clamp(age / 1.06, 0, 1),
    pop = reduced ? 1 : 1 + 0.34 * Math.sin(Math.PI * clamp(age / 0.19, 0, 1)),
    rise = reduced ? 8 : 64 * (1 - (1 - t) ** 2);
  return { scale: pop * (heavy ? 1.18 : 1), rise, opacity: 1 - clamp((t - 0.65) / 0.35, 0, 1) };
}
export class CombatHUD {
  constructor(layer, vignette, flash, combo, options = {}) {
    this.layer = layer;
    this.vignette = vignette;
    this.flash = flash;
    this.combo = combo;
    this.reduced = options.reduced ?? false;
    this.entries = Array.from({ length: DAMAGE_POOL }, () => {
      const el = document.createElement('span');
      el.className = 'damage-number';
      el.hidden = true;
      layer.append(el);
      return { el, age: Infinity };
    });
    this.red = 0;
    this.gold = 0;
  }
  reset() {
    for (const e of this.entries) {
      e.age = Infinity;
      e.el.hidden = true;
    }
    this.red = this.gold = 0;
  }
  update(dt, events, matrix, width, height, battle) {
    for (const e of this.entries) e.age += dt;
    for (const event of events ?? []) {
      const e = this.entries.reduce((a, b) => (a.age >= b.age ? a : b));
      Object.assign(e, { age: 0, event });
      e.el.textContent = (event.kind === 'player' ? '−' : '') + event.damage;
      e.el.className =
        'damage-number ' +
        (event.kind === 'player' ? 'received' : event.heavy ? 'heavy' : 'dealt') +
        (event.killed ? ' finishing' : '');
      if (event.kind === 'player') this.red = Math.max(this.red, 0.7);
      else this.gold = Math.max(this.gold, event.killed ? 0.48 : event.heavy ? 0.32 : 0.18);
    }
    this.red *= Math.exp(-dt * 4.8);
    this.gold *= Math.exp(-dt * 9);
    this.vignette.style.opacity = String(this.reduced ? 0 : this.red);
    this.flash.style.opacity = String(this.reduced ? 0 : this.gold);
    for (const e of this.entries) {
      if (e.age >= 1.06 || !e.event) {
        e.el.hidden = true;
        continue;
      }
      const { event } = e,
        pos = projectDamage(matrix, [event.x, event.y + 0.43, event.z], width, height);
      if (!pos) {
        e.el.hidden = true;
        continue;
      }
      const v = damageVisual(e.age, event.heavy || event.killed, this.reduced);
      const offset = ((event.combo ?? 0) % 3) * 16 - 16;
      e.el.hidden = false;
      e.el.style.opacity = String(v.opacity);
      e.el.style.transform = `translate3d(${Math.round(pos[0] + offset)}px,${Math.round(pos[1] - v.rise)}px,0) translate(-50%,-50%) scale(${v.scale.toFixed(3)})`;
    }
    const n = battle.comboTime > 0 ? battle.comboHits : 0;
    this.combo.hidden = n < 2;
    if (n >= 2) {
      this.combo.textContent = `${n} HIT COMBO`;
      this.combo.style.opacity = String(clamp(battle.comboTime * 3, 0, 1));
    }
  }
}
