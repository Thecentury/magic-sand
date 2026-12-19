// Main Application Entry Point
import { PALETTES } from './palettes.js';
import { SandFrameSimulation } from './simulation.js';
import { SandFrameRenderer } from './renderer.js';
import { FrameInteraction } from './interaction.js';

const canvas = document.getElementById('sand-canvas');
const angleBadge = document.getElementById('angle-badge');
const hintEl = document.getElementById('interaction-hint');
const paletteGroup = document.getElementById('palette-swatches');

const sim = new SandFrameSimulation(0);
const renderer = new SandFrameRenderer(canvas, sim);
const interaction = new FrameInteraction(canvas, renderer, sim, () => {
  if (hintEl) hintEl.classList.add('is-hidden');
});

// Build subtle mineral palette swatches
function renderPaletteSwatches() {
  paletteGroup.innerHTML = '';
  PALETTES.forEach((pal, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'swatch-btn' + (idx === sim.paletteIndex ? ' is-active' : '');
    btn.title = pal.name;
    btn.setAttribute('aria-label', `Palette: ${pal.name}`);

    // Miniature layered sand stripe preview
    const c0 = `rgb(${pal.species[4].rgb.join(',')})`;
    const c1 = `rgb(${pal.species[2].rgb.join(',')})`;
    const c2 = `rgb(${pal.species[1].rgb.join(',')})`;
    const c3 = `rgb(${pal.species[0].rgb.join(',')})`;
    btn.style.background = `linear-gradient(180deg, ${c0} 0% 24%, ${c1} 24% 52%, ${c2} 52% 76%, ${c3} 76% 100%)`;

    btn.addEventListener('click', () => {
      sim.setPalette(idx);
      renderer.updatePaletteCache();
      paletteGroup.querySelectorAll('.swatch-btn').forEach((el, i) => {
        el.classList.toggle('is-active', i === idx);
      });
    });

    paletteGroup.appendChild(btn);
  });
}

renderPaletteSwatches();

// Wire quick control buttons
document.getElementById('btn-ccw').addEventListener('click', () => interaction.turn90CCW());
document.getElementById('btn-flip').addEventListener('click', () => interaction.flip180());
document.getElementById('btn-cw').addEventListener('click', () => interaction.turn90CW());
document.getElementById('btn-tap').addEventListener('click', () => interaction.tapGlass());
document.getElementById('btn-reset').addEventListener('click', () => {
  interaction.resetAngle();
  sim.reset();
});

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
  if (e.code === 'Space' || e.key === 'f' || e.key === 'F') {
    e.preventDefault();
    interaction.flip180();
  } else if (e.key === 'ArrowLeft' || e.key === 'q' || e.key === 'Q') {
    e.preventDefault();
    interaction.turn90CCW();
  } else if (e.key === 'ArrowRight' || e.key === 'e' || e.key === 'E') {
    e.preventDefault();
    interaction.turn90CW();
  } else if (e.key === 't' || e.key === 'T') {
    e.preventDefault();
    interaction.tapGlass();
  } else if (e.key === 'r' || e.key === 'R') {
    e.preventDefault();
    interaction.resetAngle();
    sim.reset();
  }
});

// Handle viewport resize cleanly
let resizeRaf = 0;
window.addEventListener('resize', () => {
  if (resizeRaf) cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    renderer.resize();
  });
});

// Main animation loop
let lastTime = performance.now();
let lastDisplayedDeg = -1;

function frame(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
  lastTime = now;

  const { angle, omega } = interaction.update(dt);
  sim.step(dt, angle, omega);

  // Apply subtle visual tap vibration offset to renderer center
  const baseCx = renderer.viewW * 0.5;
  const baseCy = renderer.viewH * 0.5;
  renderer.centerX = baseCx + interaction.shakeX;
  renderer.centerY = baseCy + interaction.shakeY;

  renderer.render();

  const deg = interaction.getDisplayDegrees();
  if (deg !== lastDisplayedDeg) {
    lastDisplayedDeg = deg;
    angleBadge.textContent = `${deg}°`;
  }

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
