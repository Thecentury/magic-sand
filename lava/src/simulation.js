// 3D Viscoelastic Thermal Wax Physics Simulation for a Classic Astro Lava Lamp
// Coordinates:
//   Glass bottle interior spans y in [0.0, 1.0] (0 = bottom heating coil, 1 = liquid top under cap)
//   x, z centered on lamp vertical axis, bounded inside tapered conical radius glassRadius(y).
//
// Features:
//   - Physically motivated warm-up lifecycle: cold solid mound -> softening domes -> stretching
//     columns & first pinch-offs -> endless self-sustaining thermal convection equilibrium
//   - Insulated mid-column thermal dynamics (heating near coil, cooling near cap & walls) so blobs
//     glide all the way up and down without stalling mid-bottle
//   - Temperature-modulated surface-tension cohesion so similar-temp parcels coalesce into large
//     organic globs while hotter plumes tear away and pinch off cleanly
//   - 3D toroidal Rayleigh-Benard convection + irrational-frequency swirl for non-repeating motion
//   - Velocity & tension driven ellipsoidal stretch for organic teardrop & taffy-neck shapes
//   - Gentle tactile disturbance from user taps/drags or phone tilt

export const MAX_BLOBS = 28;
export const MICRO_COUNT = 24;

// Exact smooth C^inf profile of the classic Astro tapered glass bottle.
// Mirrored identically in the WebGL fragment shader so physics and glass walls match precisely.
export function glassRadius(y) {
  const yc = Math.max(0, Math.min(1, y));
  const linear = 0.288 - 0.156 * yc;
  const collarTuck = 0.048 * Math.exp(-yc * 14.0);
  const belly = 0.024 * Math.exp(-Math.pow((yc - 0.17) / 0.14, 2));
  return linear - collarTuck + belly;
}

