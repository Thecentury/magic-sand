// High-DPI 2D Renderer for the Moving Sand Art Glass Frame
// Renders:
// - World-lit soft ambient drop shadow rotating with the frame
// - Procedurally crafted mitered wooden frame (walnut, oak, ash) with recessed gasket
// - 720x480 ImageData chamber buffer: translucent water, ~10,600 textured mineral sand grains,
//   and smooth optically refracting air bubbles with world-space specular highlights
// - Rotating front glass pane sheen and recessed chamber bevel shadow

const WOOD_STYLES = {
  walnut: {
    base: [108, 76, 54],
    grain: [74, 49, 34],
    highlight: [148, 110, 82],
    bevelDark: [56, 36, 24],
    bevelLight: [164, 125, 96],
  },
  oak: {
    base: [174, 141, 102],
    grain: [142, 108, 72],
    highlight: [204, 174, 134],
    bevelDark: [110, 82, 52],
    bevelLight: [222, 196, 158],
  },
  ash: {
    base: [188, 181, 170],
    grain: [156, 149, 138],
    highlight: [214, 209, 200],
    bevelDark: [122, 116, 108],
    bevelLight: [232, 228, 221],
  },
};

export class SandFrameRenderer {
  constructor(canvas, sim) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.sim = sim;

    // Chamber offscreen pixel buffer (2.5x simulation resolution -> 600 x 400)
    // Exact 5x5 pixels per air-field cell and ideal footprint for C1 sub-pixel sand splatting
    this.bufW = 600;
    this.bufH = 400;
    this.scaleX = this.bufW / sim.width;
    this.scaleY = this.bufH / sim.height;

    this.chamberCanvas = document.createElement('canvas');
    this.chamberCanvas.width = this.bufW;
    this.chamberCanvas.height = this.bufH;
    this.chamberCtx = this.chamberCanvas.getContext('2d');
    this.imgData = this.chamberCtx.createImageData(this.bufW, this.bufH);
    this.pixels = new Uint32Array(this.imgData.data.buffer);
    this.bytes = this.imgData.data;

    // Sub-pixel sand accumulation buffers (order-independent, moire-free anti-aliased rendering)
    const pixCount = this.bufW * this.bufH;
    this.accR = new Float32Array(pixCount);
    this.accG = new Float32Array(pixCount);
    this.accB = new Float32Array(pixCount);
    this.accW = new Float32Array(pixCount);

    // Precomputed calm water gradient background (rebuilt when palette changes)
    this.waterBgU32 = new Uint32Array(pixCount);

    // Precomputed wooden frame sprite (rebuilt on resize or palette change)
    this.frameCanvas = document.createElement('canvas');
    this.frameStyleKey = null;

    // Layout metrics in CSS pixels (updated on resize)
    this.viewW = 800;
    this.viewH = 600;
    this.dpr = 1;
    this.centerX = 400;
    this.centerY = 300;
    this.chamberDrawW = 540;
    this.chamberDrawH = 360;
    this.borderPx = 24;
    this.gasketPx = 4;
    this.outerW = 596;
    this.outerH = 416;

