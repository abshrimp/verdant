import { clamp } from '../engine/math.js';
// Pointer lock is used only for camera look. No free-flight movement.
export class LookControls {
  constructor(dom) {
    this.yaw = 0;
    this.pitch = 0;
    this.keys = new Set();
    this.locked = false;
    this.enabled = true;
    dom.addEventListener('pointerdown', e => {
      if (
        this.enabled &&
        e.pointerType === 'mouse' &&
        e.button === 0 &&
        document.pointerLockElement !== dom &&
        typeof dom.requestPointerLock === 'function'
      ) {
        try {
          Promise.resolve(dom.requestPointerLock()).catch(console.warn);
        } catch (e) {
          console.warn(e);
        }
      }
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === dom;
      document.body.classList.toggle('pointer-locked', this.locked);
      if (!this.locked) this.keys.clear();
    });
    document.addEventListener('mousemove', e => {
      if (!this.locked || !this.enabled) return;
      this.yaw -= e.movementX * 0.0022;
      this.pitch = clamp(this.pitch - e.movementY * 0.0022, -1.55, 1.55);
    });
    document.addEventListener('keydown', e => {
      if (!this.enabled || e.target?.closest?.('input,select,button,textarea,dialog')) return;
      this.keys.add(e.code);
    });
    document.addEventListener('keyup', e => this.keys.delete(e.code));
  }
  setEnabled(enabled) {
    this.enabled = enabled;
    this.keys.clear();
    if (!enabled && this.locked) document.exitPointerLock?.();
  }
}
