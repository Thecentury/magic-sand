// Edge-to-Edge Full-Screen Mobile Renderer
// Fills 100% of the phone viewport with a sleek mitered walnut frame bezel,
// dark silicone seal gasket, high-resolution sand/water/bubble buffer, and
// tilt-responsive glass specular reflections.

const WALNUT = {
  base: [96, 67, 48],
  grain: [64, 42, 29],
  highlight: [134, 98, 72],
  bevelDark: [44, 28, 18],
  bevelLight: [152, 114, 86],
};

export class MobileSandRenderer {
  constructor(canvas, sim) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.sim = sim;

    // Chamber offscreen pixel buffer (2.5x simulation resolution -> crisp C1 sub-pixel splatting)
    this.scale = 2.5;
    this.bufW = Math.round(sim.width * this.scale);
    this.bufH = Math.round(sim.height * this.scale);
    this.scaleX = this.bufW / sim.width;
    this.scaleY = this.bufH / sim.height;

    this.chamberCanvas = document.createElement('canvas');
    this.chamberCanvas.width = this.bufW;
    this.chamberCanvas.height = this.bufH;
    this.chamberCtx = this.chamberCanvas.getContext('2d');
    this.imgData = this.chamberCtx.createImageData(this.bufW, this.bufH);
    this.pixels = new Uint32Array(this.imgData.data.buffer);
    this.bytes = this.imgData.data;

    // Sub-pixel accumulation buffers (order-independent, moire-free anti-aliased sand)
    const pixCount = this.bufW * this.bufH;
    this.accR = new Float32Array(pixCount);
    this.accG = new Float32Array(pixCount);
    this.accB = new Float32Array(pixCount);
    this.accW = new Float32Array(pixCount);

    this.waterBgU32 = new Uint32Array(pixCount);
    this.frameCanvas = document.createElement('canvas');

    this.viewW = 390;
    this.viewH = 844;
    this.dpr = 1;
    this.borderTop = 12;
    this.borderRight = 12;
    this.borderBottom = 12;
    this.borderLeft = 12;
    this.gasketPx = 3;

