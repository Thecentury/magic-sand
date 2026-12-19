// High-Craft WebGL 3D Raymarched Lava Lamp & Atmospheric Cast-Light Renderer
// Renders:
// - Dark moody room back wall & matte desk surface with live wax-modulated cast light,
//   hourglass cap/base light-cone occlusion, soft moving caustics, and tabletop reflection pool
// - Iconic 1963 Astro spun-metal hourglass base & tapered cap with anisotropic brushed finish
//   and real-time bounced light from the glowing glass vessel
// - Refracting borosilicate tapered glass vessel with Fresnel rim reflections, wall thickness
//   internal sheen, curved studio highlights, and top liquid-air meniscus
// - 3D smooth-min raymarched viscoelastic paraffin wax with multi-sample subsurface scattering,
//   temperature-driven chromatic ramp, bottom heating-coil illumination, and liquid depth veiling
// - Volumetric atmospheric bloom, ACES Filmic tone mapping, and IGN dithering for zero banding
// - Adaptive resolution scaling to sustain silky 60fps across desktop and mobile GPUs

import { MAX_BLOBS, glassRadius } from './simulation.js';

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 vUv;

uniform vec2 uResolution;
uniform float uTime;
uniform float uWarmth;
uniform float uBulbGlow;
uniform float uGlowIntensity;
uniform vec2 uTilt;

// Palette uniforms
uniform vec3 uWaxCool;
uniform vec3 uWaxMid;
uniform vec3 uWaxHot;
uniform vec3 uLiquidBottom;
uniform vec3 uLiquidTop;
uniform vec3 uBulbColor;
uniform vec3 uCastColor;
uniform vec3 uCastSecondary;
uniform vec3 uMetalBase;
uniform vec3 uMetalSpec;
uniform float uMetalRoughness;

// Live external light probe summary:
// uLightProbeA = (centerX, centerY, upperActivity, lowerDensity)
// uLightProbeB = (midOcclusion, shimmer, camZ, camY)
uniform vec4 uLightProbeA;
uniform vec4 uLightProbeB;

// 3D viscoelastic wax parcels
const int NUM_BLOBS = ${MAX_BLOBS};
uniform vec4 uBlobPosRad[NUM_BLOBS];
uniform vec4 uBlobMeta[NUM_BLOBS]; // (temp, stretchY, shearX, shearZ)

// ---------------------------------------------------------------------------
// Utility & Noise
// ---------------------------------------------------------------------------
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// Interleaved Gradient Noise for band-free dark room gradients
float ign(vec2 fragCoord) {
  vec3 magic = vec3(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(fragCoord, magic.xy)));
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm2(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * valueNoise(p);
    p = p * 2.07 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}

// Polynomial smooth-min returning vec2(minDist, blendFactor)
vec2 sminBlend(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  float m = h * h * 0.5;
  float s = m * k * 0.5;
  return (a < b) ? vec2(a - s, m) : vec2(b - s, 1.0 - m);
}

