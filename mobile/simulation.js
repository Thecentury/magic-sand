// Adaptive Full-Screen Mobile Sand Frame Simulation
// Reuses the exact coupled Fluid + Cohesive PBF Bubble + Swept-PBD Sand physics solvers,
// automatically adapting the chamber aspect ratio to fill any phone screen edge-to-edge
// and driving all forces from real accelerometer gravity, shaking, and gyroscope spin.

import { PALETTES } from '../src/palettes.js';
import { FluidSolver } from '../src/fluid.js';
import { BubbleSolver } from '../src/bubbles.js';
import { SandSolver } from '../src/sand.js';

export class MobileSandSimulation {
  constructor(aspectRatio = 0.48, paletteIndex = 0) {
    // Keep total chamber area ~= 36,000 sim units^2 across any phone aspect ratio
    // so grain size, bubble scale, and 60 FPS mobile performance remain consistent.
    const clampedAspect = Math.max(0.38, Math.min(2.4, aspectRatio));
    const targetArea = 36000;
    this.width = Math.round(Math.sqrt(targetArea * clampedAspect));
    this.height = Math.round(targetArea / this.width);

    this.paletteIndex = paletteIndex;
    this.palette = PALETTES[paletteIndex];

    // Gravity magnitude in simulation units / s^2 (corresponds to 1g = 9.81 m/s^2)
    this.gravity = 76;

    // Transient finger-tap / physical-knock impulse
    this.tapAx = 0;
    this.tapAy = 0;

    // Current effective gravity vector (exposed for lighting & telemetry)
    this.gx = 0;
    this.gy = this.gravity;

    // Initialize aspect-matched sub-solvers
    const fluidNx = Math.max(28, Math.round(this.width / 3.33));
    const fluidNy = Math.max(28, Math.round(this.height / 3.33));
    const airCount = Math.max(150, Math.round((this.width * this.height) * 0.0054));
    const sandTarget = Math.max(9000, Math.round((this.width * this.height) * 0.30));

    this.fluid = new FluidSolver(this.width, this.height, fluidNx, fluidNy);
    this.bubbles = new BubbleSolver(this.width, this.height, airCount);
    this.sand = new SandSolver(this.width, this.height, this.palette, sandTarget);

    this.settleQuietly(20);
  }

  settleQuietly(steps = 20) {
    const dt = 1 / 60;
    for (let s = 0; s < steps; s++) {
      this.fluid.clearForces();
      this.bubbles.step(dt, 0, this.gravity, 0, this.fluid, 0, 0);
      this.bubbles.clearSandLoad();
      this.sand.step(dt, 0, this.gravity, 0, this.fluid, this.bubbles, 0, 0);
      this.fluid.step(dt, 0, 0, 0);
    }
    this.fluid.reset();
    this.bubbles.vx.fill(0);
    this.bubbles.vy.fill(0);
    this.sand.vx.fill(0);
    this.sand.vy.fill(0);
  }

  // Trigger a physical knock/tap jolt (from touching glass or tapping the back of the phone)
  triggerTap(strength = 1.0, dirX = null, dirY = null) {
    const mag = 260 * Math.min(1.8, strength);
    if (dirX != null && dirY != null) {
      this.tapAx += dirX * mag;
      this.tapAy += dirY * mag;
    } else {
      // Impulse opposing current gravity (lifts bubbles & breaks sand arches)
      const gLen = Math.hypot(this.gx, this.gy);
      const ux = gLen > 1 ? -this.gx / gLen : 0;
      const uy = gLen > 1 ? -this.gy / gLen : -1;
      const randSpread = (Math.random() - 0.5) * 0.7;
      this.tapAx += (ux - uy * randSpread) * mag;
      this.tapAy += (uy + ux * randSpread) * mag;
    }
  }

  // Advance physics driven directly by PhoneSensorController outputs
  step(frameDt, sensors) {
    const dt = Math.min(frameDt, 1 / 40);

    // Steady gravity from phone orientation (g-units -> sim units/s^2)
    const baseGx = sensors.gxNorm * this.gravity;
    const baseGy = sensors.gyNorm * this.gravity;

    // Linear shaking acceleration (m/s^2 -> sim units/s^2 via equivalence principle)
    // 9.81 m/s^2 corresponds to this.gravity (~76), so 1 m/s^2 ~= 7.75 sim units/s^2
    const shakeToSim = (this.gravity / 9.80665) * 1.18;
    const shakeSimX = sensors.shakeX * shakeToSim;
    const shakeSimY = sensors.shakeY * shakeToSim;

    // Combined effective specific force felt by buoyancy and submerged sand
    const effGx = baseGx + shakeSimX;
    const effGy = baseGy + shakeSimY;
    this.gx = baseGx;
    this.gy = baseGy;

    // Direct slosh impulse into liquid/sand during vigorous shaking + glass taps
    const totalTapX = this.tapAx + shakeSimX * 0.65;
    const totalTapY = this.tapAy + shakeSimY * 0.65;
    const alpha = sensors.alpha;

    this.fluid.clearForces();

    // 1. Air bubbles (buoyancy opposes effective specific force, so bubbles surge opposite sand during shakes!)
    this.bubbles.step(dt, effGx, effGy, alpha, this.fluid, totalTapX * 0.45, totalTapY * 0.45);

    // 2. Granular mineral sand
    this.bubbles.clearSandLoad();
    this.sand.step(dt, effGx, effGy, alpha, this.fluid, this.bubbles, totalTapX * 0.55, totalTapY * 0.55);

    // 3. Incompressible liquid velocity field (swirls from shaking + spinning the phone)
    this.fluid.step(dt, alpha, totalTapX * 0.75, totalTapY * 0.75);

    // Decay transient tap impulse
    this.tapAx *= 0.35;
    this.tapAy *= 0.35;
  }
}
