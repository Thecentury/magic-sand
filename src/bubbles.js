// Fluid Gas + Young-Laplace Surface-Tension Air Bubble Solver (PBF)
// Simulates real deformable air bubbles trapped between two parallel glass panes:
// - Zero-shear Position-Based Fluid (PBF) gas incompressibility so bubbles change shape effortlessly
// - True Young-Laplace curvature surface tension (via multi-scale smoothed density gradient)
//   that rapidly pulls sharp/uneven edges into taut, glossy rounded arcs and oval lenses
// - Natural coalescence, smooth deformation around sand, and clean droplet pinch-off
// - C2-smoothed scalar field & normals for silk-smooth meniscus optics and sub-pixel sand contact

export class BubbleSolver {
  constructor(width, height, count = 210) {
    this.width = width;
    this.height = height;
    this.count = count;

    // Gas parcel state
    this.x = new Float32Array(count);
    this.y = new Float32Array(count);
    this.px = new Float32Array(count);
    this.py = new Float32Array(count);
    this.vx = new Float32Array(count);
    this.vy = new Float32Array(count);
    this.neighbors = new Float32Array(count);

    // PBF scratch buffers (zero-shear fluid gas pressure)
    this.lambda = new Float32Array(count);
    this.corrX = new Float32Array(count);
    this.corrY = new Float32Array(count);
    this.dvx = new Float32Array(count);
    this.dvy = new Float32Array(count);

    // Gas & surface-tension parameters
    this.hGas = 6.8;              // PBF gas pressure kernel radius
    this.restDensity = 0.056;     // Exact 2D equilibrium density for ~3.05 sim-unit spacing
    this.cohesionRadius = 7.4;    // Short-range cohesive binding for small bubbles
    this.wallPad = 2.0;

    // Spatial hash for air-air PBF interaction
    this.cellSize = 7.8;
    this.gridW = Math.ceil(width / this.cellSize);
    this.gridH = Math.ceil(height / this.cellSize);
    this.cellHead = new Int32Array(this.gridW * this.gridH);
    this.next = new Int32Array(count);

    // Smooth isotropic scalar field (~2.0 sim-unit cells) for meniscus optics & sand contact
    this.fieldW = Math.max(32, Math.round(width / 2));
    this.fieldH = Math.max(32, Math.round(height / 2));
    this.fieldDx = width / this.fieldW;
    this.fieldDy = height / this.fieldH;
    const fLen = this.fieldW * this.fieldH;
    this.field = new Float32Array(fLen);
    this.fieldTmp = new Float32Array(fLen);
    this.fieldSmooth = new Float32Array(fLen); // Wider Gaussian blur for Young-Laplace curvature force
    this.gradX = new Float32Array(fLen);
    this.gradY = new Float32Array(fLen);
    this.surfGradX = new Float32Array(fLen);
    this.surfGradY = new Float32Array(fLen);

    // Wide metaball kernel (ratio ~2.0x parcel spacing) + binomial smoothing -> silky C2 bubble edges!
    this.kernelR = 6.1;
    this.threshold = 0.62;

    // Reaction force grid accumulated from sand grains pressing onto bubbles
    this.sandLoadX = new Float32Array(fLen);
    this.sandLoadY = new Float32Array(fLen);

    this.initCalmTopAir();
  }

