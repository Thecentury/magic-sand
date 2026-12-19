// Cohesive Position-Based Fluid (PBF) Air Bubble Solver
// Simulates air trapped between the two parallel glass panes with:
// - Area/volume conservation (incompressible PBF packing)
// - Surface tension / cohesion (smooth rounded bubbles, natural Plateau-Rayleigh breakup, coalescence)
// - Size-dependent buoyancy vs Hele-Shaw capillary glass-wall drag
// - Two-way coupling with both the liquid velocity field and resting sand load
// - Smooth metaball scalar field + gradient for exact sand-bubble contact & optical meniscus rendering

export class BubbleSolver {
  constructor(width, height, count = 210) {
    this.width = width;
    this.height = height;
    this.count = count;

    // Parcel state
    this.x = new Float32Array(count);
    this.y = new Float32Array(count);
    this.px = new Float32Array(count);
    this.py = new Float32Array(count);
    this.vx = new Float32Array(count);
    this.vy = new Float32Array(count);
    this.neighbors = new Float32Array(count);

    // Physical parameters tuned for 240x160 chamber (~5.8% air volume)
    this.restDist = 3.05;         // Equilibrium spacing between air parcels
    this.cohesionRadius = 5.9;    // Crisp short-range surface tension -> round bubbles & clean pinch-off
    this.wallPad = 1.8;

    // Spatial hash for air-air interaction
    this.cellSize = 6.2;
    this.gridW = Math.ceil(width / this.cellSize);
    this.gridH = Math.ceil(height / this.cellSize);
    this.cellHead = new Int32Array(this.gridW * this.gridH);
    this.next = new Int32Array(count);

    // Smooth scalar field for sub-pixel sand-bubble collision AND optical meniscus rendering
    // Always square ~2.0 sim-unit cells so both landscape and portrait chambers stay isotropic
    this.fieldW = Math.max(32, Math.round(width / 2));
    this.fieldH = Math.max(32, Math.round(height / 2));
    this.fieldDx = width / this.fieldW;
    this.fieldDy = height / this.fieldH;
    this.field = new Float32Array(this.fieldW * this.fieldH);
    this.gradX = new Float32Array(this.fieldW * this.fieldH);
    this.gradY = new Float32Array(this.fieldW * this.fieldH);
    this.threshold = 0.48;
    this.kernelR = 4.6;

    // Reaction force grid accumulated from sand grains pressing onto bubbles
    this.sandLoadX = new Float32Array(this.fieldW * this.fieldH);
    this.sandLoadY = new Float32Array(this.fieldW * this.fieldH);

    // Reusable buffers for XSPH velocity smoothing
    this.dvx = new Float32Array(count);
    this.dvy = new Float32Array(count);

    this.initCalmTopAir();
  }

  initCalmTopAir() {
    // Initialize air peacefully along the top glass edge as 4 calm, naturally spaced
    // rounded air cushions (authentic settled sand frame top meniscus).
    const n = this.count;
    const pockets = [
      { cx: this.width * 0.16, span: this.width * 0.16, count: Math.round(n * 0.19) },
      { cx: this.width * 0.41, span: this.width * 0.23, count: Math.round(n * 0.29) },
      { cx: this.width * 0.67, span: this.width * 0.20, count: Math.round(n * 0.27) },
      { cx: this.width * 0.87, span: this.width * 0.15, count: n - Math.round(n * 0.19) - Math.round(n * 0.29) - Math.round(n * 0.27) },
    ];

    let idx = 0;
    const baseRows = Math.max(3, Math.round(n / Math.max(24, (this.width - 16) / 3.25)));
    for (let p = 0; p < pockets.length; p++) {
      const pk = pockets[p];
      const rows = baseRows;
      const cols = Math.max(2, Math.ceil(pk.count / rows));
      const stepX = pk.span / Math.max(1, cols - 1);
      const stepY = 2.85;
      const xStart = pk.cx - pk.span * 0.5;

      let local = 0;
      for (let r = 0; r < rows && local < pk.count && idx < n; r++) {
        for (let c = 0; c < cols && local < pk.count && idx < n; c++) {
          const jx = (((idx * 37 + p * 11) % 19) - 9) * 0.055;
          const jy = (((idx * 53 + p * 7) % 17) - 8) * 0.045;
          let x = xStart + c * stepX + (r % 2) * (stepX * 0.45) + jx;
          let y = this.wallPad + 0.35 + r * stepY + jy;
          if (x < this.wallPad) x = this.wallPad;
          if (x > this.width - this.wallPad) x = this.width - this.wallPad;
          if (y > this.height - this.wallPad) y = this.height - this.wallPad;

          this.x[idx] = x;
          this.y[idx] = y;
          this.px[idx] = x;
          this.py[idx] = y;
          this.vx[idx] = 0;
          this.vy[idx] = 0;
          this.neighbors[idx] = 5;
          idx++;
          local++;
        }
      }
    }

    this.sandLoadX.fill(0);
    this.sandLoadY.fill(0);
    this.buildField();
  }

