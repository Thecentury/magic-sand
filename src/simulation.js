// Master 2D Moving Sand Art Simulation Coordinator
// Couples:
// 1. Incompressible Hele-Shaw viscous liquid (FluidSolver)
// 2. Cohesive PBF deformable air bubbles (BubbleSolver)
// 3. Swept-PBD multi-species granular mineral sand (SandSolver)

import { PALETTES } from './palettes.js';
import { FluidSolver } from './fluid.js';
import { BubbleSolver } from './bubbles.js';
import { SandSolver } from './sand.js';

export class SandFrameSimulation {
  constructor(paletteIndex = 0) {
    // Internal glass chamber dimensions in simulation units (3:2 aspect ratio)
    this.width = 240;
    this.height = 160;

    this.paletteIndex = paletteIndex;
    this.palette = PALETTES[paletteIndex];

    // Gravity magnitude in simulation units / s^2
    // Tuned for calm, hypnotic glycerin-water settling (~18-30s full cascade after 180° flip)
    this.gravity = 76;

    // Frame orientation & rotational kinematics
    this.angle = 0;
    this.omega = 0;
    this.alpha = 0;
    this._prevOmega = 0;

    // Transient tap impulse in local frame coordinates
    this.tapAx = 0;
    this.tapAy = 0;

    // Sub-solvers
    this.fluid = new FluidSolver(this.width, this.height, 72, 48);
    this.bubbles = new BubbleSolver(this.width, this.height, 210);
    this.sand = new SandSolver(this.width, this.height, this.palette, 12000);

    // Pre-settle silently so the initial frame opens completely calm & dead-still
    this.settleQuietly(28);
  }

  settleQuietly(steps = 28) {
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

  setPalette(paletteIndex) {
    this.paletteIndex = paletteIndex % PALETTES.length;
    this.palette = PALETTES[this.paletteIndex];
    this.sand.setPalette(this.palette);
  }

  reset(seed = Math.floor(Math.random() * 100000)) {
    this.angle = 0;
    this.omega = 0;
    this.alpha = 0;
    this._prevOmega = 0;
    this.tapAx = 0;
    this.tapAy = 0;
    this.fluid.reset();
    this.bubbles.initCalmTopAir();
    this.sand.initCalmLayers(this.palette, seed);
    this.settleQuietly(18);
  }

  // Gentle physical tap on the glass frame (dislodges stuck bubbles & sand bridges)
  triggerTap(strength = 1.0) {
    const worldX = (Math.random() - 0.5) * 240 * strength;
    const worldY = -280 * strength;
    const cos = Math.cos(this.angle);
    const sin = Math.sin(this.angle);
    this.tapAx += worldX * cos + worldY * sin;
    this.tapAy += -worldX * sin + worldY * cos;
  }

  step(frameDt, newAngle, newOmega) {
    const dt = Math.min(frameDt, 1 / 40);

    const rawAlpha = (newOmega - this._prevOmega) / Math.max(1e-4, dt);
    this.alpha = this.alpha * 0.65 + Math.max(-28, Math.min(28, rawAlpha)) * 0.35;
    this._prevOmega = newOmega;
    this.angle = newAngle;
    this.omega = newOmega;

    // Transform world gravity (0, +g) into local frame coordinates
    const gx = this.gravity * Math.sin(this.angle);
    const gy = this.gravity * Math.cos(this.angle);

    this.fluid.clearForces();

    // 1. Air bubbles (two-way coupled with fluid and previous sand load)
    this.bubbles.step(dt, gx, gy, this.alpha, this.fluid, this.tapAx, this.tapAy);

    // 2. Granular sand (collides against updated smooth air meniscus and deposits sand weight)
    this.bubbles.clearSandLoad();
    this.sand.step(dt, gx, gy, this.alpha, this.fluid, this.bubbles, this.tapAx, this.tapAy);

    // 3. Incompressible liquid velocity field
    this.fluid.step(dt, this.alpha, this.tapAx, this.tapAy);

    // Decay transient tap impulse
    this.tapAx *= 0.35;
    this.tapAy *= 0.35;
  }
}