  initCalmTopAir() {
    // Initialize air as 3 cleanly spaced, smooth resting pockets along the top glass edge
    const n = this.count;
    const pockets = [
      { cx: this.width * 0.22, rx: this.width * 0.13, count: Math.round(n * 0.28) },
      { cx: this.width * 0.54, rx: this.width * 0.17, count: Math.round(n * 0.44) },
      { cx: this.width * 0.83, rx: this.width * 0.11, count: n - Math.round(n * 0.28) - Math.round(n * 0.44) },
    ];

    let idx = 0;
    for (let p = 0; p < pockets.length; p++) {
      const pk = pockets[p];
      // Pack parcels smoothly inside a rounded half-ellipse resting against y = wallPad
      const ry = Math.max(5.5, Math.min(13.5, (pk.count * 9.0) / Math.max(12, pk.rx * 2.2)));
      for (let k = 0; k < pk.count && idx < n; k++) {
        // Golden-angle Vogel disk distribution squished into a smooth top-hugging lens
        const f = (k + 0.5) / pk.count;
        const rNorm = Math.sqrt(f);
        const theta = k * 2.39996323;
        const lx = Math.cos(theta) * rNorm * pk.rx;
        const ly = Math.abs(Math.sin(theta)) * rNorm * ry;
        let x = pk.cx + lx;
        let y = this.wallPad + 0.4 + ly;
        if (x < this.wallPad) x = this.wallPad;
        if (x > this.width - this.wallPad) x = this.width - this.wallPad;
        if (y > this.height - this.wallPad) y = this.height - this.wallPad;

        this.x[idx] = x;
        this.y[idx] = y;
        this.px[idx] = x;
        this.py[idx] = y;
        this.vx[idx] = 0;
        this.vy[idx] = 0;
        this.neighbors[idx] = 6;
        idx++;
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
    const field = this.field;
    const sgx = this.surfGradX;
    const sgy = this.surfGradY;
    const invDt = 1 / dt;

    // 1. Apply buoyancy, Young-Laplace surface tension, sand load, fluid drag, and rotational inertia
    for (let i = 0; i < n; i++) {
      px[i] = x[i];
      py[i] = y[i];

      const xi = x[i];
      const yi = y[i];
      const fu = fluid.sampleU(xi, yi);
      const fv = fluid.sampleV(xi, yi);

      // Size-dependent buoyancy (larger bubbles rise more readily than tiny droplets)
      const sizeFactor = 0.42 + 0.58 * Math.min(1.0, neighbors[i] / 6.5);
      // Subtle Rayleigh-Taylor instability modulation so flat bottom cushions split organically into bubbles
      const rtWave = 1.0 + 0.11 * Math.sin(xi * 0.145 + yi * 0.085);
      const buoyScale = 0.84 * sizeFactor * rtWave;

      let ax = -gx * buoyScale;
      let ay = -gy * buoyScale;

      // Rotational Euler inertial acceleration + tap impulse
      const rx = xi - cxFrame;
      const ry = yi - cyFrame;
      ax += alpha * ry * 0.35 + tapAx * 0.55;
      ay += -alpha * rx * 0.35 + tapAy * 0.55;

      // TRUE YOUNG-LAPLACE SURFACE TENSION:
      // Sample the wide-Gaussian smoothed field gradient (surfGrad) at this parcel.
      // At sharp convex bumps/uneven edges, surfGrad points strongly inward toward the bubble bulk,
      // rapidly rounding every irregular protrusion into a taut, smooth circular/oval meniscus!
      // Deep inside the bubble, surfGrad ~ 0 so the interior gas flows freely without stiffening.
      let gfx = xi * invFdx - 0.5;
      let gfy = yi * invFdy - 0.5;
      if (gfx < 0) gfx = 0; else if (gfx > fw - 1.001) gfx = fw - 1.001;
      if (gfy < 0) gfy = 0; else if (gfy > fh - 1.001) gfy = fh - 1.001;
      const bi = gfx | 0;
      const bj = gfy | 0;
      const btx = gfx - bi;
      const bty = gfy - bj;
      const w00 = (1 - btx) * (1 - bty);
      const w10 = btx * (1 - bty);
      const w01 = (1 - btx) * bty;
      const w11 = btx * bty;
      const r0 = bj * fw + bi;
      const r1 = r0 + fw;

      const sGx = sgx[r0] * w00 + sgx[r0 + 1] * w10 + sgx[r1] * w01 + sgx[r1 + 1] * w11;
      const sGy = sgy[r0] * w00 + sgy[r0 + 1] * w10 + sgy[r1] * w01 + sgy[r1 + 1] * w11;
      const localVal = field[r0] * w00 + field[r0 + 1] * w10 + field[r1] * w01 + field[r1 + 1] * w11;

      // Stronger inward snap for sharp tips/protrusions (lower localVal near surface)
      const tipBoost = localVal < 1.25 ? (1.75 - localVal * 0.6) : 1.0;
      const surfTensionK = 260 * Math.max(0.8, tipBoost);
      let stAx = sGx * surfTensionK;
      let stAy = sGy * surfTensionK;
      const stMag = Math.hypot(stAx, stAy);
      if (stMag > 160) {
        const sc = 160 / stMag;
        stAx *= sc;
        stAy *= sc;
      }
      ax += stAx;
      ay += stAy;

      // Sample resting sand weight pressing onto this bubble region
      const fi = Math.max(0, Math.min(fw - 1, (xi * invFdx) | 0));
      const fj = Math.max(0, Math.min(fh - 1, (yi * invFdy) | 0));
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

      const sandWeightScale = 1.75;
      let sax = sLx * sandWeightScale;
      let say = sLy * sandWeightScale;
      const saMag = Math.hypot(sax, say);
      if (saMag > 135) {
        const sc = 135 / saMag;
        sax *= sc;
        say *= sc;
      }
      ax += sax;
      ay += say;

      // Smooth viscous Hele-Shaw drag (NO sticky Coulomb freezing, so bubbles always relax smoothly!)
      const relVx = vx[i] - fu;
      const relVy = vy[i] - fv;
      const dragK = 6.4;
      ax -= relVx * dragK;
      ay -= relVy * dragK;

      let nvx = vx[i] + ax * dt;
      let nvy = vy[i] + ay * dt;

      const maxSpd = 52;
      const newSpd = Math.hypot(nvx, nvy);
      if (newSpd > maxSpd) {
        const s = maxSpd / newSpd;
        nvx *= s;
        nvy *= s;
      }

      vx[i] = nvx;
      vy[i] = nvy;

      // Transfer bubble buoyancy/wake momentum back into the liquid
      fluid.addForce(xi, yi, (nvx - fu) * 2.2 - gx * 0.07, (nvy - fv) * 2.2 - gy * 0.07);
    }

    // 2. Short-range pairwise cohesive pull (keeps tiny 2-6 parcel bubbles tightly spherical)
    this.buildSpatialHash();
    const gw = this.gridW;
    const gh = this.gridH;
    const invCs = 1 / this.cellSize;
    const head = this.cellHead;
    const next = this.next;
    const hC = this.cohesionRadius;
    const hC2 = hC * hC;
    const cohStrength = 62;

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
              if (r2 > 1e-6 && r2 < hC2) {
                const r = Math.sqrt(r2);
                const w = 1 - r / hC;
                neighbors[i] += w;
                neighbors[j] += w;

                // Gentle attraction in mid-range (r > 2.9) pulls stray parcels cleanly into round bubbles
                if (r > 2.9) {
                  const t = (r - 2.9) / (hC - 2.9);
                  const fMag = cohStrength * t * (1 - t) * (1 - t) * dt;
                  const invR = 1 / r;
                  const fx = dx * invR * fMag;
                  const fy = dy * invR * fMag;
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

    // Predict positions
    for (let i = 0; i < n; i++) {
      x[i] += vx[i] * dt;
      y[i] += vy[i] * dt;
    }

    // 3. Zero-Shear Position-Based Fluid (PBF) Gas Incompressibility Solver (4 iterations)
    // Unlike hard-disk repulsion, PBF density pressure has zero shear stiffness so gas
    // redistributes effortlessly inside the bubble as surface tension rounds the boundary!
    const hG = this.hGas;
    const hG2 = hG * hG;
    const invHg = 1 / hG;
    // Normalized 2D Poly6 / Spiky kernel scale factors
    const poly6K = 4 / (Math.PI * hG2);
    const spikyGradK = -12 / (Math.PI * hG2 * hG); // Exact d/dr of poly6K * (1 - r/h)^3
    const invRho0 = 1 / this.restDensity;
    const lambda = this.lambda;
    const corrX = this.corrX;
    const corrY = this.corrY;

    const pad = this.wallPad;
    const maxX = this.width - pad;
    const maxY = this.height - pad;
    const minSep = 2.15; // soft anti-overlap floor so parcels never collapse onto identical points
    const minSep2 = minSep * minSep;

    for (let iter = 0; iter < 4; iter++) {
      this.buildSpatialHash();

      // 3a. Compute gas density constraint C_i = max(0, rho_i / rho_0 - 1) and lambda_i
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

        let rho = poly6K; // self contribution
        let gradIx = 0;
        let gradIy = 0;
        let sumGradSq = 0;

        for (let nyC = y0; nyC <= y1; nyC++) {
          const row = nyC * gw;
          for (let nxC = x0; nxC <= x1; nxC++) {
            let j = head[row + nxC];
            while (j !== -1) {
              if (j !== i) {
                const dx = xi - x[j];
                const dy = yi - y[j];
                const r2 = dx * dx + dy * dy;
                if (r2 < hG2 && r2 > 1e-8) {
                  const r = Math.sqrt(r2);
                  const q = 1 - r * invHg;
                  rho += poly6K * q * q * q;

                  const gScale = (spikyGradK * q * q * invRho0) / r;
                  const gxJ = dx * gScale;
                  const gyJ = dy * gScale;
                  gradIx += gxJ;
                  gradIy += gyJ;
                  sumGradSq += gxJ * gxJ + gyJ * gyJ;
                }
              }
              j = next[j];
            }
          }
        }

        const C = rho * invRho0 - 1.0;
        if (C > 0) {
          sumGradSq += gradIx * gradIx + gradIy * gradIy;
          lambda[i] = -C / (sumGradSq + 0.08);
        } else {
          lambda[i] = 0;
        }
      }

      // 3b. Apply smooth PBF pressure displacements + gentle minimum spacing
      corrX.fill(0);
      corrY.fill(0);

      for (let i = 0; i < n; i++) {
        const xi = x[i];
        const yi = y[i];
        const lamI = lambda[i];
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
                const dx = xi - x[j];
                const dy = yi - y[j];
                const r2 = dx * dx + dy * dy;
                if (r2 < hG2 && r2 > 1e-8) {
                  const r = Math.sqrt(r2);
                  const invR = 1 / r;
                  const lamSum = lamI + lambda[j];
                  if (lamSum !== 0) {
                    const q = 1 - r * invHg;
                    const pMag = lamSum * spikyGradK * q * q * invRho0 * 0.45;
                    const pxC = dx * invR * pMag;
                    const pyC = dy * invR * pMag;
                    corrX[i] += pxC;
                    corrY[i] += pyC;
                    corrX[j] -= pxC;
                    corrY[j] -= pyC;
                  }
                  if (r2 < minSep2) {
                    const push = (minSep - r) * 0.25;
                    corrX[i] += dx * invR * push;
                    corrY[i] += dy * invR * push;
                    corrX[j] -= dx * invR * push;
                    corrY[j] -= dy * invR * push;
                  }
                }
              }
              j = next[j];
            }
          }
        }
      }

      // Apply corrections & clamp to glass walls
      for (let i = 0; i < n; i++) {
        let nxP = x[i] + Math.max(-1.6, Math.min(1.6, corrX[i]));
        let nyP = y[i] + Math.max(-1.6, Math.min(1.6, corrY[i]));
        if (nxP < pad) nxP = pad; else if (nxP > maxX) nxP = maxX;
        if (nyP < pad) nyP = pad; else if (nyP > maxY) nyP = maxY;
        x[i] = nxP;
        y[i] = nyP;
      }
    }

