// Browser chrome cannot be hidden by a script on iPhone. Let a real vertical
// swipe scroll the page from the guide. Retain the root scroll range afterwards:
// removing it clamps scrollY to zero and can immediately reveal the browser UI.
// Never reparent the canvas.
export const appleMobile = (ua = '', platform = '', touch = 0) =>
  /iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && touch > 1);
export const standalone = () =>
  navigator.standalone === true ||
  matchMedia('(display-mode: standalone)').matches ||
  matchMedia('(display-mode: fullscreen)').matches;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
// Debounce reopening only; successful expansion needs no settle delay.
export const TOOLBAR_REOPEN_SETTLE_MS = 350;
export function toolbarRunway({ ios, landscape, installed, fullscreen }) {
  return ios && landscape && !installed && !fullscreen;
}
export function chromeState({
  ios,
  landscape,
  installed,
  fullscreen,
  visible,
  largest,
  screenShort,
  chrome,
  previous = false
}) {
  if (!toolbarRunway({ ios, landscape, installed, fullscreen }) || !(visible > 0)) return false;
  // lvh measures the browser's own large viewport, including iOS Chrome's
  // persistent top bar. Fall back to the reference demo's screen-height test.
  const ceiling = screenShort > 0 ? screenShort - (chrome ? 20 : 0) : Infinity;
  const target = Math.min(largest > 0 ? largest : ceiling, ceiling);
  // Offset can change during scrolling; it is not additional usable height.
  return Number.isFinite(target) && target - visible > (previous ? 5 : 15);
}
export function hudLayout(width, height, touch, preference = 1, safe = {}) {
  const w = Math.max(1, width - (safe.left || 0) - (safe.right || 0)),
    h = Math.max(1, height - (safe.top || 0) - (safe.bottom || 0));
  const pref = clamp(Number.isFinite(preference) ? preference : 1, 0.7, 1.3),
    portrait = height > width;
  const margin = clamp(Math.round(Math.min(w, h) * 0.035), 6, 18);
  const scale = clamp(Math.min(w / 360, h / (portrait ? 470 : 340)), 0.68, 1.12) * pref;
  const map = Math.max(44, Math.floor(Math.min(140 * scale, w * 0.31, h * (touch ? 0.28 : 0.39), w - 100)));
  const gap = clamp(Math.round(8 * scale), 4, 10);
  let small = clamp(Math.round(56 * scale), 44, 72),
    attack = clamp(Math.round(72 * scale), 48, 92),
    stick = clamp(Math.round(112 * scale), 68, 146);
  // Fit both independent touch clusters even on 280px split-screen layouts.
  const available = w - 2 * margin - 2 * gap - 8;
  if (stick + 2 * small + attack > available) {
    let k = available / (stick + 2 * small + attack);
    stick = Math.max(48, Math.floor(stick * k));
    small = Math.max(36, Math.floor(small * k));
    attack = Math.max(40, Math.floor(attack * k));
  }
  if (touch && h < 330) {
    stick = Math.min(stick, Math.max(48, Math.floor(h * 0.3)));
    attack = Math.min(attack, Math.max(44, Math.floor(h * 0.27)));
    small = Math.min(small, attack);
  }
  const settings = clamp(Math.round(44 * scale), 40, 58);
  const bar = Math.max(
    88,
    Math.floor(
      Math.min(435 * scale, w - 2 * margin - 22, touch ? (portrait ? w * 0.72 : w * 0.46) : w * 0.43) *
        (touch ? 0.84 : 1)
    )
  );
  const text = clamp(scale, 0.78, 1.35);
  return {
    margin,
    map,
    gap,
    small,
    attack,
    stick,
    settings,
    bar,
    text,
    scale,
    portrait,
    compact: h < 300 || w < 350,
    help: !touch && w >= 900 && h >= 420
  };
}
// True while the page itself is pinch-zoomed (the game should never be).
export const pageZoomed = (scale = window.visualViewport?.scale ?? 1) => scale > 1.01;
// Snap a pinch-zoomed page back to 1x. Safari re-applies the viewport limits
// when the meta tag changes; the horizontal pan offset is cleared as well.
export function resetPageZoom(doc = document, win = window) {
  const meta = doc.querySelector('meta[name="viewport"]');
  if (meta && pageZoomed(win.visualViewport?.scale ?? 1)) {
    const content = meta.getAttribute('content');
    meta.setAttribute('content', content.replace('maximum-scale=1.0', 'maximum-scale=1.01'));
    win.requestAnimationFrame(() => meta.setAttribute('content', content));
  }
  if (win.scrollX) win.scrollTo(0, win.scrollY);
}
export function installZoomGuard() {
  // Safari may ignore the viewport zoom limits. Block native multi-touch
  // gestures while retaining Pointer Events used for in-game camera pinch.
  // If a zoom slips through anyway, stop blocking so the player can pinch back
  // out, and snap back to 1x as soon as the fingers lift.
  for (const type of ['gesturestart', 'gesturechange', 'gestureend'])
    document.addEventListener(
      type,
      e => {
        if (e.cancelable && !pageZoomed()) e.preventDefault();
      },
      { passive: false }
    );
  let fingers = 0,
    settle = 0;
  const snapBack = () => {
    clearTimeout(settle);
    settle = setTimeout(() => {
      if (!fingers) resetPageZoom();
    }, 250);
  };
  window.visualViewport?.addEventListener('resize', snapBack, { passive: true });
  window.addEventListener('scroll', () => window.scrollX && snapBack(), { passive: true });
  for (const type of ['touchstart', 'touchend', 'touchcancel'])
    document.addEventListener(
      type,
      e => {
        fingers = e.touches.length;
        if (!fingers) snapBack();
      },
      { capture: true, passive: true }
    );
  let start = null,
    lastTap = null;
  document.addEventListener(
    'touchstart',
    e => {
      if (e.touches.length !== 1) {
        start = null;
        lastTap = null;
        if (e.cancelable && !pageZoomed()) e.preventDefault();
        return;
      }
      const t = e.touches[0];
      start = { x: t.clientX, y: t.clientY, time: e.timeStamp };
    },
    { passive: false }
  );
  document.addEventListener(
    'touchmove',
    e => {
      if (e.touches.length > 1) {
        start = null;
        lastTap = null;
        if (e.cancelable && !pageZoomed()) e.preventDefault();
      } else if (start && Math.hypot(e.touches[0].clientX - start.x, e.touches[0].clientY - start.y) > 12)
        start = null;
    },
    { passive: false }
  );
  // Some WebKit versions still synthesize a zoom after two quick taps. Cancel
  // the second native touchend only; game buttons are driven by pointerdown.
  document.addEventListener(
    'touchend',
    e => {
      const t = e.changedTouches[0],
        now = e.timeStamp;
      if (
        !start ||
        !t ||
        e.touches.length ||
        now - start.time > 260 ||
        Math.hypot(t.clientX - start.x, t.clientY - start.y) > 12
      ) {
        start = null;
        lastTap = null;
        return;
      }
      if (
        lastTap &&
        now - lastTap.time < 330 &&
        Math.hypot(t.clientX - lastTap.x, t.clientY - lastTap.y) < 24
      ) {
        if (e.cancelable) e.preventDefault();
        lastTap = null;
      } else lastTap = { x: t.clientX, y: t.clientY, time: now };
      start = null;
    },
    { passive: false }
  );
  document.addEventListener(
    'touchcancel',
    () => {
      start = lastTap = null;
    },
    { passive: true }
  );
  document.addEventListener(
    'dblclick',
    e => {
      if (e.cancelable) e.preventDefault();
    },
    { passive: false }
  );
  // Desktop trackpad pinch produces ctrl+wheel, not a regular camera wheel.
  document.addEventListener(
    'wheel',
    e => {
      if (e.ctrlKey && e.cancelable) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    { capture: true, passive: false }
  );
}
export class GameViewport {
  constructor({ touch, onChange = () => {}, onGuide = () => {} }) {
    this.touch = touch;
    this.onChange = onChange;
    this.onGuide = onGuide;
    this.root = document.documentElement;
    this.shell = document.getElementById('game-shell');
    this.guide = document.getElementById('viewport-guide');
    this.probe = document.getElementById('viewport-probe');
    this.safeProbe = document.getElementById('safe-probe');
    this.ios = appleMobile(navigator.userAgent, navigator.platform, navigator.maxTouchPoints);
    this.chrome = /CriOS/i.test(navigator.userAgent);
    this.ready = false;
    this.modal = false;
    this.showing = false;
    this.skipped = false;
    this.lastOrientation = null;
    this.pending = 0;
    this.preference = 1;
    this.runway = false;
    this.toolbarTimer = 0;
    this.toolbarSample = null;
    this.toolbarMotion = 0;
    this.swiping = false;
    try {
      const v = localStorage.getItem('verdant.hudScale');
      if (v !== null && Number.isFinite(+v)) this.preference = clamp(+v, 0.7, 1.3);
    } catch {}
    const slider = document.getElementById('hud-size'),
      output = document.getElementById('hud-size-value');
    slider.value = String(this.preference);
    output.textContent = `${Math.round(this.preference * 100)}%`;
    slider.oninput = () => {
      this.preference = clamp(+slider.value, 0.7, 1.3);
      output.textContent = `${Math.round(this.preference * 100)}%`;
      try {
        localStorage.setItem('verdant.hudScale', String(this.preference));
      } catch {}
      this.measure();
    };
    document.getElementById('viewport-skip').onclick = () => {
      this.skipped = true;
      this.swiping = false;
      this.setGuide(false);
      this.schedule();
    };
    const touchMotion = active => {
      this.swiping = active;
      this.toolbarMotion = performance.now();
      this.schedule();
    };
    this.guide.addEventListener('touchstart', () => touchMotion(true), { passive: true });
    for (const type of ['touchend', 'touchcancel'])
      document.addEventListener(
        type,
        e => {
          if (this.swiping && !e.touches.length) touchMotion(false);
        },
        { passive: true }
      );
    window.addEventListener('blur', () => {
      if (this.swiping) touchMotion(false);
    });
    // Prevent native scrolling from game gestures even though the root remains
    // scrollable. Pointer Events still drive the existing controls.
    this.shell.addEventListener(
      'touchmove',
      e => {
        if (this.runway && e.cancelable) e.preventDefault();
      },
      { passive: false }
    );
    const schedule = () => this.schedule();
    for (const event of ['resize', 'orientationchange', 'pageshow', 'focus', 'scroll'])
      window.addEventListener(event, schedule, { passive: true });
    for (const event of ['resize', 'scroll'])
      window.visualViewport?.addEventListener(event, schedule, { passive: true });
    for (const event of ['fullscreenchange', 'webkitfullscreenchange', 'visibilitychange'])
      document.addEventListener(event, schedule);
    for (const q of ['(orientation: landscape)', '(display-mode: standalone)', '(display-mode: fullscreen)'])
      matchMedia(q).addEventListener?.('change', schedule);
    this.measure();
  }
  schedule() {
    if (!this.pending)
      this.pending = requestAnimationFrame(() => {
        this.pending = 0;
        this.measure();
      });
  }
  setReady(ready = true) {
    this.ready = ready;
    this.measure();
  }
  setModal(open) {
    this.modal = open;
    this.measure();
  }
  setGuide(open) {
    if (open === this.showing) return;
    this.showing = open;
    this.guide.hidden = !open;
    this.onGuide(open);
  }
  setRunway(active) {
    if (active === this.runway) return;
    this.runway = active;
    this.root.classList.toggle('toolbar-runway', active);
    this.toolbarSample = null;
    this.swiping = false;
  }
  updateToolbar(mode, h, largest) {
    clearTimeout(this.toolbarTimer);
    this.toolbarTimer = 0;
    // This class depends ONLY on browser/orientation, not guide visibility or
    // the toolbar height. Keep scrollY and the scroll range intact on success,
    // while settings is open, on skip, and during browser chrome transitions.
    this.setRunway(toolbarRunway(mode));
    if (!this.runway) {
      this.skipped = false;
      this.setGuide(false);
      return;
    }
    const now = performance.now(),
      sample = `${h}:${largest}:${Math.round(window.scrollY)}`;
    if (sample !== this.toolbarSample) {
      this.toolbarSample = sample;
      this.toolbarMotion = now;
    }
    if (!this.ready || this.modal || document.hidden || this.skipped) {
      this.swiping = false;
      this.setGuide(false);
      return;
    }
    const open = chromeState({
      ...mode,
      visible: h,
      largest,
      screenShort: Math.min(screen.width, screen.height),
      chrome: this.chrome,
      previous: this.showing
    });
    if (open === this.showing) return;
    // Never switch the input surface during an active guide gesture. Once
    // the viewport reaches its expanded height, dismiss on the first measure
    // after release, without waiting for momentum scrolling to settle.
    if (this.swiping) return;
    if (!open) {
      this.setGuide(false);
      return;
    }
    // Only reopening is debounced, avoiding a flash during transient height
    // changes. The scroll runway and scrollY are untouched on either path.
    const remaining = TOOLBAR_REOPEN_SETTLE_MS - (now - this.toolbarMotion);
    if (remaining > 0) {
      this.toolbarTimer = setTimeout(
        () => {
          this.toolbarTimer = 0;
          this.schedule();
        },
        Math.ceil(remaining) + 1
      );
      return;
    }
    this.setGuide(open);
  }
  measure() {
    const vv = window.visualViewport,
      zoom = vv?.scale ?? 1;
    // Layout the game against visible CSS pixels, not the physical screen size.
    const w = Math.max(1, Math.round(zoom > 1.02 ? innerWidth : vv?.width || innerWidth)),
      h = Math.max(1, Math.round(zoom > 1.02 ? innerHeight : vv?.height || innerHeight));
    const x = zoom > 1.02 ? 0 : Math.max(0, vv?.offsetLeft ?? 0),
      y = zoom > 1.02 ? 0 : Math.max(0, vv?.offsetTop ?? 0);
    const orient = matchMedia('(orientation: landscape)').matches;
    if (this.lastOrientation !== orient) {
      this.lastOrientation = orient;
      this.skipped = false;
      this.swiping = false;
      this.toolbarSample = null;
    }
    const s = getComputedStyle(this.safeProbe),
      safe = {
        left: parseFloat(s.paddingLeft) || 0,
        right: parseFloat(s.paddingRight) || 0,
        top: parseFloat(s.paddingTop) || 0,
        bottom: parseFloat(s.paddingBottom) || 0
      };
    const l = hudLayout(w, h, this.touch, this.preference, safe),
      style = this.root.style;
    const values = {
      'view-w': w,
      'view-h': h,
      'view-x': x,
      'view-y': y,
      'ui-margin': l.margin,
      'map-size': l.map,
      'action-gap': l.gap,
      'action-small': l.small,
      'action-large': l.attack,
      'stick-size': l.stick,
      'settings-size': l.settings,
      'hp-width': l.bar
    };
    for (const [k, v] of Object.entries(values)) style.setProperty('--' + k, `${v}px`);
    style.setProperty('--hud-text', String(l.text));
    this.root.classList.toggle('compact-hud', l.compact);
    this.root.classList.toggle('show-help', l.help);
    const changed =
      !this.last || this.last.w !== w || this.last.h !== h || this.last.dpr !== devicePixelRatio;
    this.last = { w, h, dpr: devicePixelRatio };
    if (changed) this.onChange(this.last);
    this.updateToolbar(
      {
        ios: this.ios,
        landscape: orient,
        installed: standalone(),
        fullscreen: !!(document.fullscreenElement || document.webkitFullscreenElement)
      },
      h,
      this.probe.getBoundingClientRect().height
    );
  }
}
export function bindFullscreen(viewport) {
  const button = document.getElementById('fullscreen-button'),
    status = document.getElementById('fullscreen-status'),
    root = document.documentElement;
  const request = root.requestFullscreen || root.webkitRequestFullscreen,
    exit = document.exitFullscreen || document.webkitExitFullscreen;
  const available =
    !viewport.ios && !!request && (document.fullscreenEnabled ?? document.webkitFullscreenEnabled ?? true);
  const active = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  function sync() {
    button.hidden = !available;
    button.textContent = active() ? 'Exit full screen' : 'Full screen';
    viewport.schedule();
  }
  button.onclick = async () => {
    try {
      status.textContent = '';
      if (active()) {
        if (exit) await exit.call(document);
      } else await request.call(root);
    } catch {
      status.textContent = 'Full screen is not available here.';
    }
    sync();
  };
  for (const e of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(e, sync);
  sync();
}