    this.updatePaletteCache();
    this.resize();
  }

  updatePaletteCache() {
    const pal = this.sim.palette;
    const wt = pal.waterTop;
    const wb = pal.waterBottom;
    const w = this.bufW;
    const h = this.bufH;
    const bg = this.waterBgU32;

    // Soft backlit translucent water gradient with gentle radial center glow
    for (let y = 0; y < h; y++) {
      const ty = y / (h - 1);
      const row = y * w;
      const dyC = (y / h - 0.45);
      for (let x = 0; x < w; x++) {
        const dxC = (x / w - 0.5);
        const vig = Math.max(0, 1 - (dxC * dxC * 0.55 + dyC * dyC * 0.65));
        const lift = (vig - 0.5) * 9;
        const r = Math.max(0, Math.min(255, Math.round(wt[0] * (1 - ty) + wb[0] * ty + lift)));
        const g = Math.max(0, Math.min(255, Math.round(wt[1] * (1 - ty) + wb[1] * ty + lift)));
        const b = Math.max(0, Math.min(255, Math.round(wt[2] * (1 - ty) + wb[2] * ty + lift)));
        bg[row + x] = (255 << 24) | (b << 16) | (g << 8) | r;
      }
    }

    if (this.frameStyleKey !== pal.frameStyle) {
      this.frameStyleKey = pal.frameStyle;
      this._buildWoodenFrameSprite();
    }
  }

  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.viewW = Math.max(320, rect.width);
    this.viewH = Math.max(320, rect.height);

    this.canvas.width = Math.round(this.viewW * this.dpr);
    this.canvas.height = Math.round(this.viewH * this.dpr);

    // Ensure full rotated diagonal fits gracefully inside viewport with breathing room!
    // Diagonal of a 3:2 frame is sqrt(3^2 + 2^2)/3 = 1.202 * width.
    const maxDiag = Math.min(this.viewW * 0.90, this.viewH * 0.89);
    const outerW = Math.min(760, Math.max(260, maxDiag / 1.21));
    const outerH = outerW * (2 / 3);

    this.borderPx = Math.max(14, Math.round(outerW * 0.044));
    this.gasketPx = Math.max(3, Math.round(outerW * 0.0075));
    this.outerW = Math.round(outerW);
    this.outerH = Math.round(outerH);
    this.chamberDrawW = this.outerW - (this.borderPx + this.gasketPx) * 2;
    this.chamberDrawH = this.outerH - (this.borderPx + this.gasketPx) * 2;
    this.centerX = this.viewW * 0.5;
    this.centerY = this.viewH * 0.5;

    this._buildWoodenFrameSprite();
  }

  // Hit test in CSS coordinates relative to canvas
  isPointInsideFrame(px, py) {
    const dx = px - this.centerX;
    const dy = py - this.centerY;
    const cos = Math.cos(-this.sim.angle);
    const sin = Math.sin(-this.sim.angle);
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;
    return Math.abs(lx) <= this.outerW * 0.5 + 18 && Math.abs(ly) <= this.outerH * 0.5 + 18;
  }

  _buildWoodenFrameSprite() {
    const style = WOOD_STYLES[this.frameStyleKey || 'walnut'];
    const dpr = this.dpr;
    const ow = this.outerW;
    const oh = this.outerH;
    const b = this.borderPx;
    const g = this.gasketPx;
    const rad = Math.max(7, Math.round(b * 0.44));

    this.frameCanvas.width = Math.round(ow * dpr);
    this.frameCanvas.height = Math.round(oh * dpr);
    const fctx = this.frameCanvas.getContext('2d');
    fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fctx.clearRect(0, 0, ow, oh);

    const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

    // Helper for rounded rectangle path
    const roundRectPath = (ctx, x, y, w, h, r) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    };

    // Draw 4 mitered rails with authentic directional wood grain
    const drawRail = (clipPts, horizontal) => {
      fctx.save();
      roundRectPath(fctx, 0, 0, ow, oh, rad);
      fctx.clip();

      fctx.beginPath();
      fctx.moveTo(clipPts[0][0], clipPts[0][1]);
      for (let k = 1; k < clipPts.length; k++) fctx.lineTo(clipPts[k][0], clipPts[k][1]);
      fctx.closePath();
      fctx.clip();

      // Base wood tone
      const grad = horizontal
        ? fctx.createLinearGradient(0, 0, 0, oh)
        : fctx.createLinearGradient(0, 0, ow, 0);
      grad.addColorStop(0, rgb(style.highlight));
      grad.addColorStop(0.5, rgb(style.base));
      grad.addColorStop(1, rgb(style.grain));
      fctx.fillStyle = grad;
      fctx.fillRect(0, 0, ow, oh);

      // Organic fine wood grain lines
      const lines = horizontal ? Math.ceil(oh * 0.9) : Math.ceil(ow * 0.9);
      for (let i = 0; i < lines; i++) {
        const seed = Math.sin(i * 12.9898 + (horizontal ? 1.7 : 4.3)) * 43758.5453;
        const frac = seed - Math.floor(seed);
        const alpha = 0.05 + frac * 0.12;
        fctx.strokeStyle = frac > 0.5 ? rgb(style.grain, alpha) : rgb(style.highlight, alpha * 0.7);
        fctx.lineWidth = 0.8 + (frac * 1.4);
        fctx.beginPath();
        if (horizontal) {
          const y0 = i * 1.15;
          fctx.moveTo(0, y0);
          for (let x = 0; x <= ow; x += 40) {
            const wav = Math.sin(x * 0.015 + i * 0.35) * 1.6;
            fctx.lineTo(x, y0 + wav);
          }
        } else {
          const x0 = i * 1.15;
          fctx.moveTo(x0, 0);
          for (let y = 0; y <= oh; y += 40) {
            const wav = Math.sin(y * 0.015 + i * 0.35) * 1.6;
            fctx.lineTo(x0 + wav, y);
          }
        }
        fctx.stroke();
      }
      fctx.restore();
    };

    // Top, Bottom, Left, Right miter trapezoids
    drawRail([[0, 0], [ow, 0], [ow - b, b], [b, b]], true);
    drawRail([[b, oh - b], [ow - b, oh - b], [ow, oh], [0, oh]], true);
    drawRail([[0, 0], [b, b], [b, oh - b], [0, oh]], false);
    drawRail([[ow - b, b], [ow, 0], [ow, oh], [ow - b, oh - b]], false);

    // Subtle miter joint seams
    fctx.save();
    roundRectPath(fctx, 0, 0, ow, oh, rad);
    fctx.clip();
    fctx.strokeStyle = rgb(style.bevelDark, 0.28);
    fctx.lineWidth = 1;
    fctx.beginPath();
    fctx.moveTo(0, 0); fctx.lineTo(b, b);
    fctx.moveTo(ow, 0); fctx.lineTo(ow - b, b);
    fctx.moveTo(0, oh); fctx.lineTo(b, oh - b);
    fctx.moveTo(ow, oh); fctx.lineTo(ow - b, oh - b);
    fctx.stroke();

    // Outer chamfer highlight & edge bevel
    roundRectPath(fctx, 0.75, 0.75, ow - 1.5, oh - 1.5, rad - 0.5);
    fctx.strokeStyle = rgb(style.bevelLight, 0.45);
    fctx.lineWidth = 1.5;
    fctx.stroke();

    roundRectPath(fctx, 2.2, 2.2, ow - 4.4, oh - 4.4, rad - 1.5);
    fctx.strokeStyle = rgb(style.bevelDark, 0.22);
    fctx.lineWidth = 1.2;
    fctx.stroke();
    fctx.restore();

    // Cut out the interior chamber window cleanly
    fctx.save();
    fctx.globalCompositeOperation = 'destination-out';
    fctx.fillRect(b, b, ow - b * 2, oh - b * 2);
    fctx.restore();

    // Inner chamfer lip around wood opening
    fctx.strokeStyle = rgb(style.bevelDark, 0.6);
    fctx.lineWidth = 2;
    fctx.strokeRect(b - 0.5, b - 0.5, ow - b * 2 + 1, oh - b * 2 + 1);

    // Dark silicone glass seal gasket framing the liquid chamber
    fctx.strokeStyle = '#26292d';
    fctx.lineWidth = g;
    fctx.strokeRect(b + g * 0.5, b + g * 0.5, ow - (b + g * 0.5) * 2, oh - (b + g * 0.5) * 2);

    // Delicate specular glass edge line inside gasket
    fctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
    fctx.lineWidth = 1;
    fctx.strokeRect(b + g + 0.5, b + g + 0.5, ow - (b + g + 0.5) * 2, oh - (b + g + 0.5) * 2);
  }

  _renderChamberPixels() {
    const sim = this.sim;
    const sand = sim.sand;
    const bubbles = sim.bubbles;
    const w = this.bufW;
    const h = this.bufH;
    const pixels = this.pixels;
    const bytes = this.bytes;

    // 1. Copy precomputed translucent backlit water background (fast memcpy)
    pixels.set(this.waterBgU32);

    // 2. Sub-pixel C1-continuous anti-aliased mineral sand splatting
    // Eliminates integer-grid snapping, inter-grain pinhole grids, and moire fringes during motion!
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

      // Smooth per-grain radial kernel strictly supported inside the 4x4 sub-pixel footprint (R <= 2.0)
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

    // Composite smoothly over backlit water (only touches pixels with sand coverage)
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

    // 3. Render smooth optically-refracting air bubbles using the exact physics scalar field!
    // Transform fixed world studio light (upper-left: -0.62, -0.78) into local chamber coordinates
    const cos = Math.cos(sim.angle);
    const sin = Math.sin(sim.angle);
    const lightWorldX = -0.60;
    const lightWorldY = -0.80;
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

    // Each field cell maps to 5x5 pixels (600/120 = 5, 400/80 = 5)
    const cellPx = 5;
    const invCellPx = 1 / cellPx;

    for (let fj = 0; fj < fh - 1; fj++) {
      const fRow0 = fj * fw;
      const fRow1 = fRow0 + fw;
      const pyStart = fj * cellPx + 2; // field samples sit at cell centers (fj + 0.5)

      for (let fi = 0; fi < fw - 1; fi++) {
        const f00 = field[fRow0 + fi];
        const f10 = field[fRow0 + fi + 1];
        const f01 = field[fRow1 + fi];
        const f11 = field[fRow1 + fi + 1];

        // Coarse early-out: skip ~88% of chamber pixels with no air nearby!
        if (f00 < 0.24 && f10 < 0.24 && f01 < 0.24 && f11 < 0.24) continue;

        const gx00 = gradX[fRow0 + fi],     gx10 = gradX[fRow0 + fi + 1];
        const gx01 = gradX[fRow1 + fi],     gx11 = gradX[fRow1 + fi + 1];
        const gy00 = gradY[fRow0 + fi],     gy10 = gradY[fRow0 + fi + 1];
        const gy01 = gradY[fRow1 + fi],     gy11 = gradY[fRow1 + fi + 1];

        const pxStart = fi * cellPx + 2;

        for (let dy = 0; dy < cellPx; dy++) {
          const py = pyStart + dy;
          if (py >= h) break;
          const ty = dy * invCellPx;
          const omtY = 1 - ty;
          const rowOff = py * w;

          for (let dx = 0; dx < cellPx; dx++) {
            const px = pxStart + dx;
            if (px >= w) break;
            const tx = dx * invCellPx;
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

            // Outer soft refraction shadow just outside meniscus
            if (val < thresh) {
              const t = (val - (thresh - 0.16)) / 0.16; // 0..1
              const rimDark = t * t * 0.34;
              bytes[pOff]     = (bgR * (1 - rimDark) + 32 * rimDark) | 0;
              bytes[pOff + 1] = (bgG * (1 - rimDark) + 54 * rimDark) | 0;
              bytes[pOff + 2] = (bgB * (1 - rimDark) + 66 * rimDark) | 0;
              continue;
            }

            // Inside air bubble: glossy glass-trapped optical meniscus, translucent body, specular crescent & inner caustic
            const depth = (val - thresh) * 0.55; // normalized for C2-smoothed field slope
            // Translucent glassy center (slightly brighter & crisper than surrounding liquid)
            const centerBright = Math.min(1, depth * 1.4);
            const interiorA = 0.36 + centerBright * 0.34;

            // Total-internal-reflection meniscus ring right inside the air-water boundary
            const rimFactor = Math.exp(-((depth - 0.05) * (depth - 0.05)) / 0.011);
            // Soft inner depth shading gradient just inside the meniscus
            const innerShade = Math.exp(-((depth - 0.17) * (depth - 0.17)) / 0.05) * 0.15;

            // Outward normal points away from bubble center = (-gxv, -gyv) / gMag
            let spec = 0;
            let caustic = 0;
            let directionalRim = 1.0;
            if (gMag > 0.04) {
              const invG = 1 / gMag;
              const onx = -gxv * invG;
              const ony = -gyv * invG;
              const ndotl = onx * lightLX + ony * lightLY;
              directionalRim = 0.82 - ndotl * 0.28;
              // Crisp white specular crescent on lit upper-left meniscus curve
              if (ndotl > 0.25) {
                const s = (ndotl - 0.25) / 0.75;
                spec = s * s * Math.exp(-((depth - 0.12) * (depth - 0.12)) / 0.018);
              }
              // Luminous transmitted caustic arc on opposite lower-right inner edge
              if (ndotl < -0.1) {
                const c = (-ndotl - 0.1) / 0.9;
                caustic = c * c * Math.exp(-((depth - 0.15) * (depth - 0.15)) / 0.032) * 0.52;
              }
            }

            // Blend translucent glassy air interior
            let outR = bgR * (1 - interiorA) + bR * interiorA;
            let outG = bgG * (1 - interiorA) + bG * interiorA;
            let outB = bgB * (1 - interiorA) + bB * interiorA;

            // Apply cool teal-slate meniscus refraction rim & subtle inner curvature depth
            const menA = Math.min(0.68, (rimFactor * 0.52 + innerShade) * directionalRim);
            outR = outR * (1 - menA) + 58 * menA;
            outG = outG * (1 - menA) + 86 * menA;
            outB = outB * (1 - menA) + 100 * menA;

            // Add luminous inner caustic and crisp specular glass highlight crescent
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

  render() {
    this._renderChamberPixels();

    const ctx = this.ctx;
    const dpr = this.dpr;
    const cx = this.centerX;
    const cy = this.centerY;
    const ow = this.outerW;
    const oh = this.outerH;
    const cw = this.chamberDrawW;
    const ch = this.chamberDrawH;
    const angle = this.sim.angle;
    const rad = Math.max(7, Math.round(this.borderPx * 0.44));

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.viewW, this.viewH);

    // 1. Soft world-lit studio drop shadow underneath the rotating frame
    ctx.save();
    ctx.translate(cx + 12, cy + 20);
    ctx.rotate(angle);
    ctx.shadowColor = 'rgba(42, 34, 26, 0.22)';
    ctx.shadowBlur = 38;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = 'rgba(42, 34, 26, 0.16)';
    ctx.beginPath();
    ctx.roundRect(-ow * 0.5 + 3, -oh * 0.5 + 3, ow - 6, oh - 6, rad);
    ctx.fill();
    ctx.restore();

    // 2. Draw rotated glass chamber + sand + bubbles + wood frame
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);

    // Crisp chamber contents
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.chamberCanvas, -cw * 0.5, -ch * 0.5, cw, ch);

    // Subtle world-space ambient liquid depth shading inside glass
    ctx.save();
    ctx.beginPath();
    ctx.rect(-cw * 0.5, -ch * 0.5, cw, ch);
    ctx.clip();

    // Counter-rotate lighting overlay so sunlight & glass reflections stay anchored to the room!
    ctx.rotate(-angle);
    const diag = Math.hypot(cw, ch) * 0.55;

    // Gentle room skylight tint
    const skyGrad = ctx.createLinearGradient(-diag * 0.4, -diag, diag * 0.4, diag);
    skyGrad.addColorStop(0, 'rgba(255, 255, 255, 0.11)');
    skyGrad.addColorStop(0.48, 'rgba(255, 255, 255, 0.0)');
    skyGrad.addColorStop(1, 'rgba(38, 52, 62, 0.07)');
    ctx.fillStyle = skyGrad;
    ctx.fillRect(-diag, -diag, diag * 2, diag * 2);

    // Subtle diagonal glass pane sheen (glides smoothly across glass as user turns the frame!)
    const sheenGrad = ctx.createLinearGradient(-diag, -diag * 0.65, diag * 0.75, diag * 0.85);
    sheenGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.0)');
    sheenGrad.addColorStop(0.32, 'rgba(255, 255, 255, 0.0)');
    sheenGrad.addColorStop(0.42, 'rgba(255, 255, 255, 0.13)');
    sheenGrad.addColorStop(0.49, 'rgba(255, 255, 255, 0.04)');
    sheenGrad.addColorStop(0.62, 'rgba(255, 255, 255, 0.0)');
    sheenGrad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = sheenGrad;
    ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
    ctx.restore();

    // Inner recessed glass shadow along all 4 sides of the gasket
    const inset = 12;
    const topSh = ctx.createLinearGradient(0, -ch * 0.5, 0, -ch * 0.5 + inset);
    topSh.addColorStop(0, 'rgba(22, 28, 34, 0.24)');
    topSh.addColorStop(1, 'rgba(22, 28, 34, 0)');
    ctx.fillStyle = topSh;
    ctx.fillRect(-cw * 0.5, -ch * 0.5, cw, inset);

    const botSh = ctx.createLinearGradient(0, ch * 0.5, 0, ch * 0.5 - inset);
    botSh.addColorStop(0, 'rgba(22, 28, 34, 0.18)');
    botSh.addColorStop(1, 'rgba(22, 28, 34, 0)');
    ctx.fillStyle = botSh;
    ctx.fillRect(-cw * 0.5, ch * 0.5 - inset, cw, inset);

    const leftSh = ctx.createLinearGradient(-cw * 0.5, 0, -cw * 0.5 + inset, 0);
    leftSh.addColorStop(0, 'rgba(22, 28, 34, 0.20)');
    leftSh.addColorStop(1, 'rgba(22, 28, 34, 0)');
    ctx.fillStyle = leftSh;
    ctx.fillRect(-cw * 0.5, -ch * 0.5, inset, ch);

    const rightSh = ctx.createLinearGradient(cw * 0.5, 0, cw * 0.5 - inset, 0);
    rightSh.addColorStop(0, 'rgba(22, 28, 34, 0.16)');
    rightSh.addColorStop(1, 'rgba(22, 28, 34, 0)');
    ctx.fillStyle = rightSh;
    ctx.fillRect(cw * 0.5 - inset, -ch * 0.5, inset, ch);

    // 3. Draw pre-rendered mitered wooden frame & gasket over the glass edge
    ctx.drawImage(this.frameCanvas, -ow * 0.5, -oh * 0.5, ow, oh);

    ctx.restore();
  }
}
