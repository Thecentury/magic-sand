// Zero-UI Full-Screen Mobile SPA Entry Point
// - Occupies 100% of the viewport as a sealed wooden/glass sand frame
// - Driven directly by real phone orientation, tilt, shaking, and spin sensors
// - Registers offline Service Worker for local home-screen installation

import { PhoneSensorController } from './sensors.js';
import { MobileSandSimulation } from './simulation.js';
import { MobileSandRenderer } from './renderer.js';

const canvas = document.getElementById('mobile-canvas');

// Compute initial inner glass aspect ratio from the full viewport
function getInnerAspect() {
  const vw = Math.max(240, window.innerWidth);
  const vh = Math.max(240, window.innerHeight);
  const minDim = Math.min(vw, vh);
  const pad = Math.max(10, Math.min(18, Math.round(minDim * 0.032))) + Math.max(3, Math.round(minDim * 0.008));
  return Math.max(0.38, Math.min(2.4, (vw - pad * 2) / Math.max(120, vh - pad * 2)));
}

const sim = new MobileSandSimulation(getInnerAspect(), 0);
const renderer = new MobileSandRenderer(canvas, sim);

const sensors = new PhoneSensorController({
  onTapImpulse: (strength) => {
    sim.triggerTap(strength);
  },
});

// Keep screen softly awake while watching sand settle
let wakeLock = null;
async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
  } catch {
    // Ignore if unsupported or battery-saver blocks wake lock
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    requestWakeLock();
  }
});

// Quietly attempt portrait orientation lock when running as installed standalone/fullscreen PWA
async function tryLockOrientation() {
  try {
    if (screen.orientation && typeof screen.orientation.lock === 'function') {
      await screen.orientation.lock('portrait-primary');
    }
  } catch {
    // Silently ignored outside fullscreen/installed PWA
  }
}

// Tactile interaction directly on the glass:
// - On iOS before permission: first tap unlocks hardware accelerometer & gyroscope
// - On any phone: tapping the glass gently taps the frame (subtle real jolt)
// - On desktop (when no hardware motion sensors fire): invisible drag fallback tilts virtual gravity
let pointerDownPos = null;
let pointerDownTime = 0;
let virtualAngle = 0;

window.addEventListener('pointerdown', async (e) => {
  pointerDownPos = { x: e.clientX, y: e.clientY };
  pointerDownTime = performance.now();

  requestWakeLock();
  tryLockOrientation();

  if (sensors.needsPermissionGesture && !sensors.permissionGranted) {
    await sensors.requestPermissionIfNeeded();
  }
}, { passive: true });

window.addEventListener('pointermove', (e) => {
  // Silent fallback ONLY when no hardware accelerometer/orientation sensor is active
  if (!pointerDownPos || sensors.hasHardwareMotion || sensors.hasHardwareOrientation) return;
  const dx = e.clientX - pointerDownPos.x;
  const dy = e.clientY - pointerDownPos.y;
  if (Math.hypot(dx, dy) > 8) {
    virtualAngle += dx * 0.008;
    pointerDownPos = { x: e.clientX, y: e.clientY };
    sensors.setSyntheticState({
      gxNorm: Math.sin(virtualAngle),
      gyNorm: Math.cos(virtualAngle),
      shakeX: -dx * 0.28,
      shakeY: -dy * 0.28,
    });
  }
}, { passive: true });

window.addEventListener('pointerup', (e) => {
  if (pointerDownPos) {
    const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
    const elapsed = performance.now() - pointerDownTime;
    // Quick finger tap on glass -> gentle physical tap impulse
    if (moved < 14 && elapsed < 260) {
      sim.triggerTap(0.75);
    }
  }
  pointerDownPos = null;
}, { passive: true });

window.addEventListener('pointercancel', () => {
  pointerDownPos = null;
}, { passive: true });

// Resize canvas cleanly on viewport size changes (e.g. mobile browser address bar collapse)
let resizeRaf = 0;
window.addEventListener('resize', () => {
  if (resizeRaf) cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    renderer.resize();
  });
});

// Register offline-first Service Worker for local PWA installation
// Relative scope '../' works both at root (localhost) and under a GitHub Pages subpath (/repo/)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('../sw.js', { scope: '../' }).catch(() => {
      // Ignore if served from unsupported context
    });
  });
}

// Expose lightweight diagnostic/test handle (no visible UI)
window.__sandMobile = { sim, sensors, renderer };

// Main 60 FPS animation loop
let lastTime = performance.now();
function frame(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
  lastTime = now;

  sensors.stepFrame(dt);
  sim.step(dt, sensors);
  renderer.render(sensors.lightAngle);

  requestAnimationFrame(frame);
}

requestWakeLock();
requestAnimationFrame(frame);
