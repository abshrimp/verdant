// Frame pacing beyond the user's frame-rate cap, to keep heat down.
//
// - While a menu or the continue screen is open, and while nobody has touched
//   the controls for a while (and nothing is happening), run at 30 FPS.
// - If the 60 FPS cap cannot be held even at the lowest render scale for a few
//   seconds (typically thermal throttling), drop to 30 FPS for a minute, then
//   try 60 again.
//
// Mobile games do the same: lower the target frame rate when the device runs
// hot, rather than letting the frame rate wobble.

export const QUIET_FPS = 30;

export class FramePacer {
  constructor({ idleMs = 15000, windowMs = 1500, slowWindows = 4, coolMs = 60000 } = {}) {
    Object.assign(this, { idleMs, windowMs, slowWindows, coolMs });
    this.lastInput = -Infinity;
    this.coolUntil = -Infinity;
    this.slow = 0;
    this.sum = 0;
    this.count = 0;
    this.reason = 'none';
  }

  input(now) {
    this.lastInput = now;
  }

  get cooling() {
    return this.reason === 'cooling';
  }

  // setting: 60, 30 or 0 (unlimited). quiet: a menu or the continue screen is
  // open. active: the player moves, fights or is chased.
  cap(now, { setting, quiet = false, active = false }) {
    let reason = 'none';
    if (quiet) reason = 'menu';
    else if (now < this.coolUntil) reason = 'cooling';
    else if (!active && now - this.lastInput > this.idleMs) reason = 'idle';
    if (reason !== 'none' && setting && setting <= QUIET_FPS) reason = 'none';
    this.reason = reason;
    return { fps: reason === 'none' ? setting : QUIET_FPS, reason };
  }

  // Feed frame times while running at the user's cap. Returns true when the
  // pacer switched to cooling.
  observe(ms, now, { setting, atMinScale }) {
    if (setting !== 60 || this.reason !== 'none' || !atMinScale) {
      this.sum = this.count = this.slow = 0;
      return false;
    }
    this.sum += Math.min(ms, 250);
    this.count++;
    if (this.sum < this.windowMs) return false;
    const mean = this.sum / this.count;
    this.sum = this.count = 0;
    // Below about 48 FPS on average.
    this.slow = mean > (1000 / 60) * 1.25 ? this.slow + 1 : 0;
    if (this.slow < this.slowWindows) return false;
    this.slow = 0;
    this.coolUntil = now + this.coolMs;
    this.reason = 'cooling';
    return true;
  }
}
