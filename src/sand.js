// Swept Position-Based Dynamics (PBD) Multi-Species Granular Sand Solver
// Optimized flat-array implementation for 60 FPS in-browser simulation (~11,500 mineral grains):
// - Distinct species densities, grain radii, and fluid drag (natural sedimentary stratification)
// - Gravity-aligned swept Gauss-Seidel PBD contact resolution (rock-solid deep sand beds)
// - Mohr-Coulomb static & dynamic friction (realistic ~33 deg angle of repose & zero settled jitter)
// - Fast coarse-gated sub-pixel two-way contact coupling with smooth air bubble boundaries
// - Two-way hydrodynamic coupling with the 2D incompressible liquid

export class SandSolver {
  constructor(width, height, palette, targetCount = 12000) {
    this.width = width;
    this.height = height;
    this.palette = palette;
    this.targetCount = targetCount;
    this.count = 0;

    const cap = targetCount + 2500;
    this.x = new Float32Array(cap);
    this.y = new Float32Array(cap);
    this.px = new Float32Array(cap);
    this.py = new Float32Array(cap);
    this.vx = new Float32Array(cap);
    this.vy = new Float32Array(cap);
    this.radius = new Float32Array(cap);
    this.invMass = new Float32Array(cap);
    this.density = new Float32Array(cap);
    this.drag = new Float32Array(cap);
    this.species = new Uint8Array(cap);

    // Per-grain packed ABGR + RGB channel mineral color + natural shade/sparkle metadata
    this.colorU32 = new Uint32Array(cap);
    this.colR = new Uint8Array(cap);
    this.colG = new Uint8Array(cap);
    this.colB = new Uint8Array(cap);
    this.shadeJitter = new Float32Array(cap);
    this.sparkle = new Uint8Array(cap);

    // Spatial hash grid (cellSize = 1.25 >= max grain diameter ~1.25)
    this.cellSize = 1.25;
    this.invCellSize = 1 / this.cellSize;
    this.gridW = Math.ceil(width / this.cellSize);
    this.gridH = Math.ceil(height / this.cellSize);
    this.cellHead = new Int32Array(this.gridW * this.gridH);
    this.next = new Int32Array(cap);

    // Granular static sleep state (anchor-drift hysteresis kills bottom-bed jitter with zero drag on flow)
    this.stillFrames = new Uint8Array(cap);
    this.contacts = new Uint8Array(cap);
    this.anchorX = new Float32Array(cap);
    this.anchorY = new Float32Array(cap);
    this._refGx = 0;
    this._refGy = 76;
    this._hasRefG = false;

    // Physical parameters
    this.muStatic = 0.78;      // Static friction -> ~34-36 deg natural angle of repose
    this.muDynamic = 0.50;     // Dynamic avalanche friction
    this.wallMuStatic = 0.62;
    this.wallMuDynamic = 0.30;
    this.pbdIters = 2;
    this.stepParity = 0;

    this.initCalmLayers(palette);
  }

  _createRng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  _setGrainColor(idx, rgb, jitter, isSparkle) {
    const delta = Math.round(jitter * 11) + (isSparkle ? 16 : 0);
    const r = Math.max(0, Math.min(255, rgb[0] + delta));
    const g = Math.max(0, Math.min(255, rgb[1] + delta));
    const b = Math.max(0, Math.min(255, rgb[2] + delta));
    this.colR[idx] = r;
    this.colG[idx] = g;
    this.colB[idx] = b;
    this.colorU32[idx] = (255 << 24) | (b << 16) | (g << 8) | r;
  }

  setPalette(palette) {
    this.palette = palette;
    const spList = palette.species;
    for (let i = 0; i < this.count; i++) {
      const sp = spList[this.species[i]];
      this.density[i] = sp.density;
      this.drag[i] = sp.drag;
      const r = this.radius[i];
      this.invMass[i] = 1 / (sp.density * Math.PI * r * r);
      this._setGrainColor(i, sp.rgb, this.shadeJitter[i], this.sparkle[i]);
    }
  }

