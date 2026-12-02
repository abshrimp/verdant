// Commit only on a short, stationary primary mouse release while pointer lock
// is active. Never attack on pointerdown, touch contact, drag or long hold.
export class ClickAttack {
  constructor() {
    this.reset();
  }
  reset() {
    this.press = null;
  }
  down(e, allowed) {
    this.reset();
    if (allowed && e.pointerType === 'mouse' && e.button === 0)
      this.press = { id: e.pointerId, time: e.timeStamp, travel: 0 };
  }
  move(e) {
    if (this.press) this.press.travel += Math.hypot(e.movementX || 0, e.movementY || 0);
  }
  up(e, allowed) {
    const p = this.press;
    this.reset();
    return !!(
      allowed &&
      p &&
      e.pointerId === p.id &&
      e.button === 0 &&
      e.timeStamp >= p.time &&
      e.timeStamp - p.time <= 280 &&
      p.travel <= 6
    );
  }
}
