import { prefetchAssets } from './engine/asset-prefetch.js';
import { GameViewport, installZoomGuard, bindFullscreen } from './ui/viewport.js';
import { Minimap } from './ui/minimap.js';
import { WorldMap } from './ui/world-map.js';
import { setupPWA } from './ui/pwa.js';
import { CombatHUD } from './engine/combat-hud.js';
import { GameAudio } from './ui/audio.js';
import { waterLevelAt, waterDepthAt } from './engine/wading.js';
import { bankMaterialAt } from './world/bank-material.js';
import { footstepSurface, strideLength, SURFACE_GAIN } from './ui/footsteps.js';
import { POSITION_KEY, readSavedPosition } from './ui/saved-position.js';
import { advanceHour, sunAt, clockLabel } from './engine/day-night.js';
import { referenceTerrain } from './world/landmark-reference.js';
import { createLandmarks } from './world/landmarks.js';
import { World } from './world/World.js';
import { Camera, Vec3 } from './engine/math.js';
import { Renderer } from './engine/Renderer.js';
import { measureIdleCadence } from './engine/adaptive-resolution.js';
import { ExplorerControls } from './controls/ExplorerControls.js';
import { isTouchDevice } from './controls/TouchControls.js';
import { CAMERA_DISTANCE } from './controls/input-math.js';
import { FramePacer } from './ui/frame-pacing.js';
import { FSR_RATIO } from './engine/fsr.js';
import { landmarkSandAt } from './world/landmark-mask.js';
const el = id => document.getElementById(id),
  loading = el('loading'),
  hud = el('hud'),
  canvas = el('world-canvas');
let stopped = false;
// Loading steps with timestamps (ms since navigation): window.__loadTrace.
const loadTrace = (window.__loadTrace = []);
const progress = s => {
  const step = s.replace(/[\d/%]+/g, '').trim();
  if (loadTrace.at(-1)?.[0] !== step) loadTrace.push([step, Math.round(performance.now())]);
  el('loading-text').textContent = s;
};
function fail(e) {
  stopped = true;
  console.error(e);
  loading.hidden = false;
  loading.classList.add('error');
  progress(e?.message ?? String(e));
}
let storage = null;
try {
  storage = localStorage;
} catch {}
let fpsCap = 60;
const pacer = new FramePacer();
for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'])
  addEventListener(type, () => pacer.input(performance.now()), { capture: true, passive: true });
// Audio starts fetching immediately; it becomes audible after the first gesture.
// Start every download the loading screen needs right away (see asset-prefetch.js).
prefetchAssets(import.meta.env.BASE_URL);
const audio = new GameAudio(import.meta.env.BASE_URL, storage);
for (const type of ['pointerdown', 'keydown', 'touchend'])
  addEventListener(type, () => audio.unlock(), { capture: true, passive: true });