  initCalmLayers(palette = this.palette, seed = 4219) {
    this.palette = palette;
    const rand = this._createRng(seed);
    const spList = palette.species;
    const numSp = spList.length;

    const W = this.width;
    const H = this.height;
    const baseHeight = H * 0.315;
    const phase1 = rand() * Math.PI * 2;
    const phase2 = rand() * Math.PI * 2;
    const phase3 = rand() * Math.PI * 2;

    const surfaceY = (x) => {
      const u = x / W;
      const wave =
        Math.sin(u * Math.PI * 2.1 + phase1) * 7.8 +
        Math.sin(u * Math.PI * 4.3 + phase2) * 3.4 +
        Math.cos(u * Math.PI * 1.15 + phase3) * 5.0;
      return H - (baseHeight + wave);
    };

    const layerDepthAt = (x, y) => {
      const sy = surfaceY(x);
      const totalThick = Math.max(8, H - sy);
      const u = x / W;
      let d = (y - sy) / totalThick;
      d += 0.055 * Math.sin(u * Math.PI * 3.4 + 0.9) * Math.sin(d * Math.PI);
      d += 0.025 * Math.cos(u * Math.PI * 6.2 + 2.1) * Math.sin(d * Math.PI);
      return Math.max(0, Math.min(0.999, d));
    };

    const pickSpecies = (d, rVal) => {
      const df = Math.max(0, Math.min(0.999, d + (rVal - 0.5) * 0.045));
      if (df < 0.14) return 4; // Ivory Mist ridge
      if (df < 0.31) return 3; // Sandstone
      if (df < 0.45) return 2; // Ochre Clay
      if (df < 0.51) return 0; // Delicate dark Basalt contour vein
      if (df < 0.69) return 1; // Sea Sage
      if (df < 0.84) return 2; // Warm Ochre band
      return 0;                // Deep Basalt base
    };

    // Pack grains on an amorphous jittered lattice with natural polydispersity (~30% size spread)
    // Polydispersity prevents 2D hexagonal Bragg crystallization and eliminates lattice moire!
    const stepX = 1.09;
    const stepY = 0.96;
    let count = 0;
    const maxCap = this.x.length;

    let rowIdx = 0;
    for (let y = H - 0.62; y >= H * 0.46 && count < maxCap; y -= stepY) {
      const xOffset = (rowIdx & 1) ? stepX * 0.5 : 0;
      rowIdx++;
      for (let x = 0.65 + xOffset; x < W - 0.65 && count < maxCap; x += stepX) {
        const sy = surfaceY(x);
        if (y < sy) continue;

        const jx = (rand() - 0.5) * 0.34;
        const jy = (rand() - 0.5) * 0.30;
        const gx = Math.max(0.62, Math.min(W - 0.62, x + jx));
        const gy = Math.max(0.62, Math.min(H - 0.62, y + jy));

        const depth = layerDepthAt(gx, gy);
        const spIdx = Math.min(numSp - 1, pickSpecies(depth, rand()));
        const sp = spList[spIdx];

        // Natural mineral grain-size polydispersity (0.85x..1.14x, strictly <= 0.62 so diameter <= cellSize 1.25)
        const rad = Math.min(0.62, sp.radius * (0.85 + rand() * 0.29));
        const area = Math.PI * rad * rad;
        const shade = (rand() - 0.5) * 2;
        const spk = rand() < 0.03 ? 1 : 0;

        this.x[count] = gx;
        this.y[count] = gy;
        this.px[count] = gx;
        this.py[count] = gy;
        this.vx[count] = 0;
        this.vy[count] = 0;
        this.radius[count] = rad;
        this.density[count] = sp.density;
        this.drag[count] = sp.drag;
        this.invMass[count] = 1 / (sp.density * area);
        this.species[count] = spIdx;
        this.shadeJitter[count] = shade;
        this.sparkle[count] = spk;
        this._setGrainColor(count, sp.rgb, shade, spk);
        count++;
      }
    }

    this.count = count;
    this.stillFrames.fill(0, 0, count);
    this.contacts.fill(0, 0, count);
    for (let i = 0; i < count; i++) {
      this.anchorX[i] = this.x[i];
      this.anchorY[i] = this.y[i];
    }
    this._hasRefG = false;

    // Fisher-Yates shuffle to eliminate any spatial row-order correlation
    for (let i = count - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      if (i === j) continue;
      let t;
      t = this.x[i]; this.x[i] = this.x[j]; this.x[j] = t;
      t = this.y[i]; this.y[i] = this.y[j]; this.y[j] = t;
      t = this.px[i]; this.px[i] = this.px[j]; this.px[j] = t;
      t = this.py[i]; this.py[i] = this.py[j]; this.py[j] = t;
      t = this.radius[i]; this.radius[i] = this.radius[j]; this.radius[j] = t;
      t = this.density[i]; this.density[i] = this.density[j]; this.density[j] = t;
      t = this.drag[i]; this.drag[i] = this.drag[j]; this.drag[j] = t;
      t = this.invMass[i]; this.invMass[i] = this.invMass[j]; this.invMass[j] = t;
      t = this.species[i]; this.species[i] = this.species[j]; this.species[j] = t;
      t = this.shadeJitter[i]; this.shadeJitter[i] = this.shadeJitter[j]; this.shadeJitter[j] = t;
      t = this.sparkle[i]; this.sparkle[i] = this.sparkle[j]; this.sparkle[j] = t;
      t = this.colorU32[i]; this.colorU32[i] = this.colorU32[j]; this.colorU32[j] = t;
      t = this.colR[i]; this.colR[i] = this.colR[j]; this.colR[j] = t;
      t = this.colG[i]; this.colG[i] = this.colG[j]; this.colG[j] = t;
      t = this.colB[i]; this.colB[i] = this.colB[j]; this.colB[j] = t;
    }
  }

