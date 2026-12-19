// 2D Incompressible Viscous Hele-Shaw Fluid Solver (Staggered MAC Grid)
// Simulates the glycerin-water medium sealed between two parallel glass panes.
// Includes Hele-Shaw plate drag, viscous shear diffusion, rotational frame inertia,
// two-way momentum exchange with sand & air bubbles, and divergence-free projection.

export class FluidSolver {
  constructor(width, height, nx = 90, ny = 60) {
    this.width = width;
    this.height = height;
    this.nx = nx;
    this.ny = ny;
    this.dx = width / nx;
    this.dy = height / ny;
    this.invDx = nx / width;
    this.invDy = ny / height;

    // Staggered MAC velocities:
    // u lives at vertical cell faces: (nx + 1) x ny, position (i * dx, (j + 0.5) * dy)
    // v lives at horizontal cell faces: nx x (ny + 1), position ((i + 0.5) * dx, j * dy)
    this.uStride = nx + 1;
    this.u = new Float32Array((nx + 1) * ny);
    this.uTmp = new Float32Array((nx + 1) * ny);
    this.fu = new Float32Array((nx + 1) * ny);

    this.vStride = nx;
    this.v = new Float32Array(nx * (ny + 1));
    this.vTmp = new Float32Array(nx * (ny + 1));
    this.fv = new Float32Array(nx * (ny + 1));

    // Cell-centered pressure & divergence
    this.p = new Float32Array(nx * ny);
    this.div = new Float32Array(nx * ny);

    // Physical tuning for calm water-glycerin Hele-Shaw cell
    this.plateDrag = 2.6;       // Linear viscous drag from close parallel glass panes
    this.viscosity = 2.2;       // In-plane kinematic viscosity (sim units^2 / s)
    this.pressureIters = 14;    // SOR Gauss-Seidel iterations
    this.sorOmega = 1.48;
  }

  reset() {
    this.u.fill(0);
    this.v.fill(0);
    this.uTmp.fill(0);
    this.vTmp.fill(0);
    this.fu.fill(0);
    this.fv.fill(0);
    this.p.fill(0);
  }

  clearForces() {
    this.fu.fill(0);
    this.fv.fill(0);
  }

  // Splat a continuous body force / acceleration impulse at (x, y)
  addForce(x, y, fx, fy) {
    const nx = this.nx;
    const ny = this.ny;
    const uStride = this.uStride;

    // Splat fx onto u-grid (i * dx, (j + 0.5) * dy)
    let gx = x * this.invDx;
    let gy = y * this.invDy - 0.5;
    let i0 = Math.floor(gx);
    let j0 = Math.floor(gy);
    let tx = gx - i0;
    let ty = gy - j0;
    if (i0 < 0) { i0 = 0; tx = 0; } else if (i0 >= nx) { i0 = nx - 1; tx = 1; }
    if (j0 < 0) { j0 = 0; ty = 0; } else if (j0 >= ny - 1) { j0 = ny - 2; ty = 1; }
    const row0 = j0 * uStride;
    const row1 = row0 + uStride;
    this.fu[row0 + i0]     += fx * (1 - tx) * (1 - ty);
    this.fu[row0 + i0 + 1] += fx * tx * (1 - ty);
    this.fu[row1 + i0]     += fx * (1 - tx) * ty;
    this.fu[row1 + i0 + 1] += fx * tx * ty;

    // Splat fy onto v-grid ((i + 0.5) * dx, j * dy)
    gx = x * this.invDx - 0.5;
    gy = y * this.invDy;
    i0 = Math.floor(gx);
    j0 = Math.floor(gy);
    tx = gx - i0;
    ty = gy - j0;
    if (i0 < 0) { i0 = 0; tx = 0; } else if (i0 >= nx - 1) { i0 = nx - 2; tx = 1; }
    if (j0 < 0) { j0 = 0; ty = 0; } else if (j0 >= ny) { j0 = ny - 1; ty = 1; }
    const vRow0 = j0 * nx;
    const vRow1 = vRow0 + nx;
    this.fv[vRow0 + i0]     += fy * (1 - tx) * (1 - ty);
    this.fv[vRow0 + i0 + 1] += fy * tx * (1 - ty);
    this.fv[vRow1 + i0]     += fy * (1 - tx) * ty;
    this.fv[vRow1 + i0 + 1] += fy * tx * ty;
  }

