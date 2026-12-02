import { stickVector, clamp } from './input-math.js';
export const isTouchDevice = () =>
  matchMedia('(pointer: coarse)').matches ||
  (navigator.maxTouchPoints > 0 && matchMedia('(hover: none)').matches);
export class TouchControls {
  constructor(canvas, controls, enabled = isTouchDevice()) {
    this.canvas = canvas;
    this.controls = controls;
    this.enabled = enabled;
    this.axes = { x: 0, y: 0 };
    this.jump = false;
    this.sprint = false;
    this.looks = new Map();
    this.stickId = null;
    this.active = false;
    this.holds = new Map();
    this.sprintPointer = null;
    if (!enabled) return;
    this.panel = document.getElementById('touch-controls');
    this.stick = document.getElementById('touch-stick');
    this.knob = document.getElementById('touch-knob');
    this.runButton = document.getElementById('touch-run');
    this.jumpButton = document.getElementById('touch-jump');
    document.body.classList.add('touch-device');
    canvas.style.touchAction = 'none';
    const release = e => {
      if (e.pointerId === this.stickId) this.resetStick();
    };
    // A new finger on the stick always takes it over. If the previous finger's
    // pointerup/pointercancel never arrived (iOS can drop them after system
    // gestures, alerts or the settings dialog), the stick would otherwise stay
    // stuck on the old pointer and ignore every new touch.
    this.stick.addEventListener('pointerdown', e => {
      if (!this.active) return;
      e.preventDefault();
      this.stickId = e.pointerId;
      this.stick.setPointerCapture(e.pointerId);
      this.updateStick(e);
    });
    this.stick.addEventListener('pointermove', e => {
      if (e.pointerId === this.stickId) {
        e.preventDefault();
        this.updateStick(e);
      }
    });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'])
      this.stick.addEventListener(name, release);
    // The end of the stick's pointer may be delivered elsewhere once capture is lost.
    for (const name of ['pointerup', 'pointercancel'])
      window.addEventListener(name, release, { capture: true, passive: true });
    // Safety net: when no finger is on the screen, nothing can be held. Touch events
    // follow the pointer events, so this only clears what the pointer events missed.
    for (const name of ['touchend', 'touchcancel'])
      document.addEventListener(
        name,
        e => {
          if (!e.touches.length) this.releasePointers();
        },
        { capture: true, passive: true }
      );
    // A second (non-primary) touch may press Sprint while the first holds the stick.
    // Do not depend on synthesized click, which may be suppressed by a multi-touch gesture.
    const toggleSprint = () => {
      if (!this.active) return;
      this.sprint = !this.sprint;
      this.runButton.setAttribute('aria-pressed', String(this.sprint));
    };
    this.runButton.addEventListener('pointerdown', e => {
      if (!this.active || this.sprintPointer !== null || (e.pointerType === 'mouse' && e.button !== 0))
        return;
      e.preventDefault();
      this.sprintPointer = e.pointerId;
      this.runButton.setPointerCapture(e.pointerId);
      toggleSprint();
    });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'])
      this.runButton.addEventListener(name, e => {
        if (e.pointerId === this.sprintPointer) this.sprintPointer = null;
      });
    // Keyboard/assistive activation only; a pointer-generated click must not toggle twice.
    this.runButton.addEventListener('click', e => {
      if (e.detail === 0 && !e.pointerType) toggleSprint();
    });
    this.bindHold(this.jumpButton, 'jump');
    this.attackButton = document.getElementById('touch-attack');
    this.attackButton?.addEventListener('pointerdown', e => {
      if (!this.active || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      controls.requestAttack?.();
    });
    this.attackButton?.addEventListener('click', e => {
      if (this.active && e.detail === 0 && !e.pointerType) controls.requestAttack?.();
    });
    canvas.addEventListener('pointerdown', e => {
      if (!this.active || e.pointerType === 'mouse') return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      this.looks.set(e.pointerId, { x: e.clientX, y: e.clientY });
    });
    canvas.addEventListener('pointermove', e => {
      const p = this.looks.get(e.pointerId);
      if (!p) return;
      e.preventDefault();
      if (this.looks.size === 1) {
        controls.look.yaw -= (e.clientX - p.x) * 0.0045;
        controls.look.pitch = clamp(controls.look.pitch - (e.clientY - p.y) * 0.0045, -1.55, 1.55);
      } else if (this.looks.size === 2) {
        const other = [...this.looks.entries()].find(([id]) => id !== e.pointerId)[1];
        const before = Math.hypot(p.x - other.x, p.y - other.y),
          after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
        if (before > 8 && after > 8) controls.distance = (controls.distance * before) / after;
      }
      this.looks.set(e.pointerId, { x: e.clientX, y: e.clientY });
    });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'])
      canvas.addEventListener(name, e => this.looks.delete(e.pointerId));
    window.addEventListener('blur', () => this.reset());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.reset();
    });
  }
  bindHold(button, key) {
    button.addEventListener('pointerdown', e => {
      if (!this.active || this.holds.has(key)) return;
      e.preventDefault();
      this.holds.set(key, e.pointerId);
      button.setPointerCapture(e.pointerId);
      this[key] = true;
      button.classList.add('held');
    });
    const release = e => {
      if (e.pointerId !== this.holds.get(key)) return;
      this.holds.delete(key);
      this[key] = false;
      button.classList.remove('held');
    };
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'])
      button.addEventListener(name, release);
  }
  updateStick(e) {
    const b = this.stick.getBoundingClientRect(),
      v = stickVector(e.clientX - b.left - b.width / 2, e.clientY - b.top - b.height / 2, b.width * 0.32);
    this.axes = { x: v.x, y: v.y };
    this.knob.style.transform = `translate(${v.knobX}px,${v.knobY}px)`;
  }
  resetStick() {
    this.stickId = null;
    this.axes = { x: 0, y: 0 };
    if (this.knob) this.knob.style.transform = 'translate(0px,0px)';
  }
  // Forget every finger (stick, camera drag, held buttons) but keep the Sprint toggle.
  releasePointers() {
    if (this.stickId !== null) this.resetStick();
    this.looks.clear();
    for (const key of this.holds.keys()) this[key] = false;
    this.holds.clear();
    this.sprintPointer = null;
    this.jumpButton?.classList.remove('held');
  }
  reset() {
    this.resetStick();
    this.looks.clear();
    this.holds.clear();
    this.sprintPointer = null;
    this.jump = this.sprint = false;
    this.runButton?.setAttribute('aria-pressed', 'false');
    this.jumpButton?.classList.remove('held');
  }
  show() {
    if (!this.enabled) return;
    this.active = true;
    this.panel.hidden = false;
  }
}