// Deterministic PRNG for reproducible initial cold mound packing
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class LavaSimulation {
  constructor() {
    this.time = 0;

    // User-tunable parameters
    this.heatSetting = 0.68;      // 0..1 (0 = lamp off/cooling, ~0.68 = classic hypnotic rhythm, 1.0 = lively)
    this.glowSetting = 0.82;      // 0..1 (bulb luminance & external room light cast)
    this.powerOn = true;

    // Thermal warmup state: 0 (cold solid mound) -> 1 (fully warmed endless equilibrium)
    // Lamp starts cold and gradually warms up over ~28s at default heat.
    this.warmth = 0.0;
    this.bulbGlow = 0.0;          // Filament glow ramps up quickly (~3.5s) so lamp illuminates immediately
    this.warmupDuration = 28.0;   // Seconds for full thermal warmup at default heat

    // Interactive tilt & gentle fluid impulse (from pointer drag/tap or phone tilt)
    this.tiltX = 0;
    this.tiltZ = 0;
    this.targetTiltX = 0;
    this.targetTiltZ = 0;

    // Pre-allocated flat arrays for zero-GC WebGL uniform uploads
    // blobPosRad: vec4(x, y, z, radius) * MAX_BLOBS
    // blobMeta:   vec4(temperature, stretchY, tiltVelX, tiltVelZ) * MAX_BLOBS
    this.blobPosRad = new Float32Array(MAX_BLOBS * 4);
    this.blobMeta = new Float32Array(MAX_BLOBS * 4);

    // Real-time external light probe data (computed every frame from actual wax positions!)
    // Drives realistic dynamic wall glow, color shift, and moving shadow/caustic modulation
    this.lightProbes = {
      centerX: 0,
      centerY: 0.25,
      upperActivity: 0,
      lowerDensity: 1,
      midOcclusion: 0,
      shimmer: 0,
    };

    // Tiny suspended micro-droplets / convection dust motes caught in the bulb beam
    this.micros = [];

    this.blobs = [];
    this._initBlobs();
    this._initMicros();
    this._syncUniformBuffers();
  }

  _initBlobs() {
    const rand = mulberry32(42197);
    this.blobs = [];

    // Carefully graduated parcel sizes:
    //  - 4 reservoir anchor parcels (stay near bottom coil, swelling & breathing as wax pool)
    //  - 7 large hero blobs
    //  - 11 medium coalescing lobes
    //  - 6 smaller satellite droplets
    const specs = [];
    for (let i = 0; i < 4; i++) specs.push({ role: 'pool', r: 0.074 + rand() * 0.014 });
    for (let i = 0; i < 7; i++) specs.push({ role: 'hero', r: 0.064 + rand() * 0.016 });
    for (let i = 0; i < 11; i++) specs.push({ role: 'medium', r: 0.047 + rand() * 0.015 });
    for (let i = 0; i < 6; i++) specs.push({ role: 'droplet', r: 0.030 + rand() * 0.012 });

    for (let i = 0; i < MAX_BLOBS; i++) {
      const spec = specs[i];
      const angle = (i * 2.3999632) + (rand() - 0.5) * 0.35; // Golden-angle spiral packing

      // Cold initial resting state: settled as a thick, slightly domed mound at bottom of vessel
      const layerFrac = i / MAX_BLOBS;
      const y = spec.role === 'pool'
        ? 0.030 + rand() * 0.025
        : 0.038 + layerFrac * 0.135 + (rand() - 0.5) * 0.022;

      const maxR = Math.max(0.02, glassRadius(y) - spec.r * 0.92 - 0.012);
      const radialFrac = spec.role === 'pool'
        ? 0.15 + rand() * 0.52
        : Math.sqrt(rand()) * 0.86;
      const rad = maxR * radialFrac;

      this.blobs.push({
        id: i,
        role: spec.role,
        x: Math.cos(angle) * rad,
        y,
        z: Math.sin(angle) * rad,
        vx: 0,
        vy: 0,
        vz: 0,
        r: spec.r,
        baseR: spec.r,
        // Cold start temperature (slight natural variance so warmup plumes emerge organically)
        temp: 0.04 + rand() * 0.05,
        // Thermal inertia: larger wax volumes heat and cool more slowly
        thermalMass: Math.pow(spec.r / 0.055, 1.55),
        // Slight individual neutral-buoyancy bias so blobs stagger their rise & fall phases
        buoyBias: (rand() - 0.5) * 0.055,
        // Visual vertical stretch (>1 elongated vertically, <1 flattened horizontally)
        stretch: 0.84, // Slightly flattened/settled when cold
        // Subtle intrinsic phase for organic breathing & convection drift
        phase: rand() * Math.PI * 2,
        driftFreq: 0.16 + rand() * 0.14,
      });
    }
  }

  _initMicros() {
    const rand = mulberry32(88317);
    this.micros = [];
    for (let i = 0; i < MICRO_COUNT; i++) {
      const y = 0.06 + rand() * 0.86;
      const maxR = glassRadius(y) * 0.82;
      const ang = rand() * Math.PI * 2;
      const rr = Math.sqrt(rand()) * maxR;
      this.micros.push({
        x: Math.cos(ang) * rr,
        y,
        z: Math.sin(ang) * rr,
        r: 0.003 + rand() * 0.0045,
        speed: 0.012 + rand() * 0.022,
        phase: rand() * Math.PI * 2,
      });
    }
  }

  setHeat(value) {
    this.heatSetting = Math.max(0, Math.min(1, value));
  }

  setGlow(value) {
    this.glowSetting = Math.max(0, Math.min(1, value));
  }

  setPower(on) {
    this.powerOn = Boolean(on);
  }

  setTilt(tx, tz) {
    this.targetTiltX = Math.max(-0.45, Math.min(0.45, tx));
    this.targetTiltZ = Math.max(-0.45, Math.min(0.45, tz));
  }

  // Gently disturb the fluid (when user taps or drags across the glass)
  applyImpulse(normX, normY, strengthX, strengthY) {
    // Map normalized glass coords to world bottle coords
    const targetY = Math.max(0.05, Math.min(0.95, normY));
    const targetX = normX * glassRadius(targetY);
    const fluidMobility = 0.18 + 0.82 * this.warmth;

    for (let i = 0; i < this.blobs.length; i++) {
      const b = this.blobs[i];
      const dx = b.x - targetX;
      const dy = b.y - targetY;
      const distSq = dx * dx + dy * dy + b.z * b.z * 0.35;
      const influence = Math.exp(-distSq * 14.0) * fluidMobility;
      const roleScale = b.role === 'pool' ? 0.35 : 1.0;

      b.vx += strengthX * influence * 0.22 * roleScale;
      b.vy += strengthY * influence * 0.18 * roleScale;
      b.vz += (Math.sin(b.phase + this.time * 2.0) * 0.08) * influence * roleScale;
    }
  }

  // Restart from a cold solid wax mound to watch the full warm-up ritual again
  restartCold() {
    this.warmth = 0.0;
    this.bulbGlow = 0.02;
    this.powerOn = true;
    this._initBlobs();
    this._syncUniformBuffers();
  }

  // Fast-forward straight into mature endless floating equilibrium
  skipWarmup() {
    this.powerOn = true;
    if (this.heatSetting < 0.25) this.heatSetting = 0.68;
    this.warmth = 1.0;
    this.bulbGlow = 1.0;

    // Distribute blobs naturally across a lively mid-convection snapshot & pre-simulate 6 seconds
    const rand = mulberry32(Math.floor(this.time * 1000) + 7331);
    for (let i = 0; i < this.blobs.length; i++) {
      const b = this.blobs[i];
      if (b.role === 'pool') {
        b.y = 0.035 + rand() * 0.045;
        b.temp = 0.42 + rand() * 0.22;
      } else {
        // Place across bottom, rising mid-stream, and upper cooling crown
        const tier = i % 4;
        if (tier === 0) {
          b.y = 0.07 + rand() * 0.16;
          b.temp = 0.56 + rand() * 0.24;
        } else if (tier === 1) {
          b.y = 0.28 + rand() * 0.30;
          b.temp = 0.62 + rand() * 0.24;
        } else if (tier === 2) {
          b.y = 0.62 + rand() * 0.26;
          b.temp = 0.22 + rand() * 0.26;
        } else {
          b.y = 0.32 + rand() * 0.38;
          b.temp = 0.24 + rand() * 0.22;
        }
      }
      const maxR = Math.max(0.02, glassRadius(b.y) - b.r * 0.95 - 0.012);
      const ang = rand() * Math.PI * 2;
      const rr = Math.sqrt(rand()) * maxR * 0.78;
      b.x = Math.cos(ang) * rr;
      b.z = Math.sin(ang) * rr;
      b.vx = 0;
      b.vy = (b.temp - 0.5) * 0.05;
      b.vz = 0;
    }

    // Settle physics smoothly so shapes & clusters are organically formed
    for (let s = 0; s < 180; s++) {
      this._stepPhysics(1 / 30);
    }
    this._syncUniformBuffers();
  }

  getPhaseLabel() {
    if (!this.powerOn || this.heatSetting < 0.05) {
      return this.warmth > 0.08 ? 'Cooling down' : 'Resting cold';
    }
    if (this.warmth < 0.18) return 'Igniting bulb';
    if (this.warmth < 0.48) return 'Softening wax';
    if (this.warmth < 0.85) return 'Rising plumes';
    if (this.warmth < 0.995) return 'Reaching flow';
    return 'Floating';
  }

  step(dt) {
    const clampedDt = Math.min(0.05, Math.max(0.001, dt));
    // Sub-step for rock-solid viscoelastic stability
    const subSteps = clampedDt > 0.022 ? 2 : 1;
    const subDt = clampedDt / subSteps;

    for (let s = 0; s < subSteps; s++) {
      this._stepPhysics(subDt);
    }
    this._syncUniformBuffers();
  }

  _stepPhysics(dt) {
    this.time += dt;

    // Smooth tilt interpolation
    this.tiltX += (this.targetTiltX - this.tiltX) * Math.min(1, dt * 4.5);
    this.tiltZ += (this.targetTiltZ - this.tiltZ) * Math.min(1, dt * 4.5);

    // 1. Update bulb filament glow & lamp thermal warmth
    const effectiveHeat = this.powerOn ? this.heatSetting : 0.0;
    const targetBulb = this.powerOn ? Math.max(0.15, 0.25 + 0.75 * this.heatSetting) : 0.0;
    const bulbRate = targetBulb > this.bulbGlow ? 0.42 : 0.65;
    this.bulbGlow += (targetBulb - this.bulbGlow) * Math.min(1, dt * bulbRate);

    if (effectiveHeat > 0.04) {
      // Gradually warm up toward target thermal equilibrium
      const targetWarmth = Math.min(1.0, 0.22 + effectiveHeat * 1.15);
      const speedScale = 0.6 + effectiveHeat * 0.7;
      if (this.warmth < targetWarmth) {
        this.warmth = Math.min(targetWarmth, this.warmth + (dt / this.warmupDuration) * speedScale);
      } else {
        this.warmth = Math.max(targetWarmth, this.warmth - dt * 0.045);
      }
    } else {
      // Cool down smoothly back into a solid resting wax dome
      this.warmth = Math.max(0.0, this.warmth - dt * 0.055);
    }

    // Effective thermal drive: smooth S-curve onset during warmup
    const thermalDrive = this.warmth * this.warmth * (3 - 2 * this.warmth);
    const flowEnergy = effectiveHeat > 0.04
      ? (0.45 + 0.85 * effectiveHeat) * thermalDrive
      : 0.0;

    const blobs = this.blobs;
    const n = blobs.length;

    // Compute distribution stats for anti-stagnation thermostat & external light probes
    let sumY = 0;
    let upperMass = 0;
    let lowerMass = 0;
    let weightedX = 0;
    let weightedY = 0;
    let totalWeight = 0;
    let midOcc = 0;

    for (let i = 0; i < n; i++) {
      const b = blobs[i];
      const w = b.r * b.r * b.r;
      sumY += b.y * w;
      totalWeight += w;
      weightedX += b.x * w * (0.4 + 0.6 * b.temp);
      weightedY += b.y * w * (0.4 + 0.6 * b.temp);
      if (b.y > 0.55) upperMass += w;
      if (b.y < 0.28) lowerMass += w;
      if (b.y > 0.24 && b.y < 0.78) {
        midOcc += w * (1.0 - Math.min(1, Math.abs(b.x) * 4.0));
      }
    }
    const upperRatio = upperMass / Math.max(1e-6, totalWeight);
    const lowerRatio = lowerMass / Math.max(1e-6, totalWeight);

    // 2. Thermal update per parcel (True Rayleigh-Benard limit cycle: no mid-bottle fixed point!)
    // Slow drifting thermal hotspot on the bottom heating coil ring so plumes lift off organically
    // from different spots rather than all rising simultaneously in one synchronized block.
    const hotAngle1 = this.time * 0.19;
    const hotAngle2 = -this.time * 0.11 + 2.1;
    const hotX1 = Math.cos(hotAngle1) * 0.095;
    const hotZ1 = Math.sin(hotAngle1) * 0.095;
    const hotX2 = Math.cos(hotAngle2) * 0.075;
    const hotZ2 = Math.sin(hotAngle2) * 0.075;

    for (let i = 0; i < n; i++) {
      const b = blobs[i];
      const rNorm = Math.hypot(b.x, b.z) / Math.max(0.05, glassRadius(b.y));

      // Tightly localized bottom coil heating (strongest for y < 0.16, essentially zero in mid-column!)
      const coilHeight = Math.exp(-Math.pow(Math.max(0, b.y - 0.025) / 0.105, 2.1));
      const dHot1 = Math.hypot(b.x - hotX1, b.z - hotZ1);
      const dHot2 = Math.hypot(b.x - hotX2, b.z - hotZ2);
      const hotspotFocus =
        0.38 +
        0.72 * Math.exp(-dHot1 * dHot1 * 48.0) +
        0.48 * Math.exp(-dHot2 * dHot2 * 56.0);
      // Individual thermal phase cadence so parcels stagger their lift-off cleanly
      const individualCadence = 0.65 + 0.55 * Math.sin(this.time * (0.13 + (i % 7) * 0.024) + b.phase);
      const heatIn =
        coilHeight *
        hotspotFocus *
        Math.max(0.15, individualCadence) *
        (0.14 + 0.24 * effectiveHeat) *
        (0.25 + 0.75 * thermalDrive);

      // Gentle localized top cooling concentrated near the very top under the cap (y > 0.78)
      // so rising blobs glide all the way up, linger peacefully at the crown for ~10-18s, then sink!
      const capCool = Math.pow(Math.max(0, (b.y - 0.78) / 0.22), 1.35) * (0.072 + 0.042 * (0.5 + 0.5 * Math.cos(this.time * 0.14 + b.phase)));

      // Very subtle outer glass radiation cooling near the upper walls
      const wallCool = Math.pow(Math.max(0, rNorm - 0.72) / 0.28, 2.0) * 0.014 * Math.max(0, (b.y - 0.68) / 0.32);

      // Lamp-off / cold-start relaxation (zero during warm operation so NO mid-bottle stall can exist!)
      const offCool = (1.0 - thermalDrive) * 0.14 * (b.temp - 0.05);

      // Anti-stall gentle bistable drift: if a non-pool parcel somehow lingers near neutral buoyancy
      // in the middle of the bottle (0.20 < y < 0.74), nudge its temperature away from neutral
      // toward whichever direction it's already leaning so it commits to rising or sinking!
      let midCommit = 0;
      if (thermalDrive > 0.55 && effectiveHeat > 0.1 && b.role !== 'pool' && b.y > 0.18 && b.y < 0.74) {
        const neutralT = 0.49 + b.buoyBias;
        const deltaN = b.temp - neutralT;
        if (Math.abs(deltaN) < 0.14) {
          const dir = deltaN >= 0 ? 1 : -1;
          midCommit = dir * 0.045;
        }
      }

      // Anti-synchronization thermostat: ensures endless motion while letting blobs linger generously at top
      let thermostat = 0;
      if (thermalDrive > 0.65 && effectiveHeat > 0.12 && b.role !== 'pool') {
        if (lowerRatio > 0.65 && b.y < 0.20 && (i % 3 === Math.floor(this.time * 0.08) % 3)) {
          thermostat += 0.085;
        } else if (upperRatio > 0.68 && b.y > 0.76 && (i % 4 === Math.floor(this.time * 0.07 + 1) % 4)) {
          thermostat -= 0.045;
        }
      }

      // Pool anchor parcels stay mostly as the undulating luminous bottom wax bed
      const poolDamp = b.role === 'pool' ? 0.42 : 1.0;

      const dT = ((heatIn * poolDamp - capCool - wallCool - offCool + midCommit + thermostat) / b.thermalMass) * dt;
      b.temp = Math.max(0.04, Math.min(0.98, b.temp + dT));

      // Subtle thermal expansion: hotter wax expands ~7% in radius (lower density)
      b.r = b.baseR * (0.96 + 0.08 * b.temp);
    }

    // 3. Pairwise viscoelastic forces: soft-core pressure, bounded temperature-gated cohesion
    for (let i = 0; i < n; i++) {
      const a = blobs[i];
      for (let j = i + 1; j < n; j++) {
        const b = blobs[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        const distSq = dx * dx + dy * dy + dz * dz;
        const sumR = a.r + b.r;
        const interactR = sumR * 1.65;

        if (distSq >= interactR * interactR || distSq < 1e-9) continue;

        const dist = Math.sqrt(distSq);
        const nx = dx / dist;
        const ny = dy / dist;
        const nz = dz / dist;

        const invMassA = 1.0 / (a.thermalMass + 0.35);
        const invMassB = 1.0 / (b.thermalMass + 0.35);
        const massNorm = 1.0 / (invMassA + invMassB);

        // Temperature similarity: similar-temp parcels coalesce; hot-vs-cold easily shear & pinch off!
        const tempDiff = Math.abs(a.temp - b.temp);
        const tempSim = Math.max(0, 1.0 - tempDiff * 3.8);

        // A) Soft-core overlap pressure (prevents bumpy grape-bunching while letting blobs merge into silky organic globs)
        const overlapDist = sumR * 0.94;
        if (dist < overlapDist) {
          const pen = (overlapDist - dist) / overlapDist;
          const stiffness = 0.72 + 0.55 * (1.0 - 0.5 * (a.temp + b.temp));
          const fRep = pen * pen * stiffness;
          const fx = nx * fRep * dt;
          const fy = ny * fRep * dt;
          const fz = nz * fRep * dt;
          a.vx -= fx * invMassA * massNorm;
          a.vy -= fy * invMassA * massNorm;
          a.vz -= fz * invMassA * massNorm;
          b.vx += fx * invMassB * massNorm;
          b.vy += fy * invMassB * massNorm;
          b.vz += fz * invMassB * massNorm;
        }

        // B) Gentle surface-tension cohesion (pulls 2-4 similar-temp parcels into big sculpted blobs
        //    without ever overpowering thermal buoyancy or tethering rising plumes to the bottom pool!)
        const involvesPool = a.role === 'pool' || b.role === 'pool';
        if (!involvesPool && dist > sumR * 0.72 && dist < interactR && tempSim > 0.35) {
          const u = (dist - sumR * 0.72) / (interactR - sumR * 0.72);
          const bell = Math.sin(u * Math.PI);
          // Favor horizontal coalescence slightly over vertical locking so rising plumes elongate freely
          const cohStrength = 0.018 * bell * tempSim * (0.35 + 0.65 * thermalDrive);
          const fx = nx * cohStrength * dt;
          const fy = ny * cohStrength * 0.45 * dt;
          const fz = nz * cohStrength * dt;
          a.vx += fx * invMassA * massNorm;
          a.vy += fy * invMassA * massNorm;
          a.vz += fz * invMassA * massNorm;
          b.vx -= fx * invMassB * massNorm;
          b.vy -= fy * invMassB * massNorm;
          b.vz -= fz * invMassB * massNorm;
        }

        // C) Viscous velocity coupling & very subtle thermal conduction when touching
        if (dist < sumR * 1.12) {
          const touch = 1.0 - dist / (sumR * 1.12);
          const viscBlend = touch * (involvesPool ? 0.14 : 0.28) * tempSim * dt;
          const dvx = b.vx - a.vx;
          const dvy = b.vy - a.vy;
          const dvz = b.vz - a.vz;
          a.vx += dvx * viscBlend;
          a.vy += dvy * viscBlend;
          a.vz += dvz * viscBlend;
          b.vx -= dvx * viscBlend;
          b.vy -= dvy * viscBlend;
          b.vz -= dvz * viscBlend;

          // Subtle heat conduction between touching parcels (keeps plumes distinct & desynchronized)
          const cond = (b.temp - a.temp) * touch * 0.008 * dt;
          a.temp += cond / a.thermalMass;
          b.temp -= cond / b.thermalMass;
        }
      }
    }

    // 4. Integrate buoyancy, convection currents, viscous drag, and tapered glass wall boundaries
    for (let i = 0; i < n; i++) {
      const b = blobs[i];
      const R = glassRadius(b.y);
      const rHoriz = Math.hypot(b.x, b.z);
      const rNorm = rHoriz / Math.max(0.05, R);

      // Neutral buoyancy threshold with slight per-blob natural variance
      const neutralT = 0.49 + b.buoyBias;
      const dT = b.temp - neutralT;

      // Nonlinear buoyancy: serene hovering near top/bottom turns, strong authoritative glide in middle
      const buoySign = Math.sign(dT);
      const buoyMag = Math.pow(Math.abs(dT), 1.15);

      // When cold, gravity settles wax firmly onto the bottom coil
      const gravityCold = -0.22 * (1.0 - thermalDrive);
      const roleBuoy = b.role === 'pool' ? 0.22 : 1.0;
      const buoyAccel = buoySign * buoyMag * (0.56 + 0.36 * flowEnergy) * roleBuoy + gravityCold;

      // Pool anchors stay gently seated as the undulating molten bottom bed over the coil
      let poolTether = 0;
      if (b.role === 'pool') {
        const restY = 0.042 + 0.048 * thermalDrive * b.temp + Math.sin(this.time * 0.42 + b.phase) * 0.014 * thermalDrive;
        poolTether = (restY - b.y) * 1.45;
      }

      // Rayleigh-Benard toroidal convection current in surrounding clear liquid:
      // Warm central updraft -> outward turn near top -> cool outer wall downdraft -> inward turn near coil
      const convStrength = 0.042 * flowEnergy;
      const convY = (0.52 - rNorm * rNorm) * convStrength * Math.sin(Math.min(1, Math.max(0, b.y)) * Math.PI);
      const radialTurn = (b.y - 0.5) * 2.0; // -1 at bottom (inward), +1 at top (outward)
      const invRH = rHoriz > 1e-4 ? 1.0 / rHoriz : 0.0;
      const convRad = radialTurn * convStrength * 0.55 * (1.0 - Math.abs(radialTurn) * 0.25);

      // Slow irrational-frequency 3D organic swirl so blobs weave in 3D depth forever
      const t = this.time;
      const swirlX =
        Math.sin(t * b.driftFreq * 1.0 + b.y * 4.2 + b.phase) * 0.015 +
        Math.cos(t * 0.113 + b.z * 5.0) * 0.010;
      const swirlZ =
        Math.cos(t * b.driftFreq * 0.87 + b.y * 3.8 + b.phase * 1.3) * 0.015 +
        Math.sin(t * 0.097 + b.x * 5.0) * 0.010;
      const swirlScale = 0.15 + 0.85 * flowEnergy;

      // Apply accelerations (including gentle phone/pointer tilt)
      b.vx += (convRad * b.x * invRH + swirlX * swirlScale + this.tiltX * 0.14) * dt;
      b.vy += (buoyAccel + convY + poolTether) * dt;
      b.vz += (convRad * b.z * invRH + swirlZ * swirlScale + this.tiltZ * 0.14) * dt;

      // Temperature-dependent viscous fluid drag (cool wax is thicker/sluggish; hot wax flows gracefully)
      const dragCoeff = 2.6 + 2.4 * (1.0 - b.temp) + 1.8 * (1.0 - thermalDrive);
      const damping = Math.exp(-dragCoeff * dt);
      b.vx *= damping;
      b.vy *= damping;
      b.vz *= damping;

      // Clamp maximum speed so motion always feels luxuriously viscous and unhurried
      const speed = Math.hypot(b.vx, b.vy, b.vz);
      const maxSpeed = 0.095 + 0.065 * effectiveHeat;
      if (speed > maxSpeed) {
        const sc = maxSpeed / speed;
        b.vx *= sc;
        b.vy *= sc;
        b.vz *= sc;
      }

      // Integrate position
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;

      // Vertical glass boundaries: bottom heating coil & top underside of metal cap (filled to top!)
      const minY = b.r * 0.56 + 0.008;
      const maxY = 0.992 - b.r * 0.48;
      if (b.y < minY) {
        b.y = minY;
        if (b.vy < 0) b.vy *= -0.12;
      } else if (b.y > maxY) {
        b.y = maxY;
        if (b.vy > 0) b.vy *= -0.15;
      }

      // Tapered conical glass wall containment (smooth sliding along curved inner glass)
      const curR = glassRadius(b.y);
      const maxRadial = Math.max(0.01, curR - b.r * 0.82 - 0.012);
      const distR = Math.hypot(b.x, b.z);
      if (distR > maxRadial) {
        const nx = b.x / distR;
        const nz = b.z / distR;
        b.x = nx * maxRadial;
        b.z = nz * maxRadial;
        const vn = b.vx * nx + b.vz * nz;
        if (vn > 0) {
          b.vx -= nx * vn * 1.15;
          b.vz -= nz * vn * 1.15;
        }
      }

      // Compute organic vertical elongation / pillow flattening:
      // - Fast rising/falling blobs stretch vertically into teardrops (stretch up to ~1.48)
      // - Blobs resting against top meniscus or bottom coil gently flatten into pillows (~0.76)
      const boundaryFlatten =
        Math.exp(-Math.max(0, b.y - minY) / 0.045) * 0.22 +
        Math.exp(-Math.max(0, maxY - b.y) / 0.045) * 0.16;
      const speedStretch = Math.min(0.46, Math.abs(b.vy) * 6.8) * (0.35 + 0.65 * b.temp);
      const targetStretch = Math.max(0.72, Math.min(1.52, 1.0 + speedStretch - boundaryFlatten));
      b.stretch += (targetStretch - b.stretch) * Math.min(1, dt * 3.2);
    }

    // 5. Drift tiny micro-bubbles lazily with convection
    for (let i = 0; i < this.micros.length; i++) {
      const m = this.micros[i];
      const R = glassRadius(m.y);
      const rNorm = Math.hypot(m.x, m.z) / Math.max(0.05, R);
      const dir = rNorm < 0.62 ? 1.0 : -0.75;
      m.y += dir * m.speed * (0.12 + 0.88 * flowEnergy) * dt;
      const ang = this.time * 0.15 + m.phase;
      m.x += Math.cos(ang) * 0.008 * flowEnergy * dt;
      m.z += Math.sin(ang) * 0.008 * flowEnergy * dt;

      if (m.y > 0.93) {
        m.y = 0.06;
        const rr = Math.sqrt(Math.abs(Math.sin(m.phase * 13.7 + this.time))) * glassRadius(0.06) * 0.6;
        m.x = Math.cos(ang) * rr;
        m.z = Math.sin(ang) * rr;
      } else if (m.y < 0.05) {
        m.y = 0.91;
      }
      const maxMR = glassRadius(m.y) * 0.88;
      const curMR = Math.hypot(m.x, m.z);
      if (curMR > maxMR) {
        m.x *= maxMR / curMR;
        m.z *= maxMR / curMR;
      }
    }

    // 6. Smoothly update real-time external light probes (used to cast living light into the room)
    const invW = 1.0 / Math.max(1e-6, totalWeight);
    const lp = this.lightProbes;
    const smooth = Math.min(1, dt * 2.8);
    lp.centerX += (weightedX * invW - lp.centerX) * smooth;
    lp.centerY += (weightedY * invW - lp.centerY) * smooth;
    lp.upperActivity += (Math.min(1, upperRatio * 2.2) - lp.upperActivity) * smooth;
    lp.lowerDensity += (Math.min(1, lowerRatio * 1.4) - lp.lowerDensity) * smooth;
    lp.midOcclusion += (Math.min(1, midOcc * invW * 2.8) - lp.midOcclusion) * smooth;
    lp.shimmer = Math.sin(this.time * 0.7) * 0.5 + Math.cos(this.time * 1.13) * 0.5;
  }

  _syncUniformBuffers() {
    for (let i = 0; i < MAX_BLOBS; i++) {
      const b = this.blobs[i];
      const o = i * 4;
      this.blobPosRad[o + 0] = b.x;
      this.blobPosRad[o + 1] = b.y;
      this.blobPosRad[o + 2] = b.z;
      this.blobPosRad[o + 3] = b.r;

      this.blobMeta[o + 0] = b.temp;
      this.blobMeta[o + 1] = b.stretch;
      this.blobMeta[o + 2] = Math.max(-0.25, Math.min(0.25, b.vx * 2.4));
      this.blobMeta[o + 3] = Math.max(-0.25, Math.min(0.25, b.vz * 2.4));
    }
  }
}