  sampleU(x, y) {
    const nx = this.nx;
    const ny = this.ny;
    const uStride = this.uStride;
    let gx = x * this.invDx;
    let gy = y * this.invDy - 0.5;
    if (gx < 0) gx = 0; else if (gx > nx) gx = nx;
    if (gy < 0) gy = 0; else if (gy > ny - 1) gy = ny - 1;
    let i0 = gx | 0;
    let j0 = gy | 0;
    if (i0 >= nx) i0 = nx - 1;
    if (j0 >= ny - 1) j0 = ny - 2;
    const tx = gx - i0;
    const ty = gy - j0;
    const r0 = j0 * uStride + i0;
    const r1 = r0 + uStride;
    const u = this.u;
    return (u[r0] * (1 - tx) + u[r0 + 1] * tx) * (1 - ty)
         + (u[r1] * (1 - tx) + u[r1 + 1] * tx) * ty;
  }

  sampleV(x, y) {
    const nx = this.nx;
    const ny = this.ny;
    let gx = x * this.invDx - 0.5;
    let gy = y * this.invDy;
    if (gx < 0) gx = 0; else if (gx > nx - 1) gx = nx - 1;
    if (gy < 0) gy = 0; else if (gy > ny) gy = ny;
    let i0 = gx | 0;
    let j0 = gy | 0;
    if (i0 >= nx - 1) i0 = nx - 2;
    if (j0 >= ny) j0 = ny - 1;
    const tx = gx - i0;
    const ty = gy - j0;
    const r0 = j0 * nx + i0;
    const r1 = r0 + nx;
    const v = this.v;
    return (v[r0] * (1 - tx) + v[r0 + 1] * tx) * (1 - ty)
         + (v[r1] * (1 - tx) + v[r1 + 1] * tx) * ty;
  }

  // Advance fluid by dt given frame angular acceleration alpha (rad/s^2) and tap impulse
  step(dt, alpha, tapAx = 0, tapAy = 0) {
    const nx = this.nx;
    const ny = this.ny;
    const dx = this.dx;
    const dy = this.dy;
    const uStride = this.uStride;
    const u = this.u;
    const v = this.v;
    const fu = this.fu;
    const fv = this.fv;

    const cx = this.width * 0.5;
    const cy = this.height * 0.5;
    const dragFactor = Math.exp(-this.plateDrag * dt);

    // 1. Apply accumulated forces (sand/air coupling), Euler rotational force, tap, and plate drag
    // Note: in local frame rotating at angle theta (CW positive in screen coords),
    // Euler inertial acceleration is (+alpha * ry, -alpha * rx)
    for (let j = 0; j < ny; j++) {
      const ry = (j + 0.5) * dy - cy;
      const row = j * uStride;
      for (let i = 1; i < nx; i++) {
        const idx = row + i;
        const eulerX = alpha * ry * 0.55;
        let val = (u[idx] + dt * (fu[idx] + eulerX + tapAx)) * dragFactor;
        if (val > 140) val = 140;
        else if (val < -140) val = -140;
        u[idx] = val;
      }
      u[row] = 0;
      u[row + nx] = 0;
    }

    for (let j = 1; j < ny; j++) {
      const row = j * nx;
      for (let i = 0; i < nx; i++) {
        const rx = (i + 0.5) * dx - cx;
        const idx = row + i;
        const eulerY = -alpha * rx * 0.55;
        let val = (v[idx] + dt * (fv[idx] + eulerY + tapAy)) * dragFactor;
        if (val > 140) val = 140;
        else if (val < -140) val = -140;
        v[idx] = val;
      }
    }
    // Enforce zero normal flow at top and bottom walls
    for (let i = 0; i < nx; i++) {
      v[i] = 0;
      v[ny * nx + i] = 0;
    }

    // 2. Semi-Lagrangian advection + explicit viscous smoothing
    const uTmp = this.uTmp;
    const vTmp = this.vTmp;
    const viscC = Math.min(0.2, (this.viscosity * dt) / (dx * dx));

    for (let j = 0; j < ny; j++) {
      const y = (j + 0.5) * dy;
      const row = j * uStride;
      for (let i = 1; i < nx; i++) {
        const x = i * dx;
        const idx = row + i;
        const vx = u[idx];
        // Average surrounding v to u face
        const vy = 0.25 * (
          v[j * nx + i - 1] + v[j * nx + i] +
          v[(j + 1) * nx + i - 1] + v[(j + 1) * nx + i]
        );
        const adv = this.sampleU(x - dt * vx, y - dt * vy);
        // Subtle viscous diffusion
        const uL = u[idx - 1];
        const uR = u[idx + 1];
        const uD = j > 0 ? u[idx - uStride] : 0;
        const uU = j < ny - 1 ? u[idx + uStride] : 0;
        uTmp[idx] = adv + viscC * (uL + uR + uD + uU - 4 * u[idx]);
      }
      uTmp[row] = 0;
      uTmp[row + nx] = 0;
    }

    for (let j = 1; j < ny; j++) {
      const y = j * dy;
      const row = j * nx;
      for (let i = 0; i < nx; i++) {
        const x = (i + 0.5) * dx;
        const idx = row + i;
        const vy = v[idx];
        const vx = 0.25 * (
          u[(j - 1) * uStride + i] + u[(j - 1) * uStride + i + 1] +
          u[j * uStride + i] + u[j * uStride + i + 1]
        );
        const adv = this.sampleV(x - dt * vx, y - dt * vy);
        const vL = i > 0 ? v[idx - 1] : 0;
        const vR = i < nx - 1 ? v[idx + 1] : 0;
        const vD = v[idx - nx];
        const vU = v[idx + nx];
        vTmp[idx] = adv + viscC * (vL + vR + vD + vU - 4 * v[idx]);
      }
    }
    for (let i = 0; i < nx; i++) {
      vTmp[i] = 0;
      vTmp[ny * nx + i] = 0;
    }

    u.set(uTmp);
    v.set(vTmp);

    // 3. Divergence-free pressure projection (incompressibility)
    this.project();
  }