document.addEventListener('visibilitychange', () => audio.suspend(document.hidden));
async function main() {
  const params = new URLSearchParams(location.search),
    mobile = isTouchDevice(),
    quality = params.get('quality') || (mobile ? 'low' : 'high');
  document.body.classList.toggle('touch-device', mobile);
  let controls = null,
    renderer = null,
    panel = null;
  installZoomGuard();
  setupPWA();
  const viewport = new GameViewport({
    touch: mobile,
    onChange: () => {
      renderer?.adaptiveResolution.reset();
    },
    onGuide: open => {
      if (!controls) return;
      controls.look.setEnabled(!open && !panel?.open);
      controls.touch.reset();
      controls.touch.active = controls.touch.enabled && !open && !panel?.open;
      controls.clickAttack.reset();
    }
  });
  bindFullscreen(viewport);
  progress('Starting WebGPU…');
  renderer = await Renderer.create(canvas, quality);
  renderer.d.addEventListener('uncapturederror', e => fail(new Error('WebGPU: ' + e.error.message)));
  renderer.d.lost.then(info => fail(new Error('GPU device lost: ' + info.message)));
  progress('Creating the island… 0%');
  const world = await World.generate(
    p => progress(`Creating the island… ${Math.round(p * 100)}%`),
    quality === 'low' ? 2048 : 4096,
    renderer.d
  );
  if (stopped) return;
  progress('Preparing the landscape…');
  world.features = createLandmarks(world, { layoutWorld: referenceTerrain() });
  await renderer.init(world, progress);
  if (stopped) return;
  const camera = new Camera();
  controls = new ExplorerControls(camera, canvas, world);
  controls.avatar = renderer.avatar;
  const cameraRange = el('camera-distance'),
    cameraValue = el('camera-distance-value'),
    cameraStorage = 'verdant.cameraDistance';
  cameraRange.min = String(CAMERA_DISTANCE.min);
  cameraRange.max = String(CAMERA_DISTANCE.max);
  try {
    const stored = localStorage.getItem(cameraStorage);
    if (stored !== null && stored.trim() !== '' && Number.isFinite(Number(stored)))
      controls.distance = Number(stored);
  } catch {}
  let saveCamera;
  function syncCamera(value = controls.distance) {
    cameraRange.value = String(value);
    cameraValue.textContent = `${value.toFixed(1)} m`;
  }
  controls.onDistanceChange = value => {
    syncCamera(value);
    clearTimeout(saveCamera);
    saveCamera = setTimeout(() => {
      try {
        localStorage.setItem(cameraStorage, String(controls.distance));
      } catch {}
    }, 160);
  };
  cameraRange.oninput = () => {
    controls.distance = Number(cameraRange.value);
  };
  syncCamera();
  const p = world.features.spawn;
  {
    const saved = readSavedPosition(storage, world, waterLevelAt);
    if (saved) controls.spawn(saved.x, saved.z, saved.yaw, -0.1);
    else controls.spawn(p.x, p.z, p.yaw, -0.1);
  }
  controls.touch.show();
  const minimap = new Minimap(el('minimap'), world);
  const worldMap = new WorldMap(el('world-map'), el('world-map-canvas'), world);
  const battle = renderer.enemies.combat,
    combatHud = el('combat-hud'),
    health = el('player-health'),
    healthText = el('health-text'),
    kills = el('enemy-kills'),
    notice = el('combat-notice');
  let lastHealth = -1,
    lastKills = -1,
    lastNotice = '',
    lastMax = -1,
    lastAttack = -1;
  const attackText = el('player-attack'),
    maxHpText = el('player-max-hp'),
    bossBar = el('boss-bar'),
    bossFill = el('boss-fill'),
    bossName = el('boss-name'),
    bossTier = el('boss-tier');
  let bossKey = '';
  // Strongest engaged enemy of tier 1+, used for the top bar and music.
  function engagedStrong() {
    let best = null;
    for (const e of battle.active) {
      if (e.hp <= 0 || !e.tier || !e.aggro) continue;
      if (!best || e.tier > best.tier) best = e;
    }
    return best;
  }
  function syncBoss() {
    const e = engagedStrong();
    bossBar.hidden = !e;
    if (!e) {
      bossKey = '';
      return;
    }
    if (bossKey !== e.id) {
      bossKey = e.id;
      bossName.textContent = e.type.name;
      bossTier.textContent = ['', 'ELITE', 'STRONG', 'BOSS'][e.tier];
      bossBar.dataset.tier = String(e.tier);
    }
    bossFill.style.transform = `scaleX(${Math.max(0, e.hp / e.maxHp)})`;
  }
  const healthTrail = el('health-trail'),
    impact = el('impact-effects'),
    reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const combatUI = new CombatHUD(
    el('damage-layer'),
    el('hurt-vignette'),
    el('impact-glow'),
    el('combo-readout'),
    { reduced: reduced.matches }
  );
  controls.enemyCombat = battle;
  {
    const t = Number(params.get('enemy'));
    if (t >= 1 && t <= 3) battle.forced = Math.floor(t);
  }
  let trailHp = 100,
    impactPause = 0;
  impact.checked = !reduced.matches;
  function syncImpact() {
    controls.impactEnabled = impact.checked;
    combatUI.reduced = !impact.checked;
  }
  impact.onchange = syncImpact;
  syncImpact();
  function syncCombat(dt = 0) {
    const maxHp = battle.maxHealth;
    trailHp =
      battle.health >= trailHp ? battle.health : Math.max(battle.health, trailHp - (dt * 54 * maxHp) / 100);
    healthTrail.style.transform = `scaleX(${trailHp / maxHp})`;
    const hp = Math.ceil(battle.health);
    if (hp !== lastHealth || maxHp !== lastMax) {
      lastHealth = hp;
      lastMax = maxHp;
      health.max = maxHp;
      health.value = hp;
      healthText.textContent = `${hp} / ${maxHp}`;
      maxHpText.textContent = String(maxHp);
    }
    if (battle.attack !== lastAttack) {
      lastAttack = battle.attack;
      attackText.textContent = String(battle.attack);
    }
    syncBoss();
    if (battle.kills !== lastKills) {
      lastKills = battle.kills;
      kills.textContent = String(battle.kills);
    }
    const msg = battle.noticeTime > 0 ? battle.notice : '';
    if (msg !== lastNotice) {
      lastNotice = msg;
      notice.textContent = msg;
      notice.hidden = !msg;
    }
  }
  let hour = 15;
  const sun = new Vec3(),
    fog = 0.00012,
    timeRange = el('time-of-day'),
    timeValue = el('time-value'),
    autoTime = el('auto-time');
  let timeDragging = false;
  timeRange.addEventListener('pointerdown', () => {
    timeDragging = true;
  });
  for (const event of ['pointerup', 'pointercancel'])
    window.addEventListener(event, () => {
      timeDragging = false;
    });
  function syncTime() {
    if (!timeDragging) timeRange.value = String(hour);
    timeValue.textContent = clockLabel(hour);
    sun.copy(sunAt(hour));
  }
  timeRange.oninput = () => {
    hour = Number(timeRange.value);
    syncTime();
  };
  syncTime();
  el('desktop-attack').onclick = () => {
    controls.requestAttack();
    el('desktop-attack').blur();
  };
  // Audio settings (persisted by GameAudio) and growth reset.
  for (const k of ['master', 'music', 'effects', 'ambience']) {
    const r = el('vol-' + k),
      o = el(`vol-${k}-value`),
      show = v => {
        o.textContent = Math.round(v * 100) + '%';
      };
    r.value = String(audio.settings[k]);
    show(audio.settings[k]);
    r.oninput = () => {
      audio.set(k, Number(r.value));
      show(Number(r.value));
    };
  }
  const audioOn = el('audio-on');
  audioOn.checked = !audio.settings.muted;
  audioOn.onchange = () => audio.set('muted', !audioOn.checked);
  // Where the player stands is saved every few seconds and when the page is hidden.
  let positionSaved = 0;
  function savePosition() {
    if (controls.mode !== 'walk' || battle.health <= 0 || battle.returnPending) return;
    try {
      storage?.setItem(
        POSITION_KEY,
        JSON.stringify({
          x: +controls.position.x.toFixed(2),
          z: +controls.position.z.toFixed(2),
          yaw: +controls.look.yaw.toFixed(3)
        })
      );
    } catch {}
  }
  addEventListener('pagehide', savePosition);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) savePosition();
  });
  // Continue screen: shown after the player falls; strength is kept.
  const continueScreen = el('continue-screen');
  let fallenAt = null;
  function showContinue() {
    fallenAt = { x: controls.position.x, z: controls.position.z, yaw: controls.look.yaw };
    el('continue-attack').textContent = String(battle.attack);
    el('continue-hp').textContent = String(battle.maxHealth);
    continueScreen.hidden = false;
    try {
      document.exitPointerLock?.();
    } catch {}
    setTimeout(() => el('continue-here').focus({ preventScroll: true }), 60);
  }
  function revive(here) {
    let at = null;
    if (here && fallenAt) {
      const y = world.heightAt(fallenAt.x, fallenAt.z);
      if (Number.isFinite(y) && y > waterLevelAt(world, fallenAt.x, fallenAt.z) - 0.6) at = fallenAt;
    }
    if (at) controls.spawn(at.x, at.z, at.yaw, -0.1);
    else controls.spawn(p.x, p.z, p.yaw, -0.1);
    renderer.sword.reset();
    battle.resetAfterDeath();
    combatUI.reset();
    impactPause = 0;
    continueScreen.hidden = true;
    fallenAt = null;
    savePosition();
  }
  onTap(el('continue-here'), () => revive(true));
  onTap(el('continue-start'), () => revive(false));
  addEventListener('keydown', e => {
    if (continueScreen.hidden) return;
    if (e.code === 'Enter' || e.code === 'Space') {
      e.preventDefault();
      revive(document.activeElement !== el('continue-start'));
    }
  });
  // One reset for all progress: ATK, max HP and the defeat count go back to the
  // start values and the player returns to the start point. Asks first.
  const resetButton = el('reset-progress'),
    progressStatus = el('progress-status');
  resetButton.onclick = () => {
    const ok = confirm(
      'Reset progress?\n\nATK and max HP go back to 100, the defeat count to 0, and you return to the start point.'
    );
    if (!ok) return;
    battle.resetProgress();
    controls.spawn(p.x, p.z, p.yaw, -0.1);
    renderer.sword.reset();
    savePosition();
    progressStatus.textContent = 'Progress reset.';
    syncCombat();
    panel.close();
  };
  // Sound cues from combat state.
  let lastSwing = null,
    lastStrikeSerial = -1,
    musicCalm = 0;
  const daylightJS = y => {
    const t = Math.min(1, Math.max(0, (y + 0.12) / 0.32));
    return t * t * (3 - 2 * t);
  };
  // Footsteps: one per stride, matched to speed; surface picked under the player.
  let strideLeft = 0.3,
    wasGrounded = true;
  // Overall footstep level (about 3 dB under the other effects).
  const FOOTSTEP_GAIN = 0.7;
  function footsteps() {
    const walking = controls.mode === 'walk' && battle.health > 0 && continueScreen.hidden;
    if (!walking) {
      wasGrounded = controls.onGround;
      return;
    }
    const q = controls.position,
      // Sand: beaches and lake banks, plus the sandy paths and ruin floors.
      surface = () =>
        footstepSurface(
          waterDepthAt(world, q.x, q.z),
          Math.max(bankMaterialAt(world, q.x, q.z).sand, landmarkSandAt(world.features, q.x, q.z) * 1.4)
        );
    if (controls.onGround && !wasGrounded) {
      const s = surface();
      audio.play(s, { gain: 0.95 * FOOTSTEP_GAIN * SURFACE_GAIN[s], rate: 0.92, minGap: 0.05 });
      strideLeft = strideLength(controls.speed) * 0.5;
    } else if (controls.onGround && controls.frameDistance > 0) {
      strideLeft -= controls.frameDistance;
      if (strideLeft <= 0) {
        const sp = controls.speed;
        const s = surface();
        audio.play(s, {
          gain: Math.min(0.9, 0.42 + sp * 0.1) * FOOTSTEP_GAIN * SURFACE_GAIN[s],
          rate: 1 + Math.min(0.12, sp * 0.02),
          minGap: 0.08
        });
        strideLeft += strideLength(sp);
      }
    }
    wasGrounded = controls.onGround;
  }
  // Pause between falling (HP 0) and the game-over jingle, in seconds.
  const GAME_OVER_JINGLE_DELAY = 0.8;
  let jingleIn = 0;
  function soundFrame(dt) {
    footsteps();
    const c = controls.combat;
    if (c?.striking && c.serial !== lastStrikeSerial) {
      lastStrikeSerial = c.serial;
      lastSwing = audio.play('swing', {
        gain: c.index === 2 ? 1.15 : 0.95,
        rate: c.index === 2 ? 0.9 : 1.06
      });
    }
    for (const ev of renderer.enemies.frameEvents ?? []) {
      // When the blade lands, the hit should be what you hear: duck the swing.
      if (ev.kind === 'enemy') audio.duck(lastSwing, 0.3);
      if (ev.kind === 'enemy' && ev.killed) {
        audio.playAt(ev.tier ? 'hitHeavy' : 'squashThud', ev.x, ev.z, camera, {
          gain: 1,
          spread: 0.05,
          minGap: 0,
          near: true
        });
        // The finishing blow still lands as a hit, under the defeat sounds.
        if (!ev.tier) audio.playAt('hit', ev.x, ev.z, camera, { gain: 1.4, minGap: 0, near: true });
        audio.playAt('defeatBurst', ev.x, ev.z, camera, {
          gain: ev.tier ? 1 : 0.85,
          rate: ev.tier ? 0.85 : 1,
          minGap: 0,
          near: true
        });
      } else if (ev.kind === 'enemy')
        audio.playAt(ev.heavy ? 'hitHeavy' : 'hit', ev.x, ev.z, camera, {
          gain: 1.8,
          rate: 1 - 0.08 * (ev.tier ?? 0),
          near: true
        });
      else if (ev.kind === 'player')
        audio.play('hurt', { gain: ev.heavy ? 1 : 0.8, rate: ev.heavy ? 0.82 : 1 });
    }
    for (const q of renderer.enemies.frameCues ?? []) {
      const pitch = [1, 0.92, 0.8, 0.66][q.tier ?? 0];
      if (q.kind === 'telegraph')
        audio.playAt('alert', q.x, q.z, camera, {
          gain: 0.5 + 0.12 * q.tier,
          rate: pitch * 1.1,
          minGap: 0.2
        });
      else if (q.kind === 'slam')
        audio.playAt('slam', q.x, q.z, camera, { gain: 0.8 + 0.1 * q.tier, rate: pitch });
      else if (q.kind === 'notice' && battle.health > 0)
        // Enemies notice you from 8–16 m away: no distance falloff (only a
        // direction hint), or the cue is lost under the battle music.
        audio.playAt('notice', q.x, q.z, camera, {
          gain: 1,
          rate: q.tier ? pitch * 1.06 : 1,
          minGap: 0.35,
          near: true
        });
      else if (q.kind === 'aggro') audio.playAt('roar', q.x, q.z, camera, { gain: 1, rate: pitch * 0.85 });
      else if (q.kind === 'growth' && q.tier) audio.play('levelup', { gain: 0.9 });
      else if (q.kind === 'defeat') jingleIn = GAME_OVER_JINGLE_DELAY;
    }
    const strong = engagedStrong();
    if (battle.health > 0) {
      audio.quiet = false;
      jingleIn = 0;
    }
    if (battle.health <= 0) {
      // Game over: music and ambience stop at once; after a short pause the
      // game-over jingle plays on its own.
      musicCalm = 0;
      audio.music(null, 0.06);
      audio.quiet = true;
      if (jingleIn > 0 && (jingleIn -= dt) <= 0) audio.play('defeat', { gain: 0.55, spread: 0, minGap: 1 });
    } else if (strong) {
      musicCalm = 4;
      audio.music(strong.tier >= 3 ? 'boss' : 'battle');
    } else {
      musicCalm = Math.max(0, musicCalm - dt);
      if (!musicCalm) audio.music('field');
    }
    audio.update(daylightJS(sun.y));
  }
  panel = el('settings-panel');
  const adaptive = renderer.adaptiveResolution,
    auto = el('resolution-auto'),
    res = el('resolution'),
    toggle = el('settings-toggle'),
    showFPS = el('show-fps');
  const frameRate = el('frame-rate');
  let saved = null;
  try {
    saved = storage?.getItem('verdant.fps.v1');
  } catch {}
  frameRate.value = ['60', '30', '0'].includes(saved) ? saved : '60';
  // Frame-rate cap (less heat on high-refresh screens). Adaptive resolution aims
  // at the same rate, so capped frames are never read as slow frames.
  function syncFrameRate() {
    fpsCap = Number(frameRate.value);
    adaptive.setTargetFPS(fpsCap || 60);
    try {
      storage?.setItem('verdant.fps.v1', frameRate.value);
    } catch {}
  }
  frameRate.onchange = syncFrameRate;
  syncFrameRate();
  // FSR 1: render below screen size and upscale with edge-aware filtering.
  // Auto uses it on high-DPI screens, where the difference is hardest to see.
  const upscale = el('upscale');
  let savedUpscale = null;
  try {
    savedUpscale = storage?.getItem('verdant.upscale.v1');
  } catch {}
  upscale.value = ['auto', 'fsr', 'off'].includes(savedUpscale) ? savedUpscale : 'auto';
  function syncUpscale() {
    const on = upscale.value === 'fsr' || (upscale.value === 'auto' && devicePixelRatio >= 2);
    adaptive.setUpscale(on ? FSR_RATIO : 1);
    try {
      storage?.setItem('verdant.upscale.v1', upscale.value);
    } catch {}
  }
  upscale.onchange = syncUpscale;
  syncUpscale();
  renderer.environment.fftWater = params.get('water') !== 'lite';
  function syncResolution() {
    auto.checked = adaptive.auto;
    el('manual-row').hidden = adaptive.auto;
    res.min = adaptive.min;
    res.max = adaptive.max;
    res.value = adaptive.scale;
    el('scale-value').textContent = `${Math.round((100 * adaptive.scale) / adaptive.dpr)}%`;
    el('resolution-status').textContent =
      `${renderer.color?.width ?? canvas.width} × ${renderer.color?.height ?? canvas.height}${canvas.width > (renderer.color?.width ?? canvas.width) ? ` → FSR ${canvas.width} × ${canvas.height}` : ''}${adaptive.auto ? ` · ${adaptive.effectiveFPS} FPS target${adaptive.limited ? ' (estimated)' : ''}` : ''}`;
  }
  auto.onchange = () => {
    adaptive.setAuto(auto.checked);
    syncResolution();
  };
  res.oninput = () => {
    adaptive.setManual(Number(res.value));
    syncResolution();
  };
  showFPS.onchange = () => {
    hud.hidden = !showFPS.checked;
  };
  // Phone taps on the settings buttons act on pointerup, not on click: while
  // another finger is down (holding the stick), the zoom guard cancels the
  // second finger's touchstart and the browser then never sends a click.
  // click stays for keyboard and assistive activation.
  function onTap(button, action) {
    let down = null,
      tapped = -1e9;
    button.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      down = { id: e.pointerId, x: e.clientX, y: e.clientY };
    });
    button.addEventListener('pointerup', e => {
      if (!down || e.pointerId !== down.id) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (moved > 30) return;
      tapped = performance.now();
      action();
    });
    for (const name of ['pointercancel', 'lostpointercapture'])
      button.addEventListener(name, e => {
        if (e.pointerId === down?.id) down = null;
      });
    button.addEventListener('click', () => {
      if (performance.now() - tapped > 600) action();
    });
  }
  let panelOpenedAt = -1e9;
  const openSettings = () => {
    if (panel.open) return;
    panelOpenedAt = performance.now();
    controls.look.setEnabled(false);
    controls.touch.reset();
    controls.touch.active = false;
    panel.showModal();
    viewport.setModal(true);
    syncResolution();
    syncCamera();
  };
  onTap(toggle, openSettings);
  // Island map: tap the minimap (or press M); tap anywhere, Esc or M closes it.
  const mapDialog = el('world-map');
  // Close on click, and only for a press that started inside the open map: the
  // click that ends the opening tap lands on the map too (sometimes late, after
  // the first draw), and closing on pointerup would let the click fall through to
  // the settings button under the close button.
  let mapArmed = false;
  const openMap = () => {
    if (mapDialog.open || panel.open || !continueScreen.hidden) return;
    mapArmed = false;
    // Grow out of the minimap.
    const m = el('map-open').getBoundingClientRect();
    mapDialog.style.transformOrigin = `${m.left + m.width / 2}px ${m.top + m.height / 2}px`;
    controls.look.setEnabled(false);
    controls.touch.reset();
    controls.touch.active = false;
    mapDialog.showModal();
    viewport.setModal(true);
    worldMap.update(performance.now(), controls, battle, true);
  };
  onTap(el('map-open'), openMap);
  mapDialog.addEventListener('pointerdown', () => (mapArmed = true));
  mapDialog.addEventListener('click', e => {
    if (mapArmed || e.detail === 0) mapDialog.close();
  });
  {
    // Animated close for every path (tap, close button, Esc, M).
    const nativeClose = HTMLDialogElement.prototype.close;
    mapDialog.close = function (v) {
      if (!mapDialog.open || mapDialog.classList.contains('closing')) return;
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return nativeClose.call(mapDialog, v);
      mapDialog.classList.add('closing');
      setTimeout(() => {
        mapDialog.classList.remove('closing');
        nativeClose.call(mapDialog, v);
      }, 160);
    };
    mapDialog.addEventListener('cancel', e => {
      e.preventDefault();
      mapDialog.close();
    });
  }
  mapDialog.addEventListener('close', () => {
    viewport.setModal(false);
    controls.look.setEnabled(!viewport.showing);
    controls.touch.active = controls.touch.enabled && !viewport.showing;
  });
  addEventListener('keydown', e => {
    if (e.code !== 'KeyM' || e.repeat || e.target?.closest?.('input, select, textarea')) return;
    if (mapDialog.open) mapDialog.close();
    else openMap();
  });
  {
    // Animated close for every path (button, backdrop, Esc, actions).
    const nativeClose = HTMLDialogElement.prototype.close;
    panel.close = function (v) {
      if (!panel.open || panel.classList.contains('closing')) return;
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
        nativeClose.call(panel, v);
        return;
      }
      panel.classList.add('closing');
      setTimeout(() => {
        panel.classList.remove('closing');
        nativeClose.call(panel, v);
      }, 170);
    };
    panel.addEventListener('cancel', e => {
      e.preventDefault();
      panel.close();
    });
  }
  onTap(el('settings-close'), () => panel.close());
  panel.addEventListener('click', e => {
    // The click that follows the opening tap must not count as a backdrop tap.
    if (e.target !== panel || performance.now() - panelOpenedAt < 400) return;
    const r = panel.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) panel.close();
  });
  panel.addEventListener('close', () => {
    viewport.setModal(false);
    controls.look.setEnabled(!viewport.showing);
    controls.touch.active = controls.touch.enabled && !viewport.showing;
  });
  // No GPU submissions while sampling: don't confuse a display/power cap with
  // expensive rendering. Bound the drain time, and ignore the sampling gap in dt.
  async function calibrate() {
    let timer;
    const drained = await Promise.race([
      renderer.d.queue
        .onSubmittedWorkDone()
        .then(() => true)
        .catch(() => false),
      new Promise(resolve => (timer = setTimeout(() => resolve(false), 1200)))
    ]);
    clearTimeout(timer);
    const samples = drained ? await measureIdleCadence({ frames: 12 }) : [];
    adaptive.calibrateCadence(samples);
  }
  let recalibrate = false;
  document.addEventListener('visibilitychange', () => {
    adaptive.reset();
    if (!document.hidden) recalibrate = true;
  });
  window.addEventListener('focus', () => {
    if (!document.hidden) recalibrate = true;
  });
  progress('Finishing up…');
  await calibrate();
  if (stopped) return;
  syncResolution();
  loadTrace.push(['ready', Math.round(performance.now())]);
  audio.prefetchLater();
  // Draw the island map ahead of time so the first open is instant.
  if (window.requestIdleCallback) requestIdleCallback(() => worldMap.bake(), { timeout: 4000 });
  else setTimeout(() => worldMap.bake(), 1500);
  loading.hidden = true;
  combatHud.hidden = false;
  syncCombat();
  hud.hidden = !showFPS.checked;
  toggle.hidden = false;
  el('help').hidden = false;
  viewport.setReady();
  let then = performance.now(),
    last = then,
    frames = 0;
  function resume() {
    then = last = performance.now();
    frames = 0;
    if (!stopped) {
      syncResolution();
      requestAnimationFrame(loop);
    }
  }
  let paceReason = 'none',
    paceSettle = 0;
  function loop(now) {
    if (stopped) return;
    // Frame-rate cap: on high-refresh screens this avoids rendering twice as many
    // frames (less heat, same image). Menus, idle time and sustained slowness
    // (thermal throttling) drop to 30 FPS; see ui/frame-pacing.js.
    const pace = pacer.cap(now, {
      setting: fpsCap,
      quiet: panel.open || mapDialog.open || !continueScreen.hidden || viewport.showing,
      active: controls.speed > 0.05 || controls.combat?.attacking || !!engagedStrong()
    });
    if (pace.reason !== paceReason) {
      paceReason = pace.reason;
      paceSettle = 2;
    }
    if (pace.fps && now - then < 1000 / pace.fps - 2.5 && !document.hidden) {
      requestAnimationFrame(loop);
      return;
    }
    if (document.hidden) {
      then = last = now;
      frames = 0;
      requestAnimationFrame(loop);
      return;
    }
    const rawMs = now - then,
      rawDt = Math.min(0.05, Math.max(0.001, rawMs / 1000)),
      dt = impact.checked && impactPause > 0 && !panel.open ? rawDt * 0.24 : rawDt;
    impactPause = Math.max(0, impactPause - rawMs / 1000);
    then = now;
    // Resolution control only learns from frames at the user's own cap.
    if (paceSettle > 0) paceSettle--;
    else if (pace.reason === 'none') {
      if (adaptive.auto) renderer.observeFrame(rawMs);
      pacer.observe(rawMs, now, {
        setting: fpsCap,
        atMinScale: adaptive.auto && adaptive.scale <= adaptive.min + 1e-3
      });
    }
    const needsCheck = adaptive.consumeCadenceCheck({ allowPeriodic: controls.speed < 0.12 || panel.open });
    if (recalibrate || needsCheck) {
      recalibrate = false;
      calibrate().then(resume).catch(fail);
      return;
    }
    try {
      // The browser-toolbar guide and the island map pause the world.
      const frozen = viewport.showing || mapDialog.open;
      if (autoTime.checked && !timeDragging && !frozen)
        hour = advanceHour(hour, Math.min(rawMs / 1000, 0.25));
      syncTime();
      if (battle.returnPending && continueScreen.hidden) showContinue();
      if (!frozen && continueScreen.hidden) controls.update(dt);
      renderer.render(camera, controls, sun, fog, frozen ? 0 : dt);
      minimap.update(now, controls, battle);
      worldMap.update(now, controls, battle);
      if (impact.checked) {
        for (const e of renderer.enemies.frameEvents ?? [])
          impactPause = Math.max(impactPause, e.killed ? 0.06 : e.heavy ? 0.05 : 0.035);
      }
      syncCombat(rawDt);
      soundFrame(rawDt);
      if (now - positionSaved > 3000) {
        positionSaved = now;
        savePosition();
      }
      combatUI.update(
        Math.min(rawMs / 1000, 0.1),
        renderer.enemies.frameEvents,
        renderer.lastViewProj,
        canvas.clientWidth,
        canvas.clientHeight,
        battle
      );
      frames++;
      if (now - last > 750) {
        el('fps').textContent =
          `${Math.round((frames * 1000) / (now - last))} FPS${pace.reason !== 'none' ? ` · ${pace.reason}` : ''}${params.has('gpuTime') && renderer.gpuTiming?.ms != null ? ` · ${renderer.gpuTiming.ms.toFixed(2)} ms GPU` : ''}`;
        if (panel.open) syncResolution();
        frames = 0;
        last = now;
      }
      requestAnimationFrame(loop);
    } catch (e) {
      fail(e);
    }
  }
  requestAnimationFrame(loop);
}
main().catch(fail);
