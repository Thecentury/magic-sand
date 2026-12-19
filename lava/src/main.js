// Lava Lamp Simulation Entry Point
// Wires the 3D viscoelastic thermal wax physics engine, WebGL raymarched shader renderer,
// adaptive desktop/mobile controls, subtle tactile interaction, Screen Wake Lock, and PWA SW.

import { PALETTES, getPaletteById } from './palettes.js';
import { LavaSimulation } from './simulation.js';
import { LavaRenderer } from './renderer.js';

const STORAGE_KEY = 'lava-lamp-prefs-v1';

function loadPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function savePrefs(prefs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

const canvas = document.getElementById('lava-canvas');
const fallbackEl = document.getElementById('webgl-fallback');
const warmupPill = document.getElementById('warmup-pill');
const warmupText = document.getElementById('warmup-text');
const warmupPct = document.getElementById('warmup-pct');
const btnSkipWarmup = document.getElementById('btn-skip-warmup');
const controlsDock = document.getElementById('controls-dock');
const btnHideControls = document.getElementById('btn-hide-controls');
const btnShowControls = document.getElementById('btn-show-controls');
const btnPower = document.getElementById('btn-power');
const btnColdStart = document.getElementById('btn-cold-start');
const swatchContainer = document.getElementById('palette-swatches');
const sliderGlow = document.getElementById('slider-glow');
const sliderHeat = document.getElementById('slider-heat');
const metaThemeColor = document.getElementById('meta-theme-color');

const saved = loadPrefs() || {};
let currentPalette = getPaletteById(saved.paletteId || PALETTES[0].id);

const sim = new LavaSimulation();
if (typeof saved.glow === 'number') sim.setGlow(saved.glow);
if (typeof saved.heat === 'number') sim.setHeat(saved.heat);

sliderGlow.value = String(Math.round(sim.glowSetting * 100));
sliderHeat.value = String(Math.round(sim.heatSetting * 100));

let renderer = null;
try {
  renderer = new LavaRenderer(canvas, sim, currentPalette);
} catch (err) {
  console.error(err);
  if (fallbackEl) fallbackEl.hidden = false;
  throw err;
}

function rgbToHex(rgb) {
  const toHex = (c) => Math.max(0, Math.min(255, Math.round(c * 255))).toString(16).padStart(2, '0');
  return `#${toHex(rgb[0])}${toHex(rgb[1])}${toHex(rgb[2])}`;
}

function applyPaletteTheme(pal) {
  currentPalette = pal;
  renderer.setPalette(pal);
  document.documentElement.style.setProperty('--accent-glow', rgbToHex(pal.castColor));
  if (metaThemeColor) metaThemeColor.setAttribute('content', pal.themeColor);

  const buttons = swatchContainer.querySelectorAll('.swatch-btn');
  buttons.forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.paletteId === pal.id);
    btn.setAttribute('aria-pressed', btn.dataset.paletteId === pal.id ? 'true' : 'false');
  });

  persistPrefs();
}

function persistPrefs() {
  savePrefs({
    paletteId: currentPalette.id,
    glow: sim.glowSetting,
    heat: sim.heatSetting,
  });
}

// Build palette swatch buttons
PALETTES.forEach((pal) => {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'swatch-btn';
  btn.dataset.paletteId = pal.id;
  btn.title = pal.name;
  btn.setAttribute('aria-label', `${pal.name} color palette`);
  btn.style.background = pal.swatch;
  btn.addEventListener('click', () => applyPaletteTheme(pal));
  swatchContainer.appendChild(btn);
});
applyPaletteTheme(currentPalette);

// Controls wiring
sliderGlow.addEventListener('input', () => {
  sim.setGlow(Number(sliderGlow.value) / 100);
  persistPrefs();
});

sliderHeat.addEventListener('input', () => {
  const val = Number(sliderHeat.value) / 100;
  sim.setHeat(val);
  if (val > 0.04 && !sim.powerOn) {
    sim.setPower(true);
    syncPowerUI();
  }
  persistPrefs();
});

function syncPowerUI() {
  btnPower.classList.toggle('is-on', sim.powerOn);
  btnPower.setAttribute('aria-pressed', sim.powerOn ? 'true' : 'false');
}
syncPowerUI();

btnPower.addEventListener('click', () => {
  sim.setPower(!sim.powerOn);
  if (sim.powerOn && sim.heatSetting < 0.1) {
    sim.setHeat(0.68);
    sliderHeat.value = '68';
  }
  syncPowerUI();
});

btnColdStart.addEventListener('click', () => {
  sim.restartCold();
  if (sim.heatSetting < 0.15) {
    sim.setHeat(0.68);
    sliderHeat.value = '68';
  }
  syncPowerUI();
});

btnSkipWarmup.addEventListener('click', () => {
  sim.skipWarmup();
  syncPowerUI();
});

let controlsHidden = false;
function setControlsHidden(hidden) {
  controlsHidden = Boolean(hidden);
  controlsDock.classList.toggle('is-collapsed', controlsHidden);
  btnShowControls.hidden = !controlsHidden;
}

btnHideControls.addEventListener('click', () => setControlsHidden(true));
btnShowControls.addEventListener('click', () => setControlsHidden(false));