    // 4. Derive velocities + very light XSPH coherence (silky gas without sluggishness)
    for (let i = 0; i < n; i++) {
      vx[i] = (x[i] - px[i]) * invDt;
      vy[i] = (y[i] - py[i]) * invDt;
    }

    const dvx = this.dvx;
    const dvy = this.dvy;
    dvx.fill(0);
    dvy.fill(0);
    const xsphK = 0.04;
    const smoothR2 = 5.2 * 5.2;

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

    // 5. Rebuild C2-smoothed metaball field, optical gradients, and curvature surface-tension gradients
    this.buildField();
  }

  // Fast separable 1D [1, 2, 1]/4 binomial blur (src -> dst via tmp)
  _blurPass(src, tmp, dst, fw, fh) {
    // Horizontal pass
    for (let j = 0; j < fh; j++) {
      const row = j * fw;
      tmp[row] = (src[row] * 3 + src[row + 1]) * 0.25;
      for (let i = 1; i < fw - 1; i++) {
        tmp[row + i] = (src[row + i - 1] + src[row + i] * 2 + src[row + i + 1]) * 0.25;
      }
      tmp[row + fw - 1] = (src[row + fw - 2] + src[row + fw - 1] * 3) * 0.25;
    }
    // Vertical pass
    for (let i = 0; i < fw; i++) {
      dst[i] = (tmp[i] * 3 + tmp[fw + i]) * 0.25;
    }
    for (let j = 1; j < fh - 1; j++) {
      const row = j * fw;
      const rD = row - fw;
      const rU = row + fw;
      for (let i = 0; i < fw; i++) {
        dst[row + i] = (tmp[rD + i] + tmp[row + i] * 2 + tmp[rU + i]) * 0.25;
      }
    }
    const lastRow = (fh - 1) * fw;
    for (let i = 0; i < fw; i++) {
      dst[lastRow + i] = (tmp[lastRow - fw + i] + tmp[lastRow + i] * 3) * 0.25;
    }
  }

  buildField() {
    const fw = this.fieldW;
    const fh = this.fieldH;
    const dx = this.fieldDx;
    const dy = this.fieldDy;
    const invDx = 1 / dx;
    const invDy = 1 / dy;
    const field = this.field;
    const tmp = this.fieldTmp;
    const smooth = this.fieldSmooth;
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

    // 1. Apply 2 fast binomial smoothing passes to `field` itself so the visible meniscus
    //    and sand-collision boundary are completely C2-smooth with ZERO parcel scalloping!
    this._blurPass(field, tmp, field, fw, fh);
    this._blurPass(field, tmp, field, fw, fh);

    // 2. Compute optical & sand-collision inward gradients of the C2-smoothed field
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

    // 3. Build wider Gaussian-smoothed field (clamped plateau inside bubbles!) for Young-Laplace curvature force:
    //    Clamping interior density at 1.45 ensures interior gradients vanish while boundary curvature
    //    produces a crisp inward pull on every uneven bump and outward fill on concave dents!
    const fLen = fw * fh;
    for (let k = 0; k < fLen; k++) {
      const v = field[k];
      smooth[k] = v > 1.45 ? 1.45 : v;
    }
    this._blurPass(smooth, tmp, smooth, fw, fh);
    this._blurPass(smooth, tmp, smooth, fw, fh);
    this._blurPass(smooth, tmp, smooth, fw, fh);
    this._blurPass(smooth, tmp, smooth, fw, fh);

    const sgx = this.surfGradX;
    const sgy = this.surfGradY;
    for (let j = 0; j < fh; j++) {
      const row = j * fw;
      const rowD = (j > 0 ? j - 1 : 0) * fw;
      const rowU = (j < fh - 1 ? j + 1 : fh - 1) * fw;
      for (let i = 0; i < fw; i++) {
        const iL = i > 0 ? i - 1 : 0;
        const iR = i < fw - 1 ? i + 1 : fw - 1;
        sgx[row + i] = (smooth[row + iR] - smooth[row + iL]) * inv2Dx;
        sgy[row + i] = (smooth[rowU + i] - smooth[rowD + i]) * inv2Dy;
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
