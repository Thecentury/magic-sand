// Zero-UI Full-Screen Mobile SPA Entry Point
// - Occupies 100% of the physical phone screen (including safe areas on notched/Dynamic Island iPhones)
// - Driven directly by real phone orientation, tilt, shaking, and spin sensors
// - Registers offline Service Worker for local home-screen installation

import { PhoneSensorController } from './sensors.js';
import { MobileSandSimulation } from './simulation.js';
import { MobileSandRenderer } from './renderer.js';

const canvas = document.getElementById('mobile-canvas');
const promptEl = document.getElementById('ios-motion-prompt');

function getInnerAspect() {
  const rect = canvas.getBoundingClientRect();
  const vw = Math.max(240, rect.width || window.innerWidth);
  const vh = Math.max(240, rect.height || window.innerHeight);
  const probe = document.getElementById('safe-area-probe');
  let safeT = 0, safeR = 0, safeB = 0, safeL = 0;
  if (probe) {
    const cs = getComputedStyle(probe);
    safeT = parseFloat(cs.paddingTop) || 0;
    safeR = parseFloat(cs.paddingRight) || 0;
    safeB = parseFloat(cs.paddingBottom) || 0;
    safeL = parseFloat(cs.paddingLeft) || 0;
  }
  const minDim = Math.min(vw, vh);
  const base = Math.max(10, Math.min(16, Math.round(minDim * 0.032)));
  const g = Math.max(3, Math.round(minDim * 0.008));
  const innerW = Math.max(120, vw - Math.max(base, safeL) - Math.max(base, safeR) - g * 2);
  const innerH = Math.max(120, vh - Math.max(base, safeT) - Math.max(base, safeB * 0.72) - g * 2);
  return Math.max(0.38, Math.min(2.4, innerW / innerH));
}

const sim = new MobileSandSimulation(getInnerAspect(), 0);
const renderer = new MobileSandRenderer(canvas, sim);

function hideMotionPrompt() {
  if (!promptEl || promptEl.hidden) return;
  promptEl.classList.add('is-hidden');
  setTimeout(() => { promptEl.hidden = true; }, 380);
}

const sensors = new PhoneSensorController({
  onPermissionStateChange: (state) => {
    if (state === 'granted') hideMotionPrompt();
  },
  onTapImpulse: (strength) => {
    sim.triggerTap(strength);
  },
});

// Show minimal text ONLY on real touch iOS devices where Apple requires a tap before allowing sensors
if (sensors.isTouchIOS && !sensors.permissionGranted && promptEl) {
  promptEl.hidden = false;
}

// Keep screen softly awake while watching sand settle
let wakeLock = null;
async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
  } catch {
    // Ignore if unsupported or blocked
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    requestWakeLock();
    scheduleResize();
  }
});

async function tryLockOrientation() {
  try {
    if (screen.orientation && typeof screen.orientation.lock === 'function') {
      await screen.orientation.lock('portrait-primary');
    }
  } catch {
    // Silently ignored outside fullscreen/installed PWA
  }
}

// CRITICAL for iOS Safari & iOS Home Screen PWA:
// DeviceMotionEvent.requestPermission() MUST be called synchronously inside `click` or `touchend`
// BEFORE any async work — WebKit rejects it inside `pointerdown`!
function handleSensorActivationGesture() {
  if (sensors.needsPermissionGesture && !sensors.permissionGranted) {
    sensors.requestPermissionFromGesture();
  }
  requestWakeLock();
  tryLockOrientation();
}

canvas.addEventListener('touchend', handleSensorActivationGesture, { passive: true });
canvas.addEventListener('click', handleSensorActivationGesture, { passive: true });

// Tactile tap-on-glass impulse + silent desktop drag fallback (ONLY when no real sensors exist)
let pointerDownPos = null;
let pointerDownTime = 0;
let virtualAngle = 0;

canvas.addEventListener('pointerdown', (e) => {
  pointerDownPos = { x: e.clientX, y: e.clientY };
  pointerDownTime = performance.now();
}, { passive: true });

canvas.addEventListener('pointermove', (e) => {
  if (!pointerDownPos || sensors.hasHardwareMotion || sensors.hasHardwareOrientation || sensors.isTouchIOS) return;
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

canvas.addEventListener('pointerup', (e) => {
  if (pointerDownPos) {
    const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
    const elapsed = performance.now() - pointerDownTime;
    if (moved < 14 && elapsed < 260 && sensors.permissionGranted) {
      sim.triggerTap(0.75);
    }
  }
  pointerDownPos = null;
}, { passive: true });

canvas.addEventListener('pointercancel', () => {
  pointerDownPos = null;
}, { passive: true });

// Keep full-screen geometry exact across iOS standalone PWA viewport settling & resizes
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
// iOS standalone PWA sometimes finalizes viewport-fit=cover dimensions a tick after launch
setTimeout(scheduleResize, 150);
setTimeout(scheduleResize, 450);

// Register offline-first Service Worker (subpath-safe relative scope '../')
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('../sw.js', { scope: '../' }).catch(() => {
      // Ignore if served from unsupported context
    });
  });
}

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