  buildSpatialHash() {
    this.cellHead.fill(-1);
    const gw = this.gridW;
    const gh = this.gridH;
    const invCs = this.invCellSize;
    const x = this.x;
    const y = this.y;
    const head = this.cellHead;
    const next = this.next;
    const n = this.count;

    for (let i = 0; i < n; i++) {
      let cx = (x[i] * invCs) | 0;
      let cy = (y[i] * invCs) | 0;
      if (cx < 0) cx = 0; else if (cx >= gw) cx = gw - 1;
      if (cy < 0) cy = 0; else if (cy >= gh) cy = gh - 1;
      const c = cy * gw + cx;
      next[i] = head[c];
      head[c] = i;
    }
  }

  wakeAll() {
    this.stillFrames.fill(0, 0, this.count);
  }

  step(dt, gx, gy, alpha, fluid, bubbles, tapAx = 0, tapAy = 0) {
    const n = this.count;
    const x = this.x;
    const y = this.y;
    const px = this.px;
    const py = this.py;
    const vx = this.vx;
    const vy = this.vy;
    const rad = this.radius;
    const invMass = this.invMass;
    const density = this.density;
    const drag = this.drag;
    const stillFrames = this.stillFrames;
    const contacts = this.contacts;

    const W = this.width;
    const H = this.height;
    const cxFrame = W * 0.5;
    const cyFrame = H * 0.5;
    const invDt = 1 / dt;

    const airField = bubbles.field;
    const airGradX = bubbles.gradX;
    const airGradY = bubbles.gradY;
    const airLoadX = bubbles.sandLoadX;
    const airLoadY = bubbles.sandLoadY;
    const fw = bubbles.fieldW;
    const fh = bubbles.fieldH;
    const invFdx = 1 / bubbles.fieldDx;
    const invFdy = 1 / bubbles.fieldDy;
    const airThresh = bubbles.threshold - 0.03;

    // Wake all sleeping grains immediately on noticeable tilt, shake, spin, or tap
    // (small hysteresis ~2.8 deg absorbs handheld MEMS tremor so settled sand stays serene)
    const gMag = Math.hypot(gx, gy);
    if (!this._hasRefG) {
      this._refGx = gx;
      this._refGy = gy;
      this._hasRefG = true;
    } else {
      const dg = Math.hypot(gx - this._refGx, gy - this._refGy);
      const wakeThresh = Math.max(3.2, gMag * 0.048);
      if (dg > wakeThresh || Math.hypot(tapAx, tapAy) > 14 || Math.abs(alpha) > 0.65) {
        stillFrames.fill(0, 0, n);
        this._refGx = gx;
        this._refGy = gy;
      }
    }

    const SLEEP_FRAMES = 18;
    const anchorX = this.anchorX;
    const anchorY = this.anchorY;
    contacts.fill(0, 0, n);

    // 1. Apply buoyancy-reduced gravity, rotational Euler force, tap, and fluid drag to active grains
    for (let i = 0; i < n; i++) {
      const xi = x[i];
      const yi = y[i];
      px[i] = xi;
      py[i] = yi;

      // Sleeping grain: check local bubble/fluid wake triggers; if calm, stay dead-still!
      if (stillFrames[i] >= SLEEP_FRAMES) {
        const fi0 = (xi * invFdx) | 0;
        const fj0 = (yi * invFdy) | 0;
        const fIdx = (fj0 < 0 ? 0 : (fj0 >= fh ? fh - 1 : fj0)) * fw
                   + (fi0 < 0 ? 0 : (fi0 >= fw ? fw - 1 : fi0));
        if (airField[fIdx] > airThresh - 0.18) {
          stillFrames[i] = 0;
        } else {
          const fu = fluid.sampleU(xi, yi);
          const fv = fluid.sampleV(xi, yi);
          if (fu * fu + fv * fv > 22) {
            stillFrames[i] = 0;
          } else {
            vx[i] = 0;
            vy[i] = 0;
            continue;
          }
        }
      }

      const buoyFactor = 1 - 1 / density[i];
      let ax = gx * buoyFactor;
      let ay = gy * buoyFactor;

      const rx = xi - cxFrame;
      const ry = yi - cyFrame;
      ax += alpha * ry * 0.30 + tapAx;
      ay += -alpha * rx * 0.30 + tapAy;

      const fu = fluid.sampleU(xi, yi);
      const fv = fluid.sampleV(xi, yi);

      const relVx = vx[i] - fu;
      const relVy = vy[i] - fv;
      const kDrag = 3.1 * drag[i];
      let nvx = vx[i] + (ax - relVx * kDrag) * dt;
      let nvy = vy[i] + (ay - relVy * kDrag) * dt;

      const spd2 = nvx * nvx + nvy * nvy;
      if (spd2 > 2800) {
        const s = 52.9 / Math.sqrt(spd2);
        nvx *= s;
        nvy *= s;
      }

      vx[i] = nvx;
      vy[i] = nvy;

      let nxPos = xi + nvx * dt;
      let nyPos = yi + nvy * dt;
      const r = rad[i];
      if (nxPos < r) nxPos = r; else if (nxPos > W - r) nxPos = W - r;
      if (nyPos < r) nyPos = r; else if (nyPos > H - r) nyPos = H - r;
      x[i] = nxPos;
      y[i] = nyPos;

      // Two-way momentum transfer back into liquid (only when moving briskly, avoiding micro-eddy feedback!)
      if (relVx * relVx + relVy * relVy > 4.5) {
        const fScale = 0.022 * density[i];
        fluid.addForce(xi, yi, relVx * kDrag * fScale, relVy * kDrag * fScale);
      }
    }

    // 2. Gravity-aligned Swept Gauss-Seidel PBD Contact + Mohr-Coulomb Friction + Air Meniscus
    const gw = this.gridW;
    const gh = this.gridH;
    const head = this.cellHead;
    const next = this.next;
    const muS = this.muStatic;
    const muD = this.muDynamic;
    const wallMuS = this.wallMuStatic;
    const wallMuD = this.wallMuDynamic;

    const verticalMajor = Math.abs(gy) >= Math.abs(gx);
    const yStart = gy >= 0 ? gh - 1 : 0;
    const yEnd   = gy >= 0 ? -1 : gh;
    const yStep  = gy >= 0 ? -1 : 1;
    const xDownStart = gx >= 0 ? gw - 1 : 0;
    const xDownEnd   = gx >= 0 ? -1 : gw;
    const xDownStep  = gx >= 0 ? -1 : 1;

    this.stepParity ^= 1;
    const lastIter = this.pbdIters - 1;
    this.buildSpatialHash();

    for (let iter = 0; iter < this.pbdIters; iter++) {
      const flipCross = ((iter + this.stepParity) & 1) === 1;
      const recordAir = (iter === lastIter);

      const outerStart = verticalMajor ? yStart : xDownStart;
      const outerEnd   = verticalMajor ? yEnd   : xDownEnd;
      const outerStep  = verticalMajor ? yStep  : xDownStep;
      const innerStart = verticalMajor ? (flipCross ? gw - 1 : 0) : (flipCross ? gh - 1 : 0);
      const innerEnd   = verticalMajor ? (flipCross ? -1 : gw)    : (flipCross ? -1 : gh);
      const innerStep  = flipCross ? -1 : 1;

      for (let outer = outerStart; outer !== outerEnd; outer += outerStep) {
        for (let inner = innerStart; inner !== innerEnd; inner += innerStep) {
          const cx = verticalMajor ? inner : outer;
          const cy = verticalMajor ? outer : inner;
          let i = head[cy * gw + cx];
          if (i === -1) continue;

          const y0 = cy > 0 ? cy - 1 : 0;
          const y1 = cy < gh - 1 ? cy + 1 : gh - 1;
          const x0 = cx > 0 ? cx - 1 : 0;
          const x1 = cx < gw - 1 ? cx + 1 : gw - 1;

          while (i !== -1) {
            // Skip sleeping grains as outer iterator (they still act as solid supports when hit by active grains!)
            if (stillFrames[i] >= SLEEP_FRAMES) {
              i = next[i];
              continue;
            }

            let xi = x[i];
            let yi = y[i];
            const pxi = px[i];
            const pyi = py[i];
            const ri = rad[i];
            const wi = invMass[i];

            // Grain-grain contacts in 3x3 neighborhood
            for (let nyC = y0; nyC <= y1; nyC++) {
              const nRow = nyC * gw;
              for (let nxC = x0; nxC <= x1; nxC++) {
                let j = head[nRow + nxC];
                while (j !== -1) {
                  if (j !== i) {
                    const dx = xi - x[j];
                    const dy = yi - y[j];
                    const minD = ri + rad[j];
                    const d2 = dx * dx + dy * dy;
                    if (d2 < minD * minD) {
                      let dist = Math.sqrt(d2);
                      let nxV, nyV;
                      if (dist < 1e-5) {
                        const ang = ((i * 2654435761) & 1023) * (6.283185307 / 1024);
                        nxV = Math.cos(ang);
                        nyV = Math.sin(ang);
                        dist = 0;
                      } else {
                        const invD = 1 / dist;
                        nxV = dx * invD;
                        nyV = dy * invD;
                      }

                      const pen = minD - dist;
                      const jAsleep = stillFrames[j] >= SLEEP_FRAMES;
                      const wj = jAsleep ? 0 : invMass[j];
                      const invWSum = 1 / (wi + wj);
                      const ci = wi * invWSum;
                      const cj = wj * invWSum;

                      const corrN = jAsleep ? pen * 0.55 : pen * 0.90;
                      xi += nxV * corrN * ci;
                      yi += nyV * corrN * ci;
                      if (!jAsleep) {
                        const rj = rad[j];
                        let xj = x[j] - nxV * corrN * cj;
                        let yj = y[j] - nyV * corrN * cj;
                        if (xj < rj) xj = rj; else if (xj > W - rj) xj = W - rj;
                        if (yj < rj) yj = rj; else if (yj > H - rj) yj = H - rj;
                        x[j] = xj;
                        y[j] = yj;
                      }

                      if (contacts[i] < 255) contacts[i]++;
                      if (contacts[j] < 255) contacts[j]++;

                      // Mohr-Coulomb static & dynamic friction
                      const tx = -nyV;
                      const ty = nxV;
                      const dTan = ((xi - pxi) - (x[j] - px[j])) * tx + ((yi - pyi) - (y[j] - py[j])) * ty;
                      const absTan = dTan < 0 ? -dTan : dTan;
                      if (absTan > 1e-6) {
                        let fCorr;
                        if (absTan <= muS * pen) {
                          fCorr = dTan * 0.85;
                        } else {
                          const maxD = muD * pen;
                          const clamped = absTan < maxD ? absTan : maxD;
                          fCorr = dTan > 0 ? clamped : -clamped;
                        }
                        xi -= tx * fCorr * ci;
                        yi -= ty * fCorr * ci;
                        if (!jAsleep) {
                          const rj = rad[j];
                          let xj = x[j] + tx * fCorr * cj;
                          let yj = y[j] + ty * fCorr * cj;
                          if (xj < rj) xj = rj; else if (xj > W - rj) xj = W - rj;
                          if (yj < rj) yj = rj; else if (yj > H - rj) yj = H - rj;
                          x[j] = xj;
                          y[j] = yj;
                        }
                      }
                    }
                  }
                  j = next[j];
                }
              }
            }

            // Fast coarse early-out before sub-pixel air bubble meniscus collision
            const fi0 = (xi * invFdx) | 0;
            const fj0 = (yi * invFdy) | 0;
            const fIdx = (fj0 < 0 ? 0 : (fj0 >= fh ? fh - 1 : fj0)) * fw
                       + (fi0 < 0 ? 0 : (fi0 >= fw ? fw - 1 : fi0));
            if (airField[fIdx] > 0.14) {
              // Bilinear sample of smooth air field + gradient
              let agx = xi * invFdx - 0.5;
              let agy = yi * invFdy - 0.5;
              if (agx < 0) agx = 0; else if (agx > fw - 1.001) agx = fw - 1.001;
              if (agy < 0) agy = 0; else if (agy > fh - 1.001) agy = fh - 1.001;
              const bi = agx | 0;
              const bj = agy | 0;
              const btx = agx - bi;
              const bty = agy - bj;
              const w00 = (1 - btx) * (1 - bty);
              const w10 = btx * (1 - bty);
              const w01 = (1 - btx) * bty;
              const w11 = btx * bty;
              const r0 = bj * fw + bi;
              const r1 = r0 + fw;
              const val = airField[r0] * w00 + airField[r0 + 1] * w10 + airField[r1] * w01 + airField[r1 + 1] * w11;

              if (val > airThresh) {
                stillFrames[i] = 0; // Never sleep while resting on an active air bubble!
                const gxv = airGradX[r0] * w00 + airGradX[r0 + 1] * w10 + airGradX[r1] * w01 + airGradX[r1 + 1] * w11;
                const gyv = airGradY[r0] * w00 + airGradY[r0 + 1] * w10 + airGradY[r1] * w01 + airGradY[r1 + 1] * w11;
                const gMagAir = Math.hypot(gxv, gyv);
                if (gMagAir > 1e-4) {
                  const onx = -gxv / gMagAir;
                  const ony = -gyv / gMagAir;
                  let push = (val - airThresh) / (gMagAir > 0.12 ? gMagAir : 0.12) + 0.08;
                  if (push > 2.4) push = 2.4;
                  xi += onx * push;
                  yi += ony * push;

                  // If grain is pinned against a wall/corner by a rising bubble, slide it
                  // cleanly OUT of the corner toward open water (center of chamber)
                  const nearWall = (xi < 4.5 || xi > W - 4.5 || yi < 4.5 || yi > H - 4.5);
                  if (nearWall) {
                    const mtx = -ony;
                    const mty = onx;
                    const toCenterDot = (cxFrame - xi) * mtx + (cyFrame - yi) * mty;
                    const side = (toCenterDot >= 0 ? 0.45 : -0.45) * push;
                    xi += mtx * side;
                    yi += mty * side;
                  } else {
                    const mtx = -ony;
                    const mty = onx;
                    const mdTan = (xi - pxi) * mtx + (yi - pyi) * mty;
                    xi -= mtx * mdTan * 0.12;
                    yi -= mty * mdTan * 0.12;
                  }

                  if (recordAir) {
                    const massW = density[i] - 1.0;
                    const gDotIn = -(gx * onx + gy * ony);
                    const gBoost = gDotIn > 0 ? 1 + gDotIn * 0.028 : 1;
                    const pScale = push * 2.4 < 1.5 ? push * 2.4 : 1.5;
                    const imp = 0.42 * massW * gBoost * pScale;
                    airLoadX[fIdx] -= onx * imp;
                    airLoadY[fIdx] -= ony * imp;
                  }
                }
              }
            }

            // Glass chamber inner walls with wall friction (counts as solid support contact)
            if (xi < ri) {
              const pen = ri - xi;
              xi = ri;
              contacts[i] += 2;
              const dyW = yi - pyi;
              const absDy = dyW < 0 ? -dyW : dyW;
              if (absDy <= wallMuS * pen) yi -= dyW * 0.9;
              else {
                const c = absDy < wallMuD * pen ? absDy : wallMuD * pen;
                yi -= dyW > 0 ? c : -c;
              }
            } else if (xi > W - ri) {
              const pen = xi - (W - ri);
              xi = W - ri;
              contacts[i] += 2;
              const dyW = yi - pyi;
              const absDy = dyW < 0 ? -dyW : dyW;
              if (absDy <= wallMuS * pen) yi -= dyW * 0.9;
              else {
                const c = absDy < wallMuD * pen ? absDy : wallMuD * pen;
                yi -= dyW > 0 ? c : -c;
              }
            }

            if (yi < ri) {
              const pen = ri - yi;
              yi = ri;
              contacts[i] += 2;
              const dxW = xi - pxi;
              const absDx = dxW < 0 ? -dxW : dxW;
              if (absDx <= wallMuS * pen) xi -= dxW * 0.9;
              else {
                const c = absDx < wallMuD * pen ? absDx : wallMuD * pen;
                xi -= dxW > 0 ? c : -c;
              }
            } else if (yi > H - ri) {
              const pen = yi - (H - ri);
              yi = H - ri;
              contacts[i] += 2;
              const dxW = xi - pxi;
              const absDx = dxW < 0 ? -dxW : dxW;
              if (absDx <= wallMuS * pen) xi -= dxW * 0.9;
              else {
                const c = absDx < wallMuD * pen ? absDx : wallMuD * pen;
                xi -= dxW > 0 ? c : -c;
              }
            }

            x[i] = xi;
            y[i] = yi;
            i = next[i];
          }
        }
      }
    }

    // 3. Derive velocities & anchor-drift granular sleep lock
    //    - Moving/falling/avalanching grains drift > 0.24 units from their anchor -> zero brake!
    //    - Settled bottom-bed grains oscillating within < 0.24 units of their anchor -> damp & lock dead-still!
    for (let i = 0; i < n; i++) {
      if (stillFrames[i] >= SLEEP_FRAMES) {
        vx[i] = 0;
        vy[i] = 0;
        continue;
      }

      const xi = x[i];
      const yi = y[i];
      let nvx = (xi - px[i]) * invDt;
      let nvy = (yi - py[i]) * invDt;

      if (contacts[i] >= 1) {
        const adx = xi - anchorX[i];
        const ady = yi - anchorY[i];
        if (adx * adx + ady * ady < 0.12) { // within ~0.35 sim units (< 1 px) of anchor
          const sf = stillFrames[i] + 1;
          stillFrames[i] = sf > 255 ? 255 : sf;
          if (sf >= 4) {
            // Confirmed non-flowing in-place micro-jitter -> kill residual bounce cleanly
            nvx *= 0.18;
            nvy *= 0.18;
          }
          if (sf >= SLEEP_FRAMES) {
            nvx = 0;
            nvy = 0;
          }
        } else {
          // Real directional flow / avalanche -> reset anchor with zero artificial drag
          anchorX[i] = xi;
          anchorY[i] = yi;
          stillFrames[i] = 0;
        }
      } else {
        anchorX[i] = xi;
        anchorY[i] = yi;
        stillFrames[i] = 0;
      }

      const finalSpd2 = nvx * nvx + nvy * nvy;
      if (finalSpd2 > 2800) {
        const s = 52.9 / Math.sqrt(finalSpd2);
        nvx *= s;
        nvy *= s;
      }

      vx[i] = nvx;
      vy[i] = nvy;
    }
  }
}