  clearSandLoad() {
    this.sandLoadX.fill(0);
    this.sandLoadY.fill(0);
  }

  addSandReaction(x, y, fx, fy) {
    const fi = (x / this.fieldDx) | 0;
    const fj = (y / this.fieldDy) | 0;
    if (fi >= 0 && fi < this.fieldW && fj >= 0 && fj < this.fieldH) {
      const idx = fj * this.fieldW + fi;
      this.sandLoadX[idx] += fx;
      this.sandLoadY[idx] += fy;
    }
  }

  buildSpatialHash() {
    this.cellHead.fill(-1);
    const invCs = 1 / this.cellSize;
    const gw = this.gridW;
    const gh = this.gridH;
    const x = this.x;
    const y = this.y;
    const head = this.cellHead;
    const next = this.next;

    for (let i = 0; i < this.count; i++) {
      let cx = (x[i] * invCs) | 0;
      let cy = (y[i] * invCs) | 0;
      if (cx < 0) cx = 0; else if (cx >= gw) cx = gw - 1;
      if (cy < 0) cy = 0; else if (cy >= gh) cy = gh - 1;
      const c = cy * gw + cx;
      next[i] = head[c];
      head[c] = i;
    }
  }

  step(dt, gx, gy, alpha, fluid, tapAx = 0, tapAy = 0) {
    const n = this.count;
    const x = this.x;
    const y = this.y;
    const px = this.px;
    const py = this.py;
    const vx = this.vx;
    const vy = this.vy;
    const neighbors = this.neighbors;

    const cxFrame = this.width * 0.5;
    const cyFrame = this.height * 0.5;
    const fw = this.fieldW;
    const fh = this.fieldH;
    const invFdx = 1 / this.fieldDx;
    const invFdy = 1 / this.fieldDy;
    const loadX = this.sandLoadX;
    const loadY = this.sandLoadY;
    const invDt = 1 / dt;

    // 1. Buoyancy, sand load reaction, fluid drag, rotational inertia, and capillary pinning
    for (let i = 0; i < n; i++) {
      px[i] = x[i];
      py[i] = y[i];

      const fu = fluid.sampleU(x[i], y[i]);
      const fv = fluid.sampleV(x[i], y[i]);

      // Size-dependent buoyancy mobility (Hele-Shaw Bretherton capillary scaling)
      // Plus subtle Rayleigh-Taylor spatial instability modulation so flat bottom air
      // ribbons naturally pinch into multiple rising bubbles when flipped!
      const sizeFactor = 0.45 + 0.55 * Math.min(1.0, neighbors[i] / 6.2);
      const rtWave = 1.0 + 0.12 * Math.sin(x[i] * 0.155 + y[i] * 0.09);
      const buoyScale = 0.88 * sizeFactor * rtWave;

      let ax = -gx * buoyScale;
      let ay = -gy * buoyScale;

      // Rotational inertial acceleration + tap
      const rx = x[i] - cxFrame;
      const ry = y[i] - cyFrame;
      ax += alpha * ry * 0.35 + tapAx * 0.55;
      ay += -alpha * rx * 0.35 + tapAy * 0.55;

      // Sample resting sand weight acting on this region of the bubble
      const fi = Math.max(0, Math.min(fw - 1, (x[i] * invFdx) | 0));
      const fj = Math.max(0, Math.min(fh - 1, (y[i] * invFdy) | 0));
      let sLx = 0;
      let sLy = 0;
      for (let dj = -1; dj <= 1; dj++) {
        const jj = fj + dj;
        if (jj < 0 || jj >= fh) continue;
        const row = jj * fw;
        for (let di = -1; di <= 1; di++) {
          const ii = fi + di;
          if (ii < 0 || ii >= fw) continue;
          const idx = row + ii;
          sLx += loadX[idx];
          sLy += loadY[idx];
        }
      }

      // Sand pushing down on a bubble genuinely slows/stalls it and deflects it sideways
      // around dense sand streams so channels open organically between bubbles!
      const sandWeightScale = 1.9;
      let sax = sLx * sandWeightScale;
      let say = sLy * sandWeightScale;
      const saMag = Math.hypot(sax, say);
      const maxSandAcc = 140;
      if (saMag > maxSandAcc) {
        const sc = maxSandAcc / saMag;
        sax *= sc;
        say *= sc;
      }
      ax += sax;
      ay += say;

      // Viscous drag toward surrounding fluid velocity
      const relVx = vx[i] - fu;
      const relVy = vy[i] - fv;
      const dragK = 7.2;
      ax -= relVx * dragK;
      ay -= relVy * dragK;

      let nvx = vx[i] + ax * dt;
      let nvy = vy[i] + ay * dt;

      // Gentle Hele-Shaw capillary glass-wall drag (gradual, serene rise)
      const spd = Math.hypot(nvx, nvy);
      const pinThresh = 3.6 * (1.2 - 0.45 * sizeFactor);
      if (spd > 1e-4) {
        const pinDrop = Math.min(spd * 0.45, pinThresh * dt * 2.2);
        const scale = Math.max(0, spd - pinDrop) / spd;
        nvx *= scale;
        nvy *= scale;
      }

      const maxSpd = 40;
      const newSpd = Math.hypot(nvx, nvy);
      if (newSpd > maxSpd) {
        const s = maxSpd / newSpd;
        nvx *= s;
        nvy *= s;
      }

      vx[i] = nvx;
      vy[i] = nvy;

      // Transfer bubble wake upward into fluid (lifts trailing wisps of fine sand!)
      fluid.addForce(x[i], y[i], (nvx - fu) * 2.4 - gx * 0.08, (nvy - fv) * 2.4 - gy * 0.08);
    }

    // 2. Pairwise surface tension cohesion (rounded bubbles, coalescence, & natural breakup under shear)
    this.buildSpatialHash();
    const gw = this.gridW;
    const gh = this.gridH;
    const invCs = 1 / this.cellSize;
    const head = this.cellHead;
    const next = this.next;
    const d0 = this.restDist;
    const h = this.cohesionRadius;
    const h2 = h * h;
    const cohesionStrength = 104;

    neighbors.fill(0);

    for (let i = 0; i < n; i++) {
      const xi = x[i];
      const yi = y[i];
      let cx = (xi * invCs) | 0;
      let cy = (yi * invCs) | 0;
      if (cx < 0) cx = 0; else if (cx >= gw) cx = gw - 1;
      if (cy < 0) cy = 0; else if (cy >= gh) cy = gh - 1;

      const x0 = cx > 0 ? cx - 1 : 0;
      const x1 = cx < gw - 1 ? cx + 1 : gw - 1;
      const y0 = cy > 0 ? cy - 1 : 0;
      const y1 = cy < gh - 1 ? cy + 1 : gh - 1;

      for (let nyC = y0; nyC <= y1; nyC++) {
        const row = nyC * gw;
        for (let nxC = x0; nxC <= x1; nxC++) {
          let j = head[row + nxC];
          while (j !== -1) {
            if (j > i) {
              const dx = x[j] - xi;
              const dy = y[j] - yi;
              const r2 = dx * dx + dy * dy;
              if (r2 > 1e-6 && r2 < h2) {
                const r = Math.sqrt(r2);
                const w = 1 - r / h;
                neighbors[i] += w;
                neighbors[j] += w;

                if (r > d0 * 0.96) {
                  const t = (r - d0 * 0.96) / (h - d0 * 0.96);
                  const fMag = cohesionStrength * t * (1 - t) * (1 - t) * dt;
                  const fx = (dx / r) * fMag;
                  const fy = (dy / r) * fMag;
                  vx[i] += fx;
                  vy[i] += fy;
                  vx[j] -= fx;
                  vy[j] -= fy;
                }
              }
            }
            j = next[j];
          }
        }
      }
    }

    for (let i = 0; i < n; i++) {
      x[i] += vx[i] * dt;
      y[i] += vy[i] * dt;
    }

    // 3. Position-Based Incompressibility & Wall Constraints
    const pad = this.wallPad;
    const maxX = this.width - pad;
    const maxY = this.height - pad;
    const d0Sq = d0 * d0;

    for (let iter = 0; iter < 4; iter++) {
      this.buildSpatialHash();

      for (let i = 0; i < n; i++) {
        let xi = x[i];
        let yi = y[i];
        let cx = (xi * invCs) | 0;
        let cy = (yi * invCs) | 0;
        if (cx < 0) cx = 0; else if (cx >= gw) cx = gw - 1;
        if (cy < 0) cy = 0; else if (cy >= gh) cy = gh - 1;

        const x0 = cx > 0 ? cx - 1 : 0;
        const x1 = cx < gw - 1 ? cx + 1 : gw - 1;
        const y0 = cy > 0 ? cy - 1 : 0;
        const y1 = cy < gh - 1 ? cy + 1 : gh - 1;

        for (let nyC = y0; nyC <= y1; nyC++) {
          const row = nyC * gw;
          for (let nxC = x0; nxC <= x1; nxC++) {
            let j = head[row + nxC];
            while (j !== -1) {
              if (j > i) {
                const dx = x[j] - xi;
                const dy = y[j] - yi;
                const r2 = dx * dx + dy * dy;
                if (r2 < d0Sq && r2 > 1e-8) {
                  const r = Math.sqrt(r2);
                  const corr = (d0 - r) * 0.48;
                  const nxV = dx / r;
                  const nyV = dy / r;
                  xi -= nxV * corr;
                  yi -= nyV * corr;
                  x[j] += nxV * corr;
                  y[j] += nyV * corr;
                }
              }
              j = next[j];
            }
          }
        }

        if (xi < pad) xi = pad; else if (xi > maxX) xi = maxX;
        if (yi < pad) yi = pad; else if (yi > maxY) yi = maxY;
        x[i] = xi;
        y[i] = yi;
      }
    }

    // 4. Derive velocities + subtle XSPH internal bubble smoothing
    for (let i = 0; i < n; i++) {
      vx[i] = (x[i] - px[i]) * invDt;
      vy[i] = (y[i] - py[i]) * invDt;
    }

    const dvx = this.dvx;
    const dvy = this.dvy;
    dvx.fill(0);
    dvy.fill(0);
    const xsphK = 0.08;
    const smoothR2 = (d0 * 1.6) * (d0 * 1.6);

    for (let i = 0; i < n; i++) {
      const xi = x[i];
      const yi = y[i];
      let cx = (xi * invCs) | 0;
      let cy = (yi * invCs) | 0;
      if (cx < 0) cx = 0; else if (cx >= gw) cx = gw - 1;
      if (cy < 0) cy = 0; else if (cy >= gh) cy = gh - 1;

      const x0 = cx > 0 ? cx - 1 : 0;
      const x1 = cx < gw - 1 ? cx + 1 : gw - 1;
      const y0 = cy > 0 ? cy - 1 : 0;
      const y1 = cy < gh - 1 ? cy + 1 : gh - 1;

      for (let nyC = y0; nyC <= y1; nyC++) {
        const row = nyC * gw;
        for (let nxC = x0; nxC <= x1; nxC++) {
          let j = head[row + nxC];
          while (j !== -1) {
            if (j > i) {
              const dx = x[j] - xi;
              const dy = y[j] - yi;
              const r2 = dx * dx + dy * dy;
              if (r2 < smoothR2) {
                const w = xsphK * (1 - r2 / smoothR2);
                const dVx = (vx[j] - vx[i]) * w;
                const dVy = (vy[j] - vy[i]) * w;
                dvx[i] += dVx;
                dvy[i] += dVy;
                dvx[j] -= dVx;
                dvy[j] -= dVy;
              }
            }
            j = next[j];
          }
        }
      }
    }

    for (let i = 0; i < n; i++) {
      vx[i] += dvx[i];
      vy[i] += dvy[i];
    }

    // 5. Rebuild smooth metaball scalar field & gradients
    this.buildField();
  }