  project() {
    const nx = this.nx;
    const ny = this.ny;
    const uStride = this.uStride;
    const u = this.u;
    const v = this.v;
    const p = this.p;
    const div = this.div;

    // Warm-start pressure slightly damped for faster convergence
    for (let k = 0; k < p.length; k++) {
      p[k] *= 0.65;
    }

    // Compute divergence in each cell
    for (let j = 0; j < ny; j++) {
      const uRow = j * uStride;
      const vRow = j * nx;
      const pRow = j * nx;
      for (let i = 0; i < nx; i++) {
        div[pRow + i] = (u[uRow + i + 1] - u[uRow + i]) + (v[vRow + nx + i] - v[vRow + i]);
      }
    }

    // Solve Laplacian(p) = div with Neumann boundary conditions via SOR
    const omega = this.sorOmega;
    const iters = this.pressureIters;
    for (let iter = 0; iter < iters; iter++) {
      for (let j = 0; j < ny; j++) {
        const row = j * nx;
        const hasD = j > 0;
        const hasU = j < ny - 1;
        for (let i = 0; i < nx; i++) {
          const idx = row + i;
          let sum = 0;
          let cnt = 0;
          if (i > 0)      { sum += p[idx - 1]; cnt++; }
          if (i < nx - 1) { sum += p[idx + 1]; cnt++; }
          if (hasD)       { sum += p[idx - nx]; cnt++; }
          if (hasU)       { sum += p[idx + nx]; cnt++; }
          const target = (sum - div[idx]) / cnt;
          p[idx] += omega * (target - p[idx]);
        }
      }
    }

    // Subtract pressure gradient from u and v
    for (let j = 0; j < ny; j++) {
      const uRow = j * uStride;
      const pRow = j * nx;
      for (let i = 1; i < nx; i++) {
        u[uRow + i] -= p[pRow + i] - p[pRow + i - 1];
      }
    }

    for (let j = 1; j < ny; j++) {
      const vRow = j * nx;
      const pRow = j * nx;
      for (let i = 0; i < nx; i++) {
        v[vRow + i] -= p[pRow + i] - p[pRow - nx + i];
      }
    }
  }
}