// Keyboard shortcuts for desktop convenience
window.addEventListener('keydown', (e) => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
  const k = e.key.toLowerCase();
  if (k === 'h') setControlsHidden(!controlsHidden);
  else if (k === 'p') btnPower.click();
  else if (k === 'r') btnColdStart.click();
  else if (k === 's' && sim.warmth < 0.98) sim.skipWarmup();
  else if (k >= '1' && k <= String(PALETTES.length)) {
    applyPaletteTheme(PALETTES[Number(k) - 1]);
  }
});

// Subtle tactile glass interaction: gentle tap or slow drag ripples nearby wax & subtly sways camera
let activePointerId = null;
let lastPt = null;
let downPt = null;

canvas.addEventListener('pointerdown', (e) => {
  activePointerId = e.pointerId;
  lastPt = { x: e.clientX, y: e.clientY };
  downPt = { x: e.clientX, y: e.clientY, time: performance.now() };
  canvas.setPointerCapture(e.pointerId);
  requestWakeLock();
});

canvas.addEventListener('pointermove', (e) => {
  if (activePointerId !== e.pointerId || !lastPt) return;
  const dx = e.clientX - lastPt.x;
  const dy = e.clientY - lastPt.y;
  lastPt = { x: e.clientX, y: e.clientY };

  const hit = renderer.screenToBottle(e.clientX, e.clientY);
  if (hit) {
    sim.applyImpulse(hit.normX, hit.normY, dx * 0.018, -dy * 0.018);
  }

  // Gentle parallax sway while dragging
  const nx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 0.45;
  sim.setTilt(nx, 0);
});

function releasePointer(e) {
  if (activePointerId !== e.pointerId) return;
  if (downPt) {
    const moved = Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y);
    const elapsed = performance.now() - downPt.time;
    if (moved < 12 && elapsed < 260) {
      const hit = renderer.screenToBottle(e.clientX, e.clientY);
      if (hit) {
        // Gentle tap on the glass sends a soft buoyant ripple through the wax
        sim.applyImpulse(hit.normX, hit.normY, (Math.random() - 0.5) * 0.16, 0.22);
      }
    }
  }
  activePointerId = null;
  lastPt = null;
  downPt = null;
  sim.setTilt(0, 0);
}

canvas.addEventListener('pointerup', releasePointer);
canvas.addEventListener('pointercancel', releasePointer);

// Passive subtle phone tilt parallax (if browser provides DeviceOrientation without blocking UI)
window.addEventListener('deviceorientation', (e) => {
  if (activePointerId !== null) return;
  if (typeof e.gamma !== 'number' || typeof e.beta !== 'number') return;
  const gx = Math.max(-25, Math.min(25, e.gamma)) / 25;
  const gz = Math.max(-25, Math.min(25, (e.beta - 65))) / 25;
  sim.setTilt(gx * 0.22, gz * 0.14);
}, { passive: true });

// Keep screen softly awake while watching the lava lamp float
let wakeLock = null;
async function requestWakeLock() {
  if (!('wakeLock' in navigator) || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch {
    // Silently ignore if unsupported or blocked
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    requestWakeLock();
    scheduleResize();
  }
});

// Responsive resize handling (including iOS standalone PWA safe-area settling)
let resizeRaf = 0;
function scheduleResize() {
  if (resizeRaf) cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    renderer.resize();
  });
}

window.addEventListener('resize', scheduleResize);
window.addEventListener('orientationchange', () => {
  scheduleResize();
  setTimeout(scheduleResize, 180);
});
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', scheduleResize);
}
setTimeout(scheduleResize, 150);

// Register subpath-safe Service Worker for offline installable phone SPA
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
      // Ignore if served from unsupported context
    });
  });
}

// Warm-up pill UI sync (throttled cleanly to avoid unnecessary DOM churn)
let lastPillUpdate = 0;
function updateWarmupUI(now) {
  if (now - lastPillUpdate < 160) return;
  lastPillUpdate = now;

  const targetWarmth = sim.powerOn && sim.heatSetting > 0.04
    ? Math.min(1.0, 0.22 + sim.heatSetting * 1.15)
    : 0.0;

  const isSteadyWarm = sim.powerOn && sim.heatSetting >= 0.05 && sim.warmth >= targetWarmth - 0.015;
  const isFullyCold = (!sim.powerOn || sim.heatSetting < 0.05) && sim.warmth <= 0.01;

  if (isSteadyWarm) {
    warmupPill.classList.add('is-hidden');
  } else {
    warmupPill.classList.remove('is-hidden');
    warmupText.textContent = sim.getPhaseLabel();
    const pct = Math.round((sim.warmth / Math.max(0.01, Math.max(targetWarmth, 1.0))) * 100);
    warmupPct.textContent = `${Math.max(0, Math.min(100, pct))}%`;
    btnSkipWarmup.hidden = !sim.powerOn || sim.heatSetting < 0.05 || isFullyCold;
  }
}

// Expose debug/inspection handle
window.__lavaLamp = { sim, renderer, PALETTES, applyPaletteTheme };

// Main 60 FPS loop
let lastTime = performance.now();
function loop(now) {
  const frameMs = now - lastTime;
  const dt = Math.min(0.05, Math.max(0.001, frameMs / 1000));
  lastTime = now;

  sim.step(dt);
  renderer.render(dt, frameMs);
  updateWarmupUI(now);

  requestAnimationFrame(loop);
}

requestWakeLock();
requestAnimationFrame(loop);