  buildField() {
    const fw = this.fieldW;
    const fh = this.fieldH;
    const dx = this.fieldDx;
    const dy = this.fieldDy;
    const invDx = 1 / dx;
    const invDy = 1 / dy;
    const field = this.field;
    field.fill(0);

    const R = this.kernelR;
    const R2 = R * R;
    const invR2 = 1 / R2;
    const spanX = Math.ceil(R * invDx);
    const spanY = Math.ceil(R * invDy);
    const x = this.x;
    const y = this.y;

    for (let i = 0; i < this.count; i++) {
      const px = x[i];
      const py = y[i];
      const ci = (px * invDx) | 0;
      const cj = (py * invDy) | 0;
      const i0 = ci > spanX ? ci - spanX : 0;
      const i1 = ci + spanX < fw ? ci + spanX : fw - 1;
      const j0 = cj > spanY ? cj - spanY : 0;
      const j1 = cj + spanY < fh ? cj + spanY : fh - 1;

      for (let jj = j0; jj <= j1; jj++) {
        const ddy = (jj + 0.5) * dy - py;
        const ddy2 = ddy * ddy;
        const row = jj * fw;
        for (let ii = i0; ii <= i1; ii++) {
          const ddx = (ii + 0.5) * dx - px;
          const r2 = ddx * ddx + ddy2;
          if (r2 < R2) {
            const q = 1 - r2 * invR2;
            field[row + ii] += q * q * q;
          }
        }
      }
    }

    const gxArr = this.gradX;
    const gyArr = this.gradY;
    const inv2Dx = 0.5 / dx;
    const inv2Dy = 0.5 / dy;

    for (let j = 0; j < fh; j++) {
      const row = j * fw;
      const rowD = (j > 0 ? j - 1 : 0) * fw;
      const rowU = (j < fh - 1 ? j + 1 : fh - 1) * fw;
      for (let i = 0; i < fw; i++) {
        const iL = i > 0 ? i - 1 : 0;
        const iR = i < fw - 1 ? i + 1 : fw - 1;
        gxArr[row + i] = (field[row + iR] - field[row + iL]) * inv2Dx;
        gyArr[row + i] = (field[rowU + i] - field[rowD + i]) * inv2Dy;
      }
    }
  }