    this._buildWaterBackground();
    this.resize();
  }

  _readSafeInsets() {
    const probe = document.getElementById('safe-area-probe');
    if (!probe) return { top: 0, right: 0, bottom: 0, left: 0 };
    const cs = getComputedStyle(probe);
    return {
      top: parseFloat(cs.paddingTop) || 0,
      right: parseFloat(cs.paddingRight) || 0,
      bottom: parseFloat(cs.paddingBottom) || 0,
      left: parseFloat(cs.paddingLeft) || 0,
    };
  }

  _buildWaterBackground() {
    const pal = this.sim.palette;
    const wt = pal.waterTop;
    const wb = pal.waterBottom;
    const w = this.bufW;
    const h = this.bufH;
    const bg = this.waterBgU32;

    for (let y = 0; y < h; y++) {
      const ty = y / Math.max(1, h - 1);
      const dyC = y / h - 0.46;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const dxC = x / w - 0.5;
        const vig = Math.max(0, 1 - (dxC * dxC * 0.55 + dyC * dyC * 0.55));
        const lift = (vig - 0.5) * 10;
        const r = Math.max(0, Math.min(255, Math.round(wt[0] * (1 - ty) + wb[0] * ty + lift)));
        const g = Math.max(0, Math.min(255, Math.round(wt[1] * (1 - ty) + wb[1] * ty + lift)));
        const b = Math.max(0, Math.min(255, Math.round(wt[2] * (1 - ty) + wb[2] * ty + lift)));
        bg[row + x] = (255 << 24) | (b << 16) | (g << 8) | r;
      }
    }
  }

  resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    // Measure the true fixed inset:0 canvas box (avoids iOS standalone PWA 100dvh/innerHeight shortfall!)
    const rect = this.canvas.getBoundingClientRect();
    const w = rect.width > 100 ? rect.width : window.innerWidth;
    const h = rect.height > 100 ? rect.height : window.innerHeight;
    this.viewW = Math.max(240, Math.round(w));
    this.viewH = Math.max(240, Math.round(h));

    this.canvas.width = Math.round(this.viewW * this.dpr);
    this.canvas.height = Math.round(this.viewH * this.dpr);

    // Sleek full-bleed walnut edge frame hugging the phone perimeter, cleanly framing
    // iPhone Dynamic Island / notch (safe-area-inset-top) and home indicator (safe-area-inset-bottom)
    const minDim = Math.min(this.viewW, this.viewH);
    const baseBorder = Math.max(10, Math.min(16, Math.round(minDim * 0.032)));
    const safe = this._readSafeInsets();

    this.borderTop = Math.max(baseBorder, Math.ceil(safe.top));
    this.borderRight = Math.max(baseBorder, Math.ceil(safe.right));
    this.borderBottom = Math.max(baseBorder, Math.round(safe.bottom * 0.72));
    this.borderLeft = Math.max(baseBorder, Math.ceil(safe.left));
    this.gasketPx = Math.max(3, Math.round(minDim * 0.008));

    this._buildEdgeFrameSprite();
  }

  _buildEdgeFrameSprite() {
    const dpr = this.dpr;
    const ow = this.viewW;
    const oh = this.viewH;
    const bT = this.borderTop;
    const bR = this.borderRight;
    const bB = this.borderBottom;
    const bL = this.borderLeft;
    const g = this.gasketPx;

    this.frameCanvas.width = Math.round(ow * dpr);
    this.frameCanvas.height = Math.round(oh * dpr);
    const fctx = this.frameCanvas.getContext('2d');
    fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fctx.clearRect(0, 0, ow, oh);

    const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

    const drawRail = (clipPts, horizontal) => {
      fctx.save();
      fctx.beginPath();
      fctx.moveTo(clipPts[0][0], clipPts[0][1]);
      for (let k = 1; k < clipPts.length; k++) fctx.lineTo(clipPts[k][0], clipPts[k][1]);
      fctx.closePath();
      fctx.clip();

      const grad = horizontal
        ? fctx.createLinearGradient(0, 0, 0, oh)
        : fctx.createLinearGradient(0, 0, ow, 0);
      grad.addColorStop(0, rgb(WALNUT.highlight));
      grad.addColorStop(0.5, rgb(WALNUT.base));
      grad.addColorStop(1, rgb(WALNUT.grain));
      fctx.fillStyle = grad;
      fctx.fillRect(0, 0, ow, oh);

      const lines = horizontal ? Math.ceil(oh * 0.5) : Math.ceil(ow * 0.5);
      for (let i = 0; i < lines; i++) {
        const seed = Math.sin(i * 12.9898 + (horizontal ? 1.7 : 4.3)) * 43758.5453;
        const frac = seed - Math.floor(seed);
        const alpha = 0.06 + frac * 0.13;
        fctx.strokeStyle = frac > 0.5 ? rgb(WALNUT.grain, alpha) : rgb(WALNUT.highlight, alpha * 0.7);
        fctx.lineWidth = 0.9 + frac * 1.4;
        fctx.beginPath();
        if (horizontal) {
          const y0 = i * 2.1;
          fctx.moveTo(0, y0);
          fctx.lineTo(ow, y0 + Math.sin(i * 0.7) * 1.2);
        } else {
          const x0 = i * 2.1;
          fctx.moveTo(x0, 0);
          fctx.lineTo(x0 + Math.sin(i * 0.7) * 1.2, oh);
        }
        fctx.stroke();
      }
      fctx.restore();
    };

    // 4 mitered walnut edge rails around full screen
    drawRail([[0, 0], [ow, 0], [ow - bR, bT], [bL, bT]], true);
    drawRail([[bL, oh - bB], [ow - bR, oh - bB], [ow, oh], [0, oh]], true);
    drawRail([[0, 0], [bL, bT], [bL, oh - bB], [0, oh]], false);
    drawRail([[ow - bR, bT], [ow, 0], [ow, oh], [ow - bR, oh - bB]], false);

    // Subtle miter seams
    fctx.strokeStyle = rgb(WALNUT.bevelDark, 0.35);
    fctx.lineWidth = 1;
    fctx.beginPath();
    fctx.moveTo(0, 0); fctx.lineTo(bL, bT);
    fctx.moveTo(ow, 0); fctx.lineTo(ow - bR, bT);
    fctx.moveTo(0, oh); fctx.lineTo(bL, oh - bB);
    fctx.moveTo(ow, oh); fctx.lineTo(ow - bR, oh - bB);
    fctx.stroke();

    const innerW = ow - bL - bR;
    const innerH = oh - bT - bB;

    // Cut out glass opening
    fctx.save();
    fctx.globalCompositeOperation = 'destination-out';
    fctx.fillRect(bL, bT, innerW, innerH);
    fctx.restore();

    // Recessed inner lip + dark silicone seal gasket
    fctx.strokeStyle = rgb(WALNUT.bevelDark, 0.65);
    fctx.lineWidth = 2;
    fctx.strokeRect(bL - 0.5, bT - 0.5, innerW + 1, innerH + 1);

    fctx.strokeStyle = '#24272b';
    fctx.lineWidth = g;
    fctx.strokeRect(bL + g * 0.5, bT + g * 0.5, innerW - g, innerH - g);

    fctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    fctx.lineWidth = 1;
    fctx.strokeRect(bL + g + 0.5, bT + g + 0.5, innerW - g * 2 - 1, innerH - g * 2 - 1);
  }

  _renderChamberPixels(lightAngle) {
    const sim = this.sim;
    const sand = sim.sand;
    const bubbles = sim.bubbles;
    const w = this.bufW;
    const h = this.bufH;
    const pixels = this.pixels;
    const bytes = this.bytes;

    // 1. Copy translucent backlit liquid background
    pixels.set(this.waterBgU32);

    // 2. Sub-pixel C1-continuous anti-aliased mineral sand splatting (eliminates moire & pixel snapping)
    const sx = this.scaleX;
    const sy = this.scaleY;
    const xArr = sand.x;
    const yArr = sand.y;
    const rArr = sand.radius;
    const colR = sand.colR;
    const colG = sand.colG;
    const colB = sand.colB;
    const count = sand.count;

    const accR = this.accR;
    const accG = this.accG;
    const accB = this.accB;
    const accW = this.accW;
    accR.fill(0);
    accG.fill(0);
    accB.fill(0);
    accW.fill(0);

    for (let i = 0; i < count; i++) {
      const fx = xArr[i] * sx;
      const fy = yArr[i] * sy;
      const ix0 = Math.floor(fx - 1.5);
      const iy0 = Math.floor(fy - 1.5);

      let R = rArr[i] * sx * 1.46;
      if (R > 2.0) R = 2.0;
      else if (R < 1.55) R = 1.55;
      const invR2 = 1 / (R * R);

      const cr = colR[i];
      const cg = colG[i];
      const cb = colB[i];

      for (let ky = 0; ky < 4; ky++) {
        const py = iy0 + ky;
        if (py < 0 || py >= h) continue;
        const dy = (py + 0.5) - fy;
        const dy2 = dy * dy;
        if (dy2 >= R * R) continue;
        const row = py * w;

        for (let kx = 0; kx < 4; kx++) {
          const px = ix0 + kx;
          if (px < 0 || px >= w) continue;
          const dx = (px + 0.5) - fx;
          const d2 = dx * dx + dy2;
          const q = 1 - d2 * invR2;
          if (q > 0) {
            const wt = q * q;
            const idx = row + px;
            accR[idx] += cr * wt;
            accG[idx] += cg * wt;
            accB[idx] += cb * wt;
            accW[idx] += wt;
          }
        }
      }
    }

    const pixCount = w * h;
    for (let idx = 0; idx < pixCount; idx++) {
      const wt = accW[idx];
      if (wt <= 0.001) continue;
      const invW = 1 / wt;
      const sr = accR[idx] * invW;
      const sg = accG[idx] * invW;
      const sb = accB[idx] * invW;
      const cov = wt * 1.38;
      if (cov >= 1.0) {
        pixels[idx] = (255 << 24) | ((sb | 0) << 16) | ((sg | 0) << 8) | (sr | 0);
      } else {
        const pOff = idx << 2;
        const oma = 1 - cov;
        bytes[pOff]     = (bytes[pOff]     * oma + sr * cov) | 0;
        bytes[pOff + 1] = (bytes[pOff + 1] * oma + sg * cov) | 0;
        bytes[pOff + 2] = (bytes[pOff + 2] * oma + sb * cov) | 0;
      }
    }

    // 3. Render glossy translucent air bubbles with tilt-tracked studio light
    const cos = Math.cos(lightAngle);
    const sin = Math.sin(lightAngle);
    const lightWorldX = -0.58;
    const lightWorldY = -0.81;
    const lightLX = lightWorldX * cos + lightWorldY * sin;
    const lightLY = -lightWorldX * sin + lightWorldY * cos;

    const fw = bubbles.fieldW;
    const fh = bubbles.fieldH;
    const field = bubbles.field;
    const gradX = bubbles.gradX;
    const gradY = bubbles.gradY;
    const thresh = bubbles.threshold;
    const tint = sim.palette.bubbleTint;
    const bR = tint[0], bG = tint[1], bB = tint[2];

    const cellPxX = w / fw;
    const cellPxY = h / fh;
    const invCellPxX = 1 / cellPxX;
    const invCellPxY = 1 / cellPxY;
    const stepX = Math.ceil(cellPxX);
    const stepY = Math.ceil(cellPxY);

    for (let fj = 0; fj < fh - 1; fj++) {
      const fRow0 = fj * fw;
      const fRow1 = fRow0 + fw;
      const pyStart = Math.floor((fj + 0.5) * cellPxY);

      for (let fi = 0; fi < fw - 1; fi++) {
        const f00 = field[fRow0 + fi];
        const f10 = field[fRow0 + fi + 1];
        const f01 = field[fRow1 + fi];
        const f11 = field[fRow1 + fi + 1];

        if (f00 < 0.24 && f10 < 0.24 && f01 < 0.24 && f11 < 0.24) continue;

        const gx00 = gradX[fRow0 + fi],     gx10 = gradX[fRow0 + fi + 1];
        const gx01 = gradX[fRow1 + fi],     gx11 = gradX[fRow1 + fi + 1];
        const gy00 = gradY[fRow0 + fi],     gy10 = gradY[fRow0 + fi + 1];
        const gy01 = gradY[fRow1 + fi],     gy11 = gradY[fRow1 + fi + 1];

        const pxStart = Math.floor((fi + 0.5) * cellPxX);

        for (let dy = 0; dy < stepY; dy++) {
          const py = pyStart + dy;
          if (py >= h) break;
          const ty = Math.min(1, dy * invCellPxY);
          const omtY = 1 - ty;
          const rowOff = py * w;

          for (let dx = 0; dx < stepX; dx++) {
            const px = pxStart + dx;
            if (px >= w) break;
            const tx = Math.min(1, dx * invCellPxX);
            const omtX = 1 - tx;

            const w00 = omtX * omtY;
            const w10 = tx * omtY;
            const w01 = omtX * ty;
            const w11 = tx * ty;

            const val = f00 * w00 + f10 * w10 + f01 * w01 + f11 * w11;
            if (val < thresh - 0.16) continue;

            const gxv = gx00 * w00 + gx10 * w10 + gx01 * w01 + gx11 * w11;
            const gyv = gy00 * w00 + gy10 * w10 + gy01 * w01 + gy11 * w11;
            const gMag = Math.hypot(gxv, gyv);

            const pOff = (rowOff + px) * 4;
            const bgR = bytes[pOff];
            const bgG = bytes[pOff + 1];
            const bgB = bytes[pOff + 2];

            if (val < thresh) {
              const t = (val - (thresh - 0.16)) / 0.16;
              const rimDark = t * t * 0.34;
              bytes[pOff]     = (bgR * (1 - rimDark) + 32 * rimDark) | 0;
              bytes[pOff + 1] = (bgG * (1 - rimDark) + 54 * rimDark) | 0;
              bytes[pOff + 2] = (bgB * (1 - rimDark) + 66 * rimDark) | 0;
              continue;
            }

            const depth = (val - thresh) * 0.55;
            const centerBright = Math.min(1, depth * 1.4);
            const interiorA = 0.36 + centerBright * 0.34;
            const rimFactor = Math.exp(-((depth - 0.05) * (depth - 0.05)) / 0.011);
            const innerShade = Math.exp(-((depth - 0.17) * (depth - 0.17)) / 0.05) * 0.15;

            let spec = 0;
            let caustic = 0;
            let directionalRim = 1.0;
            if (gMag > 0.04) {
              const invG = 1 / gMag;
              const onx = -gxv * invG;
              const ony = -gyv * invG;
              const ndotl = onx * lightLX + ony * lightLY;
              directionalRim = 0.82 - ndotl * 0.28;
              if (ndotl > 0.25) {
                const sv = (ndotl - 0.25) / 0.75;
                spec = sv * sv * Math.exp(-((depth - 0.12) * (depth - 0.12)) / 0.018);
              }
              if (ndotl < -0.1) {
                const cv = (-ndotl - 0.1) / 0.9;
                caustic = cv * cv * Math.exp(-((depth - 0.15) * (depth - 0.15)) / 0.032) * 0.52;
              }
            }

            let outR = bgR * (1 - interiorA) + bR * interiorA;
            let outG = bgG * (1 - interiorA) + bG * interiorA;
            let outB = bgB * (1 - interiorA) + bB * interiorA;

            const menA = Math.min(0.68, (rimFactor * 0.52 + innerShade) * directionalRim);
            outR = outR * (1 - menA) + 58 * menA;
            outG = outG * (1 - menA) + 86 * menA;
            outB = outB * (1 - menA) + 100 * menA;

            const glow = Math.min(1, spec * 0.95 + caustic);
            outR = outR + (255 - outR) * glow;
            outG = outG + (255 - outG) * glow;
            outB = outB + (255 - outB) * glow;

            bytes[pOff]     = outR | 0;
            bytes[pOff + 1] = outG | 0;
            bytes[pOff + 2] = outB | 0;
          }
        }
      }
    }

    this.chamberCtx.putImageData(this.imgData, 0, 0);
  }

  render(lightAngle = 0) {
    this._renderChamberPixels(lightAngle);

    const ctx = this.ctx;
    const dpr = this.dpr;
    const ow = this.viewW;
    const oh = this.viewH;
    const padL = this.borderLeft + this.gasketPx;
    const padT = this.borderTop + this.gasketPx;
    const padR = this.borderRight + this.gasketPx;
    const padB = this.borderBottom + this.gasketPx;
    const cw = ow - padL - padR;
    const ch = oh - padT - padB;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Draw chamber pixels edge-to-edge inside gasket
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.chamberCanvas, padL, padT, cw, ch);

    // 2. Tilt-responsive front glass sheen & ambient room skylight
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, cw, ch);
    ctx.clip();

    ctx.translate(padL + cw * 0.5, padT + ch * 0.5);
    ctx.rotate(-lightAngle);
    const diag = Math.hypot(cw, ch) * 0.58;

    const skyGrad = ctx.createLinearGradient(-diag * 0.35, -diag, diag * 0.35, diag);
    skyGrad.addColorStop(0, 'rgba(255, 255, 255, 0.11)');
    skyGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.0)');
    skyGrad.addColorStop(1, 'rgba(34, 48, 58, 0.07)');
    ctx.fillStyle = skyGrad;
    ctx.fillRect(-diag, -diag, diag * 2, diag * 2);

    const sheenGrad = ctx.createLinearGradient(-diag, -diag * 0.65, diag * 0.75, diag * 0.85);
    sheenGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.0)');
    sheenGrad.addColorStop(0.32, 'rgba(255, 255, 255, 0.0)');
    sheenGrad.addColorStop(0.42, 'rgba(255, 255, 255, 0.13)');
    sheenGrad.addColorStop(0.50, 'rgba(255, 255, 255, 0.03)');
    sheenGrad.addColorStop(0.64, 'rgba(255, 255, 255, 0.0)');
    sheenGrad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = sheenGrad;
    ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
    ctx.restore();

    // 3. Recessed inner glass gasket depth shadows along all 4 sides
    const inset = 12;
    const topSh = ctx.createLinearGradient(0, padT, 0, padT + inset);
    topSh.addColorStop(0, 'rgba(20, 26, 32, 0.24)');
    topSh.addColorStop(1, 'rgba(20, 26, 32, 0)');
    ctx.fillStyle = topSh;
    ctx.fillRect(padL, padT, cw, inset);

    const botSh = ctx.createLinearGradient(0, padT + ch, 0, padT + ch - inset);
    botSh.addColorStop(0, 'rgba(20, 26, 32, 0.18)');
    botSh.addColorStop(1, 'rgba(20, 26, 32, 0)');
    ctx.fillStyle = botSh;
    ctx.fillRect(padL, padT + ch - inset, cw, inset);

    const leftSh = ctx.createLinearGradient(padL, 0, padL + inset, 0);
    leftSh.addColorStop(0, 'rgba(20, 26, 32, 0.20)');
    leftSh.addColorStop(1, 'rgba(20, 26, 32, 0)');
    ctx.fillStyle = leftSh;
    ctx.fillRect(padL, padT, inset, ch);

    const rightSh = ctx.createLinearGradient(padL + cw, 0, padL + cw - inset, 0);
    rightSh.addColorStop(0, 'rgba(20, 26, 32, 0.16)');
    rightSh.addColorStop(1, 'rgba(20, 26, 32, 0)');
    ctx.fillStyle = rightSh;
    ctx.fillRect(padL + cw - inset, padT, inset, ch);

    // 4. Full-bleed mitered wooden edge frame & silicone gasket
    ctx.drawImage(this.frameCanvas, 0, 0, ow, oh);
  }
}