// ACES Filmic Tone Mapping
vec3 acesFilm(vec3 x) {
  float a = 2.51;
  float b = 0.03;
  float c = 2.43;
  float d = 0.59;
  float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

// ---------------------------------------------------------------------------
// Exact Astro Lamp Geometry Profiles (Mirrored with simulation.js)
// ---------------------------------------------------------------------------
float glassRadius(float y) {
  float yc = clamp(y, 0.0, 1.0);
  float lin = 0.288 - 0.156 * yc;
  float collarTuck = 0.048 * exp(-yc * 14.0);
  float belly = 0.024 * exp(-pow((yc - 0.17) / 0.14, 2.0));
  return lin - collarTuck + belly;
}

// Hourglass spun metal base: y in [-0.52, 0.005]
float metalBaseRadius(float y) {
  float waistY = -0.225;
  float rWaist = 0.152;
  // Lower cone flares from waist down to foot (-0.52 -> 0.288)
  float lowerSlope = (0.288 - rWaist) / (waistY - (-0.52));
  // Upper cup flares from waist up to glass collar (0.0 -> 0.248)
  float upperSlope = (0.248 - rWaist) / (0.0 - waistY);

  float dLower = max(0.0, waistY - y) * lowerSlope;
  float dUpper = max(0.0, y - waistY) * upperSlope;
  // Smooth hyperbolic fillet at waist for realistic spun metal curve
  float r = rWaist + sqrt(dLower * dLower + dUpper * dUpper + 0.00045) - 0.015;
  // Subtle rounded bevel at bottom foot
  float footT = smoothstep(-0.52, -0.502, y);
  r -= (1.0 - footT) * 0.007;
  // Crisp collar seat rim at y = 0.0
  float rimT = smoothstep(-0.02, 0.004, y);
  r += rimT * 0.003;
  return r;
}

// Tapered spun metal cap: y in [0.992, 1.245]
float metalCapRadius(float y) {
  float t = clamp((y - 0.992) / (1.245 - 0.992), 0.0, 1.0);
  float r = mix(0.1365, 0.088, t);
  // Subtle bevel at top crown
  float crownBevel = smoothstep(0.90, 1.0, t);
  r -= crownBevel * crownBevel * 0.010;
  return r;
}

// Signed distance to spun metal base (exact outside, smooth bevels)
float sdMetalBase(vec3 p) {
  float r = length(p.xz);
  float prof = metalBaseRadius(p.y);
  float dRad = (r - prof) * 0.88;
  float dTop = p.y - 0.005;
  float dBot = -0.52 - p.y;
  float dVert = max(dTop, dBot);
  return max(dRad, dVert);
}

// Signed distance to spun metal cap
float sdMetalCap(vec3 p) {
  float r = length(p.xz);
  float prof = metalCapRadius(p.y);
  float dRad = (r - prof) * 0.92;
  float dTop = p.y - 1.245;
  float dBot = 0.992 - p.y;
  return max(dRad, max(dTop, dBot));
}

// Signed distance to outer glass vessel
float sdGlassOuter(vec3 p) {
  float r = length(p.xz);
  float prof = glassRadius(p.y);
  float dRad = (r - prof) * 0.94;
  float dTop = p.y - 1.002;
  float dBot = -0.002 - p.y;
  return max(dRad, max(dTop, dBot));
}

// Ray-cylinder intersection (infinite Y cylinder capped by [yMin, yMax])
vec2 intersectCappedCylinder(vec3 ro, vec3 rd, float rad, float yMin, float yMax) {
  float a = dot(rd.xz, rd.xz);
  float b = dot(ro.xz, rd.xz);
  float c = dot(ro.xz, ro.xz) - rad * rad;
  float h = b * b - a * c;
  if (h < 0.0) return vec2(-1.0);
  h = sqrt(h);
  float t0 = (-b - h) / max(a, 1e-6);
  float t1 = (-b + h) / max(a, 1e-6);

  // Intersect with Y slab
  if (abs(rd.y) > 1e-6) {
    float ty0 = (yMin - ro.y) / rd.y;
    float ty1 = (yMax - ro.y) / rd.y;
    float tMinY = min(ty0, ty1);
    float tMaxY = max(ty0, ty1);
    t0 = max(t0, tMinY);
    t1 = min(t1, tMaxY);
  } else {
    if (ro.y < yMin || ro.y > yMax) return vec2(-1.0);
  }
  if (t1 < max(t0, 0.0)) return vec2(-1.0);
  return vec2(max(t0, 0.0), t1);
}

// ---------------------------------------------------------------------------
// 3D Smooth-Min Viscoelastic Wax Field
// Returns vec2(signedDistance, blendedTemperature)
// ---------------------------------------------------------------------------
vec2 mapWax(vec3 p) {
  // Subtle organic molten ripple so even individual drops feel liquid & alive
  float ripple = (
    sin(p.x * 11.0 + uTime * 0.45) *
    cos(p.y * 9.0 - uTime * 0.36) *
    sin(p.z * 11.0 + uTime * 0.40)
  ) * 0.0018 * (0.25 + 0.75 * uWarmth);

  // Start with a thin molten base puddle hugging the bottom heating coil
  float coilR = glassRadius(0.025) * 0.80;
  vec3 qPool = p - vec3(0.0, 0.014, 0.0);
  qPool.y *= 3.8;
  float dPool = (length(vec3(qPool.x, qPool.y, qPool.z)) - coilR * 0.88) * 0.28;
  float d = dPool;
  float tempAcc = 0.25 + 0.55 * uBulbGlow;

  // Smooth blending radius: silky voluptuous rounded blobs & smooth pinching necks
  float kSmooth = mix(0.068, 0.102, uWarmth);

  for (int i = 0; i < NUM_BLOBS; i++) {
    vec4 br = uBlobPosRad[i];
    vec4 bm = uBlobMeta[i];

    vec3 q = p - br.xyz;
    float stretch = bm.y;
    // Slight velocity-aligned shear tilt for natural trailing tails
    q.x -= q.y * bm.z;
    q.z -= q.y * bm.w;
    // Volume-preserving ellipsoidal scaling: stretch Y by s, compress XZ by 1/sqrt(s)
    float invS = 1.0 / max(0.65, stretch);
    float xzS = sqrt(stretch);
    vec3 qs = vec3(q.x * xzS, q.y * invS, q.z * xzS);
    // Slight teardrop asymmetry (slightly wider top when rising, narrower tail)
    float dBlob = (length(qs) - br.w) * min(invS, 1.0 / xzS);

    vec2 res = sminBlend(d, dBlob, kSmooth);
    d = res.x;
    tempAcc = mix(tempAcc, bm.x, res.y);
  }

  // Softly clip wax inside the inner glass surface so it hugs the wall naturally
  float innerWall = length(p.xz) - (glassRadius(p.y) - 0.008);
  d = max(d + ripple, innerWall);
  // Keep wax below liquid meniscus and above bottle floor
  d = max(d, 0.006 - p.y);
  d = max(d, p.y - 0.948);

  return vec2(d, clamp(tempAcc, 0.0, 1.0));
}

vec3 calcWaxNormal(vec3 p) {
  vec2 e = vec2(0.0028, 0.0);
  return normalize(vec3(
    mapWax(p + e.xyy).x - mapWax(p - e.xyy).x,
    mapWax(p + e.yxy).x - mapWax(p - e.yxy).x,
    mapWax(p + e.yyx).x - mapWax(p - e.yyx).x
  ));
}

vec3 calcGlassNormal(vec3 p) {
  vec2 e = vec2(0.002, 0.0);
  return normalize(vec3(
    sdGlassOuter(p + e.xyy) - sdGlassOuter(p - e.xyy),
    sdGlassOuter(p + e.yxy) - sdGlassOuter(p - e.yxy),
    sdGlassOuter(p + e.yyx) - sdGlassOuter(p - e.yyx)
  ));
}

vec3 calcBaseNormal(vec3 p) {
  vec2 e = vec2(0.002, 0.0);
  return normalize(vec3(
    sdMetalBase(p + e.xyy) - sdMetalBase(p - e.xyy),
    sdMetalBase(p + e.yxy) - sdMetalBase(p - e.yxy),
    sdMetalBase(p + e.yyx) - sdMetalBase(p - e.yyx)
  ));
}

vec3 calcCapNormal(vec3 p) {
  vec2 e = vec2(0.002, 0.0);
  return normalize(vec3(
    sdMetalCap(p + e.xyy) - sdMetalCap(p - e.xyy),
    sdMetalCap(p + e.yxy) - sdMetalCap(p - e.yxy),
    sdMetalCap(p + e.yyx) - sdMetalCap(p - e.yyx)
  ));
}

// ---------------------------------------------------------------------------
// Wax Color Ramp & Subsurface Scattering Shading
// ---------------------------------------------------------------------------
vec3 waxColorFromTemp(float t) {
  vec3 c1 = mix(uWaxCool, uWaxMid, smoothstep(0.15, 0.62, t));
  return mix(c1, uWaxHot, smoothstep(0.55, 0.98, t));
}

vec3 shadeWax(vec3 p, vec3 N, vec3 rd, float temp, float bulbPower) {
  vec3 bulbPos = vec3(0.0, 0.012, 0.0);
  vec3 toBulb = bulbPos - p;
  float bulbDist = length(toBulb);
  vec3 L = toBulb / max(bulbDist, 1e-4);

  // Smoothly bounded inverse-square falloff from bottom bulb (prevents whiteout while keeping intense under-glow)
  float bulbAtten = 1.0 / (0.48 + bulbDist * bulbDist * 2.6);

  // Multi-sample Subsurface Scattering (SSS):
  // 1) Forward thickness along view ray (thin pinched necks & edges glow warmly!)
  float tView1 = max(0.0, -mapWax(p + rd * 0.024).x);
  float tView2 = max(0.0, -mapWax(p + rd * 0.060).x);
  float viewThickness = (tView1 + tView2 * 1.45) * 14.0;
  float thinGlow = exp(-viewThickness * 1.45);

  // 2) Light-path translucency toward the bottom incandescent bulb
  float dLight1 = mapWax(p + L * 0.035).x;
  float dLight2 = mapWax(p + L * 0.082).x;
  float lightOcc = clamp((-dLight1 - dLight2 * 0.85) * 11.0, 0.0, 1.0);
  float bulbTrans = exp(-lightOcc * 2.3);

  // Diffuse wrap lighting from the bottom bulb (illuminates the curved undersides!)
  float ndl = dot(N, L);
  float wrapDiff = clamp((ndl + 0.32) / 1.32, 0.0, 1.0);
  float underside = smoothstep(-0.25, 0.78, ndl);

  // Rich chromatic paraffin ramp: deep saturated body on top/thick cores, glowing molten undersides
  float heatVisual = clamp(temp * 0.52 + (1.0 - p.y) * 0.36 * bulbPower + thinGlow * 0.18, 0.0, 1.0);
  vec3 bodyColor = mix(uWaxCool, uWaxMid, smoothstep(0.16, 0.70, heatVisual));
  vec3 hotColor = mix(uWaxMid, uWaxHot, smoothstep(0.38, 1.0, heatVisual * 0.78 + underside * 0.48));

  // Deep dark velvety shadowed crown (lamp bulb underneath is the true hero light source!)
  vec3 ambientWax = uWaxCool * (0.07 + 0.14 * bulbPower) + uLiquidTop * 0.05;

  // Direct bulb-lit underside
  vec3 directLit = bodyColor * wrapDiff * bulbAtten * bulbPower * 1.05;

  // Subsurface glowing core concentrated on thin necks, undersides, and bottom coil proximity
  float coilProximity = exp(-p.y * 4.2);
  float sssFactor = (0.14 + 0.86 * thinGlow) * (0.20 + 0.80 * bulbTrans) * bulbAtten * bulbPower;
  vec3 sssLit = hotColor * sssFactor * (0.68 + 0.52 * coilProximity);

  // Velvety satin paraffin highlight & warm backlit Fresnel rim
  vec3 H = normalize(L - rd);
  float spec = pow(max(dot(N, H), 0.0), 18.0) * 0.16 * bulbAtten * bulbPower;
  float fresnel = pow(1.0 - max(dot(N, -rd), 0.0), 3.2);
  vec3 rimGlow = mix(uWaxMid, uWaxHot, 0.45 + 0.35 * underside) * fresnel * (0.10 + 0.42 * bulbAtten * bulbPower);

  // Very subtle dark-room top fill so cold wax stays faintly readable without washing out contrast
  vec3 topLightDir = normalize(vec3(-0.45, 0.72, 0.55));
  float topDiff = max(dot(N, topLightDir), 0.0);
  vec3 coldStudio = mix(uWaxCool, vec3(0.28, 0.26, 0.34), 0.15) * topDiff * 0.05;

  return ambientWax + directLit + sssLit + uBulbColor * spec + rimGlow + coldStudio;
}

// ---------------------------------------------------------------------------
// Spun Brushed Metal Shading (Base & Cap)
// ---------------------------------------------------------------------------
vec3 shadeMetal(vec3 p, vec3 N, vec3 rd, float bulbPower, bool isCap) {
  vec3 V = -rd;
  // Smooth micro-brushed lathe sheen (aliasing-free!)
  float azM = atan(p.z, p.x);
  float microBrush = (valueNoise(vec2(p.y * 140.0, azM * 2.5)) - 0.5) * 0.028;
  vec3 Nb = normalize(N + vec3(0.0, microBrush, 0.0));

  float ndv = max(dot(Nb, V), 0.0);
  float fresnel = mix(0.16, 0.90, pow(1.0 - ndv, 3.6));

  // Dim dark-room environment reflection (subdued so the lamp itself is the primary light source)
  vec3 R = reflect(rd, Nb);
  float envAz = atan(R.z, R.x); // Front is +1.57, left is ~2.3, right is ~0.8
  float envStripL = exp(-pow((envAz - 2.25) * 2.8, 2.0));
  float envStripR = exp(-pow((envAz - 0.82) * 3.2, 2.0)) * 0.55;
  float envVert = smoothstep(-0.6, 0.75, R.y);
  vec3 envColor = mix(vec3(0.008, 0.009, 0.013), vec3(0.075, 0.080, 0.105), envVert);
  envColor += vec3(0.18, 0.19, 0.23) * envStripL + vec3(0.09, 0.10, 0.13) * envStripR;

  // Subdued dim-room specular glints
  vec3 L1 = normalize(vec3(-0.72, 0.42, 0.65));
  vec3 L2 = normalize(vec3(0.76, 0.25, 0.52));
  float shininess = mix(50.0, 18.0, uMetalRoughness);
  float s1 = pow(max(dot(Nb, normalize(L1 + V)), 0.0), shininess) * 0.24;
  float s2 = pow(max(dot(Nb, normalize(L2 + V)), 0.0), shininess * 0.7) * 0.11;

  // Real-time bounced light from the glowing glass bottle onto the metal hardware (hero illumination!)
  vec3 bounceGlow = vec3(0.0);
  if (!isCap) {
    // Upper collar cup catches rich warm downward reflection from glass & glowing wax
    float collarZone = smoothstep(-0.24, 0.005, p.y);
    float upFacing = smoothstep(-0.15, 0.75, Nb.y);
    bounceGlow += mix(uCastColor, uBulbColor, 0.34) * collarZone * (0.24 + 0.95 * upFacing) * bulbPower * 1.05;
    // Lower cone picks up warm bounce light reflected back from the lit tabletop!
    float lowerZone = smoothstep(-0.18, -0.52, p.y);
    bounceGlow += uCastColor * lowerZone * 0.32 * bulbPower;
    // Crisp dark crevice ambient occlusion right where base rests on the tabletop
    float tableAO = smoothstep(-0.52, -0.45, p.y);
    envColor *= (0.28 + 0.72 * tableAO);
  } else {
    // Cap bottom rim catches soft colored glow from the upper liquid & rising blobs!
    float rimZone = smoothstep(1.13, 0.992, p.y);
    float upperBoost = 0.42 + 0.58 * uLightProbeA.z;
    bounceGlow += mix(uCastSecondary, uCastColor, 0.56) * rimZone * upperBoost * bulbPower * 0.75;
    float crownRim = smoothstep(1.21, 1.245, p.y);
    envColor += vec3(0.025) * crownRim;
  }

  // Rim highlight from the backlit wall glow behind the lamp
  float backRim = pow(1.0 - ndv, 3.0) * (0.40 + 0.60 * smoothstep(-0.5, 0.9, p.y));
  vec3 wallRim = mix(uCastSecondary, uCastColor, 0.58) * backRim * bulbPower * 0.52;

  vec3 metalCol = uMetalBase * (envColor * 0.90 + 0.006) + uMetalSpec * (s1 + s2) * fresnel;
  metalCol += uMetalSpec * bounceGlow * 0.68 + wallRim;
  return metalCol;
}

// ---------------------------------------------------------------------------
// Room Backdrop: Back Wall + Matte Tabletop with Dynamic Cast Light Outside Bulb
// ---------------------------------------------------------------------------
vec3 renderRoom(vec3 ro, vec3 rd, float bulbPower, out float hitDist) {
  // Back wall at z = -1.35, tabletop plane at y = -0.52
  float tWall = (-1.35 - ro.z) / rd.z;
  float tTable = (-0.52 - ro.y) / rd.y;

  bool hitTable = (tTable > 0.0) && (ro.y > -0.52) && (tTable < tWall || tWall < 0.0);
  hitDist = hitTable ? tTable : max(tWall, 10.0);

  // Truly dark ambient room so the lava lamp is the proper primary light source
  vec3 roomDark = vec3(0.0012, 0.0014, 0.0022);

  if (hitTable) {
    vec3 p = ro + rd * tTable;
    float rBase = length(p.xz);

    // Subtle matte dark walnut/slate tabletop grain
    float grain = fbm2(vec2(p.x * 5.0, p.z * 16.0)) * 0.09 + fbm2(p.xz * 24.0) * 0.03;
    vec3 tableAlbedo = vec3(0.068, 0.062, 0.070) * (0.86 + grain * 2.2);

    // Light emitted from the glowing glass body above onto tabletop
    vec3 lightPosLow = vec3(uLightProbeA.x * 0.35, 0.22, 0.0);
    vec3 lightPosMid = vec3(uLightProbeA.x * 0.65, 0.58, 0.0);
    vec3 toL1 = lightPosLow - p;
    vec3 toL2 = lightPosMid - p;
    float d1 = length(toL1);
    float d2 = length(toL2);

    // Realistic contact & cast shadow directly beneath the opaque metal hourglass base
    float contactShadow = smoothstep(0.255, 0.325, rBase);
    float baseUmbra = smoothstep(0.27, 0.54, rBase);
    float shadowMask = contactShadow * (0.20 + 0.80 * baseUmbra);

    // Vivid colored radial light pool cast outward across the dark desk surface!
    float ndl1 = max(toL1.y / max(d1, 1e-4), 0.0);
    float ndl2 = max(toL2.y / max(d2, 1e-4), 0.0);
    float pool1 = (ndl1 / (0.16 + d1 * d1 * 1.25)) * shadowMask;
    float pool2 = (ndl2 / (0.28 + d2 * d2 * 1.05)) * (0.48 + 0.52 * uLightProbeA.z) * contactShadow;

    float pulse = 0.92 + 0.14 * uLightProbeA.z + 0.04 * uLightProbeB.y;
    vec3 diffuseCast =
      mix(uCastColor, uBulbColor, 0.24) * pool1 * 2.45 * pulse +
      mix(uCastSecondary, uCastColor, 0.58) * pool2 * 1.15;

    // Soft glossy reflection pool on tabletop in front of and around the lamp!
    vec3 N = vec3(0.0, 1.0, 0.0);
    vec3 H1 = normalize(normalize(toL1) - rd);
    float tableSpec = pow(max(dot(N, H1), 0.0), 15.0) * (1.0 / (0.26 + d1 * d1 * 1.05)) * shadowMask;
    vec3 specCast = mix(uCastColor, uBulbColor, 0.32) * tableSpec * 0.48;

    float tableFade = exp(-max(0.0, rBase - 0.22) * 0.72);
    float footAO = smoothstep(0.265, 0.36, rBase);

    vec3 col = roomDark * (0.35 + 0.65 * footAO);
    col += (tableAlbedo * (0.02 + diffuseCast * 2.65) + specCast * 0.68) * bulbPower * tableFade;
    col += tableAlbedo * 0.022 * footAO * tableFade;
    return col;
  }

  // Back wall hit
  vec3 pw = ro + rd * max(tWall, 0.0);

  // Subtle matte plaster micro-texture on the room wall
  float wallGrain = fbm2(pw.xy * 4.2) * 0.06 + valueNoise(pw.xy * 26.0) * 0.022;
  vec3 wallAlbedo = vec3(0.095, 0.092, 0.105) * (0.90 + wallGrain * 1.8);

  // Hourglass light cone cast onto the back wall (metal base & cap gently shadow top/bottom)
  float xAbs = abs(pw.x);
  float baseBlock = 1.0 - 0.72 * smoothstep(0.16, -0.56, pw.y) * exp(-xAbs * xAbs * 1.25);
  float capBlock = 1.0 - 0.56 * smoothstep(1.02, 1.72, pw.y) * exp(-xAbs * xAbs * 1.5);
  float silhouetteCone = baseBlock * capBlock;

  // Concentrated, dramatic lamp-driven light pool fading rapidly into deep dark-room edges!
  vec2 lampCoreLow = vec2(uLightProbeA.x * 0.35, 0.22);
  vec2 lampCoreHigh = vec2(uLightProbeA.x * 0.60, 0.72);
  float distLow = length((pw.xy - lampCoreLow) * vec2(0.92, 0.98));
  float distHigh = length((pw.xy - lampCoreHigh) * vec2(0.96, 0.94));

  float washLow = exp(-distLow * 2.05) * 1.05 + 0.16 / (0.42 + distLow * distLow * 2.8);
  float washHigh = exp(-distHigh * 2.15) * 0.72;

  // Live dynamic wax-projected caustics & soft drifting shadow/glow bands on the back wall!
  float waxCaustic = 0.0;
  float waxShadow = 0.0;
  for (int i = 0; i < NUM_BLOBS; i++) {
    vec4 br = uBlobPosRad[i];
    vec4 bm = uBlobMeta[i];
    vec2 proj = vec2(br.x * 3.1, br.y * 1.20 - 0.06);
    vec2 dW = (pw.xy - proj) * vec2(0.88, 0.96);
    float rW = br.w * 4.2 + 0.16;
    float wInfluence = exp(-dot(dW, dW) / (rW * rW));
    waxCaustic += wInfluence * bm.x * br.w * 2.3;
    waxShadow += wInfluence * (1.0 - bm.x) * br.w * 1.6;
  }
  float causticMod = clamp(1.0 + waxCaustic * 0.42 - waxShadow * 0.28, 0.52, 1.58);

  // Rich saturated color wash fading cleanly into velvet darkness away from the lamp
  vec3 wallGlow =
    mix(uCastColor, uBulbColor, 0.14) * washLow * 0.92 +
    mix(uCastSecondary, uCastColor, 0.44 + 0.34 * uLightProbeA.z) * washHigh * (0.48 + 0.44 * uLightProbeA.z);

  float wideDist = length((pw.xy - vec2(0.0, 0.38)) * vec2(0.74, 0.78));
  vec3 wideSpill = mix(uCastSecondary, uCastColor, 0.34) * exp(-wideDist * 1.85) * 0.09;

  vec3 col = roomDark + wallAlbedo * 0.008;
  col += (wallGlow * silhouetteCone * causticMod + wideSpill) * wallAlbedo * 3.25 * bulbPower;
  return col;
}

// ---------------------------------------------------------------------------
// Glass Bottle + Internal Liquid + Raymarched 3D Wax + Meniscus + Micro-Sparkles
// ---------------------------------------------------------------------------
bool traceGlassVessel(vec3 ro, vec3 rd, float bulbPower, vec3 bgCol, out vec3 glassCol, out float outT) {
  vec2 bounds = intersectCappedCylinder(ro, rd, 0.305, -0.005, 1.005);
  if (bounds.x < 0.0) return false;

  // 1. March to exact front outer glass surface
  float t = bounds.x;
  bool hitFront = false;
  for (int i = 0; i < 24; i++) {
    vec3 p = ro + rd * t;
    float d = sdGlassOuter(p);
    if (d < 0.0008) {
      hitFront = true;
      break;
    }
    t += max(d * 0.85, 0.002);
    if (t > bounds.y) break;
  }
  if (!hitFront) return false;

  float tFront = t;
  vec3 pFront = ro + rd * tFront;
  vec3 nFront = calcGlassNormal(pFront);
  outT = tFront;

  // 2. Compute gentle Snell refraction entering the curved liquid-filled borosilicate glass
  vec3 rdIn = normalize(mix(rd, refract(rd, nFront, 1.0 / 1.33), 0.42));

  // Find exit distance through the glass bottle (tExit)
  vec2 exitBounds = intersectCappedCylinder(pFront + rdIn * 0.004, rdIn, 0.305, -0.005, 1.005);
  float maxChord = max(0.02, exitBounds.y);
  // Refine exact back wall intersection
  float tBack = maxChord;
  for (int i = 0; i < 12; i++) {
    vec3 pb = pFront + rdIn * tBack;
    float db = sdGlassOuter(pb);
    tBack -= db * 0.85;
    tBack = clamp(tBack, 0.01, maxChord);
  }
  vec3 pBack = pFront + rdIn * tBack;
  vec3 nBack = calcGlassNormal(pBack);

  // 3. Raymarch the interior liquid & 3D smooth-min wax
  float s = 0.005;
  bool hitWax = false;
  vec3 waxP = pFront;
  float waxTemp = 0.0;

  // Also accumulate smooth volumetric bulb glow & micro-sparkles along the liquid ray
  vec3 liquidScatter = vec3(0.0);
  float opticalDepth = 0.0;

  for (int i = 0; i < 42; i++) {
    if (s >= tBack - 0.004) break;
    vec3 p = pFront + rdIn * s;

    // Only query wax inside liquid height
    float dWax = 0.06;
    if (p.y > 0.002 && p.y < 0.955) {
      vec2 w = mapWax(p);
      dWax = w.x;
      if (dWax < 0.0014) {
        hitWax = true;
        waxP = p;
        waxTemp = w.y;
        break;
      }
    }

    float stepLen = clamp(dWax * 0.72, 0.007, 0.036);
    if (s + stepLen > tBack) stepLen = max(0.001, tBack - s);

    // Volumetric liquid scattering from bottom bulb (rich jewel-toned, never chalky white!)
    float yNorm = clamp(p.y, 0.0, 1.0);
    float rDist = length(p - vec3(0.0, 0.01, 0.0));
    float bulbField = 1.0 / (0.36 + rDist * rDist * 3.2);
    vec3 liqTint = mix(uLiquidBottom, uLiquidTop, pow(yNorm, 0.68));

    // Tiny subtle convection sparkles suspended inside the illuminated liquid
    float sparkle = 0.0;
    if (yNorm > 0.05 && yNorm < 0.94) {
      vec3 spGrid = p * 34.0 + vec3(0.0, -uTime * 0.85 * (0.2 + 0.8 * uWarmth), 0.0);
      vec3 spCell = floor(spGrid);
      vec3 spFrac = fract(spGrid) - 0.5;
      float spRand = hash12(spCell.xy + spCell.z * 19.3);
      if (spRand > 0.968) {
        float dSp = length(spFrac);
        sparkle = smoothstep(0.14, 0.02, dSp) * 0.38 * bulbField * bulbPower;
      }
    }

    // Air pocket above liquid meniscus (y > 0.955) is much clearer & dimmer
    float inLiquid = smoothstep(0.965, 0.948, p.y);
    // Keep water crystal-clear and transparent (very light scattering so wax pops sharply!)
    vec3 sampleEmit = (liqTint * (0.09 + 0.38 * bulbField) + uBulbColor * bulbField * 0.11 * exp(-yNorm * 4.5) + uBulbColor * sparkle) * bulbPower * inLiquid;
    liquidScatter += sampleEmit * stepLen * 0.72;
    opticalDepth += stepLen * (0.58 + 0.42 * (1.0 - yNorm)) * inLiquid;

    s += stepLen;
  }

  // 4. Composite interior result: either shaded 3D wax or crystal-clear translucent liquid
  vec3 interiorCol = vec3(0.0);

  // Subtle incandescent heating coil ring glow at the bottom floor (visible when wax shifts)
  float coilGlow = 0.0;
  if (rdIn.y < -0.02 || pBack.y < 0.14) {
    float tCoil = (0.016 - pFront.y) / min(rdIn.y, -0.001);
    if (tCoil > 0.0 && tCoil < tBack) {
      vec3 pc = pFront + rdIn * tCoil;
      float rCoil = abs(length(pc.xz) - 0.135);
      coilGlow = exp(-rCoil * rCoil * 950.0) * 0.95 * bulbPower;
    }
  }

  if (hitWax) {
    vec3 N = calcWaxNormal(waxP);
    vec3 shadedWax = shadeWax(waxP, N, rdIn, waxTemp, bulbPower);
    // High-clarity liquid transmission in front of wax (crisp contrast, minimal milky fog!)
    float transmit = exp(-opticalDepth * 0.52);
    vec3 liqVeil = mix(uLiquidBottom, uLiquidTop, clamp(waxP.y, 0.0, 1.0));
    interiorCol = shadedWax * transmit + liquidScatter * 0.24 + liqVeil * (1.0 - transmit) * 0.14 * bulbPower;
  } else {
    // Ray passed cleanly through clear liquid -> high-transparency refraction of dark room + subtle jewel tint
    float transmit = exp(-opticalDepth * 0.62);
    vec3 liqGlowBase = mix(uLiquidBottom, uLiquidTop, clamp(0.5 * (pFront.y + pBack.y), 0.0, 1.0));
    // Tinted glass absorption of background (real transparent colored water!)
    vec3 waterFilter = mix(vec3(1.0), normalize(liqGlowBase + vec3(0.18)) * 1.15, (1.0 - transmit) * 0.55);
    float bottomBeam = exp(-pow(max(0.0, pFront.y) / 0.17, 1.75)) * bulbPower;
    interiorCol =
      bgCol * waterFilter * transmit * 0.88 +
      liquidScatter * 0.68 +
      liqGlowBase * (0.06 + 0.28 * bulbPower) * (1.0 - transmit) +
      uBulbColor * (bottomBeam * 0.28 + coilGlow);
  }

  // 5. Realistic Liquid-Air Meniscus near the top under the cap (y ~ 0.955)
  float meniscusDist = abs(pFront.y - 0.955 + (1.0 - abs(nFront.z)) * 0.008);
  float meniscusLine = exp(-meniscusDist * meniscusDist * 28000.0);
  float airGap = smoothstep(0.953, 0.962, pFront.y);
  interiorCol = mix(interiorCol, interiorCol * 0.42 + uLiquidTop * 0.06 * bulbPower, airGap * 0.65);
  interiorCol += mix(uCastColor, uBulbColor, 0.42) * meniscusLine * (0.14 + 0.52 * bulbPower);

  // 6. Borosilicate Glass Vessel Optics: Fresnel, Internal Wall Thickness, Curved Shoulder Speculars
  vec3 V = -rd;
  float ndv = max(dot(nFront, V), 0.0);
  float fresnel = pow(1.0 - ndv, 4.2);

  // Internal glass thickness luminous edge rim (curved borosilicate catches internal glow!)
  float edgeThickness = pow(1.0 - ndv, 2.8) * smoothstep(0.0, 0.06, pFront.y) * smoothstep(1.0, 0.93, pFront.y);
  vec3 internalRim = mix(uLiquidBottom, uCastColor, exp(-pFront.y * 2.4) * 0.68) * edgeThickness * (0.18 + 0.62 * bulbPower);

  // Back-wall glass subtle internal reflection
  float backFresnel = pow(1.0 - max(dot(-nBack, V), 0.0), 3.4) * 0.12;

  // Twin vertical curved studio window specular reflections on OUTER LEFT & RIGHT shoulders!
  // Subdued for dark-room realism so the glass looks crisp and transparent, not hazy
  vec3 R = reflect(rd, nFront);
  float az = atan(R.z, R.x);
  float specLeft = exp(-pow((az - 2.28) * 5.6, 2.0)) * smoothstep(-0.35, 0.55, R.y + 0.25);
  float specLeftCore = exp(-pow((az - 2.32) * 16.0, 2.0)) * 0.36;
  float specRight = exp(-pow((az - 0.80) * 7.2, 2.0)) * 0.32;

  vec3 glassReflection =
    vec3(0.84, 0.88, 0.96) * (specLeft * 0.17 + specLeftCore * 0.16 + specRight * 0.11) +
    vec3(0.38, 0.44, 0.56) * fresnel * 0.14 +
    mix(uCastColor, uBulbColor, 0.30) * backFresnel * bulbPower;

  // Subtle dark contact refraction right at the metal collar & cap seams
  float seamAO = smoothstep(0.0, 0.024, pFront.y) * smoothstep(1.0, 0.980, pFront.y);
  interiorCol *= (0.55 + 0.45 * seamAO);

  glassCol = interiorCol + internalRim + glassReflection;
  return true;
}

// ---------------------------------------------------------------------------
// Trace Spun Metal Base & Cap
// ---------------------------------------------------------------------------
bool traceMetalBase(vec3 ro, vec3 rd, float bulbPower, out vec3 col, out float outT) {
  vec2 b = intersectCappedCylinder(ro, rd, 0.30, -0.525, 0.01);
  if (b.x < 0.0) return false;

  float t = b.x;
  for (int i = 0; i < 32; i++) {
    vec3 p = ro + rd * t;
    float d = sdMetalBase(p);
    if (d < 0.0007) {
      vec3 N = calcBaseNormal(p);
      col = shadeMetal(p, N, rd, bulbPower, false);
      outT = t;
      return true;
    }
    t += max(d * 0.82, 0.0015);
    if (t > b.y) break;
  }
  return false;
}

bool traceMetalCap(vec3 ro, vec3 rd, float bulbPower, out vec3 col, out float outT) {
  vec2 b = intersectCappedCylinder(ro, rd, 0.15, 0.99, 1.25);
  if (b.x < 0.0) return false;

  float t = b.x;
  for (int i = 0; i < 26; i++) {
    vec3 p = ro + rd * t;
    float d = sdMetalCap(p);
    if (d < 0.0007) {
      vec3 N = calcCapNormal(p);
      col = shadeMetal(p, N, rd, bulbPower, true);
      outT = t;
      return true;
    }
    t += max(d * 0.85, 0.0015);
    if (t > b.y) break;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Volumetric Atmospheric Halo / Optical Halation Radiating Out of the Glass
// ---------------------------------------------------------------------------
vec3 computeAtmosphericHalo(vec3 ro, vec3 rd, float bulbPower) {
  // Closest point on view ray to the glowing glass vertical segment (x=0, z=0, y in [0.06, 0.88])
  // Compute closest approach to lamp axis (0, y, 0)
  float tAxis = clamp(-dot(ro.xz, rd.xz) / max(dot(rd.xz, rd.xz), 1e-5), 0.0, 12.0);
  vec3 pClosest = ro + rd * tAxis;
  float yClamped = clamp(pClosest.y, 0.06, 0.88);
  vec3 segPt = vec3(uLightProbeA.x * 0.28, yClamped, 0.0);
  float dSeg = length(pClosest - segPt);

  // Subtract approximate glass radius so glow hugs the outer silhouette seamlessly
  float rApprox = glassRadius(yClamped);
  float dOuter = max(0.0, dSeg - rApprox * 0.82);

  // Tight luminous corona + subtle atmospheric mist bloom (zero milky veil over the clear glass!)
  float corona = exp(-dOuter * 7.2) * 0.12;
  float mist = exp(-dOuter * 2.15) * 0.085;

  // Vertical tint: warmer incandescent near lower bulb, richer palette cast higher up
  float yFrac = clamp((pClosest.y - 0.05) / 0.85, 0.0, 1.0);
  vec3 haloTint = mix(mix(uCastColor, uBulbColor, 0.25), mix(uCastSecondary, uCastColor, 0.55), yFrac);

  // Soft vertical tapering so halo doesn't overpower below base or far above cap
  float vMask = smoothstep(-0.52, 0.08, pClosest.y) * smoothstep(1.48, 0.90, pClosest.y);
  float activityBoost = 0.88 + 0.22 * uLightProbeA.z;

  return haloTint * (corona + mist) * vMask * activityBoost * bulbPower;
}

// ---------------------------------------------------------------------------
// Main Pixel Entry
// ---------------------------------------------------------------------------
void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uResolution) / min(uResolution.x, uResolution.y);

  // Adaptive camera framing (computed in JS for desktop / tablet / portrait phone)
  float camZ = uLightProbeB.z;
  float camY = uLightProbeB.w;
  vec3 ro = vec3(uTilt.x * 0.14, camY, camZ);
  vec3 target = vec3(0.0, 0.265, 0.0);

  vec3 cw = normalize(target - ro);
  vec3 cu = normalize(cross(cw, vec3(0.0, 1.0, 0.0)));
  vec3 cv = cross(cu, cw);

  float focal = 1.65;
  vec3 rd = normalize(uv.x * cu + uv.y * cv + focal * cw);

  // Combined effective bulb light output
  float bulbPower = uBulbGlow * (0.22 + 0.88 * uGlowIntensity);

  // 1. Render room backdrop (wall + tabletop with dynamic cast light)
  float bestT = 1e5;
  vec3 color = renderRoom(ro, rd, bulbPower, bestT);

  // 2. Render lamp assembly with depth ordering
  vec3 baseCol;
  float tBase;
  if (traceMetalBase(ro, rd, bulbPower, baseCol, tBase) && tBase < bestT) {
    bestT = tBase;
    color = baseCol;
  }

  vec3 capCol;
  float tCap;
  if (traceMetalCap(ro, rd, bulbPower, capCol, tCap) && tCap < bestT) {
    bestT = tCap;
    color = capCol;
  }

  vec3 glassCol;
  float tGlass;
  if (traceGlassVessel(ro, rd, bulbPower, color, glassCol, tGlass) && tGlass < bestT) {
    bestT = tGlass;
    color = glassCol;
  }

  // 3. Add soft atmospheric optical halo radiating outside the glass bulb
  color += computeAtmosphericHalo(ro, rd, bulbPower);

  // 4. Gentle photographic vignette
  vec2 vigUv = vUv - 0.5;
  float vig = 1.0 - dot(vigUv, vigUv) * 0.42;
  color *= clamp(vig, 0.65, 1.0);

  // 5. ACES Filmic tone mapping + gamma encoding
  color = acesFilm(color);
  color = pow(color, vec3(1.0 / 2.2));

  // 6. Subtle IGN dithering eliminates 8-bit color banding in dark room gradients
  float dither = (ign(gl_FragCoord.xy) - 0.5) / 255.0;
  color = clamp(color + dither, 0.0, 1.0);

  gl_FragColor = vec4(color, 1.0);
}
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compile error: ${info}`);
  }
  return shader;
}

function createProgram(gl, vertSrc, fragSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`Program link error: ${info}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

export class LavaRenderer {
  constructor(canvas, sim, palette) {
    this.canvas = canvas;
    this.sim = sim;
    this.palette = palette;

    // Smoothly interpolated live palette state (so switching palettes crossfades like magic!)
    this._palCurrent = this._clonePalette(palette);
    this._palTarget = this._clonePalette(palette);

    // Adaptive DPR scaling for locked smooth performance across mobile & desktop
    this.qualityScale = 1.0;
    this._frameAvgMs = 16.6;
    this._lastQualityAdjust = 0;

    // Layout metrics for interactive pointer-to-bottle mapping
    this.viewW = window.innerWidth || 800;
    this.viewH = window.innerHeight || 600;
    this.camZ = 3.55;
    this.camY = 0.44;

    const opts = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    };

    this.gl = canvas.getContext('webgl2', opts) || canvas.getContext('webgl', opts);
    if (!this.gl) {
      throw new Error('WebGL is not supported on this device.');
    }

    this._initGL();
    this.resize();
  }

  _clonePalette(p) {
    return {
      waxCool: [...p.waxCool],
      waxMid: [...p.waxMid],
      waxHot: [...p.waxHot],
      liquidBottom: [...p.liquidBottom],
      liquidTop: [...p.liquidTop],
      bulbColor: [...p.bulbColor],
      castColor: [...p.castColor],
      castSecondary: [...p.castSecondary],
      metalBase: [...p.metalBase],
      metalSpec: [...p.metalSpec],
      metalRoughness: p.metalRoughness,
    };
  }

  setPalette(palette) {
    this.palette = palette;
    this._palTarget = this._clonePalette(palette);
  }

  _initGL() {
    const gl = this.gl;
    this.program = createProgram(gl, VERT_SRC, FRAG_SRC);
    gl.useProgram(this.program);

    // Full-screen triangle (faster & avoids diagonal seam)
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW
    );

    const aPos = gl.getAttribLocation(this.program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    // Cache all uniform locations
    const u = (name) => gl.getUniformLocation(this.program, name);
    this.loc = {
      resolution: u('uResolution'),
      time: u('uTime'),
      warmth: u('uWarmth'),
      bulbGlow: u('uBulbGlow'),
      glowIntensity: u('uGlowIntensity'),
      tilt: u('uTilt'),
      waxCool: u('uWaxCool'),
      waxMid: u('uWaxMid'),
      waxHot: u('uWaxHot'),
      liquidBottom: u('uLiquidBottom'),
      liquidTop: u('uLiquidTop'),
      bulbColor: u('uBulbColor'),
      castColor: u('uCastColor'),
      castSecondary: u('uCastSecondary'),
      metalBase: u('uMetalBase'),
      metalSpec: u('uMetalSpec'),
      metalRoughness: u('uMetalRoughness'),
      lightProbeA: u('uLightProbeA'),
      lightProbeB: u('uLightProbeB'),
      blobPosRad: u('uBlobPosRad[0]'),
      blobMeta: u('uBlobMeta[0]'),
    };
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.viewW = Math.max(240, rect.width || window.innerWidth);
    this.viewH = Math.max(240, rect.height || window.innerHeight);

    const aspect = this.viewW / this.viewH;
    // Adaptive camera distance so lamp + cast light frame heroically on portrait phones & wide desktops
    if (aspect < 0.72) {
      // Tall portrait phone: zoom in heroically so the lamp fills the screen gracefully above the dock
      this.camZ = 2.55 + (0.72 - aspect) * 1.15;
      this.camY = 0.34;
    } else if (aspect < 1.15) {
      // Square / tablet / compact window
      this.camZ = 3.35;
      this.camY = 0.36;
    } else {
      // Desktop / widescreen: lush wide room backdrop showcasing wall & table cast light
      this.camZ = 3.65;
      this.camY = 0.37;
    }

    const baseDpr = Math.min(window.devicePixelRatio || 1, 2.0);
    // Cap total pixel count slightly on very high-res screens for buttery 60fps raymarching
    const effDpr = baseDpr * this.qualityScale;
    let w = Math.round(this.viewW * effDpr);
    let h = Math.round(this.viewH * effDpr);

    const maxPixels = 1650 * 1050;
    if (w * h > maxPixels) {
      const s = Math.sqrt(maxPixels / (w * h));
      w = Math.round(w * s);
      h = Math.round(h * s);
    }

    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, w, h);
  }

  // Convert client pointer coordinates into normalized bottle interior coords (for gentle tap/drag)
  screenToBottle(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const minDim = Math.min(rect.width, rect.height);
    const uvX = (clientX - rect.left - rect.width * 0.5) / minDim;
    const uvY = -(clientY - rect.top - rect.height * 0.5) / minDim;

    // Approximate projection onto z=0 plane of lamp
    const focal = 1.65;
    const worldX = (uvX / focal) * this.camZ;
    const worldY = 0.265 + (uvY / focal) * this.camZ;

    if (worldY < -0.05 || worldY > 1.05) return null;
    const r = glassRadius(Math.max(0, Math.min(1, worldY)));
    if (Math.abs(worldX) > r * 1.45) return null;

    return {
      normX: Math.max(-1, Math.min(1, worldX / Math.max(0.05, r))),
      normY: Math.max(0, Math.min(1, worldY)),
    };
  }

  _lerpVec3(cur, dst, t) {
    cur[0] += (dst[0] - cur[0]) * t;
    cur[1] += (dst[1] - cur[1]) * t;
    cur[2] += (dst[2] - cur[2]) * t;
  }

  render(dt, frameMs) {
    // Adaptive quality scaling if a mobile device sustains slow frames
    if (frameMs > 0 && frameMs < 200) {
      this._frameAvgMs = this._frameAvgMs * 0.92 + frameMs * 0.08;
      const now = performance.now();
      if (now - this._lastQualityAdjust > 1500) {
        if (this._frameAvgMs > 26 && this.qualityScale > 0.62) {
          this.qualityScale = Math.max(0.62, this.qualityScale - 0.12);
          this._lastQualityAdjust = now;
          this.resize();
        } else if (this._frameAvgMs < 15.5 && this.qualityScale < 1.0) {
          this.qualityScale = Math.min(1.0, this.qualityScale + 0.08);
          this._lastQualityAdjust = now;
          this.resize();
        }
      }
    }

    // Smooth palette crossfade
    const pt = Math.min(1, dt * 4.5);
    const cur = this._palCurrent;
    const dst = this._palTarget;
    this._lerpVec3(cur.waxCool, dst.waxCool, pt);
    this._lerpVec3(cur.waxMid, dst.waxMid, pt);
    this._lerpVec3(cur.waxHot, dst.waxHot, pt);
    this._lerpVec3(cur.liquidBottom, dst.liquidBottom, pt);
    this._lerpVec3(cur.liquidTop, dst.liquidTop, pt);
    this._lerpVec3(cur.bulbColor, dst.bulbColor, pt);
    this._lerpVec3(cur.castColor, dst.castColor, pt);
    this._lerpVec3(cur.castSecondary, dst.castSecondary, pt);
    this._lerpVec3(cur.metalBase, dst.metalBase, pt);
    this._lerpVec3(cur.metalSpec, dst.metalSpec, pt);
    cur.metalRoughness += (dst.metalRoughness - cur.metalRoughness) * pt;

    const gl = this.gl;
    const L = this.loc;
    const sim = this.sim;
    const lp = sim.lightProbes;

    gl.useProgram(this.program);
    gl.uniform2f(L.resolution, this.canvas.width, this.canvas.height);
    gl.uniform1f(L.time, sim.time);
    gl.uniform1f(L.warmth, sim.warmth);
    gl.uniform1f(L.bulbGlow, sim.bulbGlow);
    gl.uniform1f(L.glowIntensity, sim.glowSetting);
    gl.uniform2f(L.tilt, sim.tiltX, sim.tiltZ);

    gl.uniform3fv(L.waxCool, cur.waxCool);
    gl.uniform3fv(L.waxMid, cur.waxMid);
    gl.uniform3fv(L.waxHot, cur.waxHot);
    gl.uniform3fv(L.liquidBottom, cur.liquidBottom);
    gl.uniform3fv(L.liquidTop, cur.liquidTop);
    gl.uniform3fv(L.bulbColor, cur.bulbColor);
    gl.uniform3fv(L.castColor, cur.castColor);
    gl.uniform3fv(L.castSecondary, cur.castSecondary);
    gl.uniform3fv(L.metalBase, cur.metalBase);
    gl.uniform3fv(L.metalSpec, cur.metalSpec);
    gl.uniform1f(L.metalRoughness, cur.metalRoughness);

    gl.uniform4f(L.lightProbeA, lp.centerX, lp.centerY, lp.upperActivity, lp.lowerDensity);
    gl.uniform4f(L.lightProbeB, lp.midOcclusion, lp.shimmer, this.camZ, this.camY);

    gl.uniform4fv(L.blobPosRad, sim.blobPosRad);
    gl.uniform4fv(L.blobMeta, sim.blobMeta);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