  sampleField(x, y, out) {
    const fw = this.fieldW;
    const fh = this.fieldH;
    let gx = x / this.fieldDx - 0.5;
    let gy = y / this.fieldDy - 0.5;
    if (gx < 0) gx = 0; else if (gx > fw - 1.001) gx = fw - 1.001;
    if (gy < 0) gy = 0; else if (gy > fh - 1.001) gy = fh - 1.001;
    const i0 = gx | 0;
    const j0 = gy | 0;
    const tx = gx - i0;
    const ty = gy - j0;
    const w00 = (1 - tx) * (1 - ty);
    const w10 = tx * (1 - ty);
    const w01 = (1 - tx) * ty;
    const w11 = tx * ty;
    const r0 = j0 * fw + i0;
    const r1 = r0 + fw;

    const f = this.field;
    const fx = this.gradX;
    const fy = this.gradY;
    out.val = f[r0] * w00 + f[r0 + 1] * w10 + f[r1] * w01 + f[r1 + 1] * w11;
    out.gx  = fx[r0] * w00 + fx[r0 + 1] * w10 + fx[r1] * w01 + fx[r1 + 1] * w11;
    out.gy  = fy[r0] * w00 + fy[r0 + 1] * w10 + fy[r1] * w01 + fy[r1 + 1] * w11;
  }
}
