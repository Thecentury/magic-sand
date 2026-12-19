// Curated color palettes for the Lava Lamp simulation.
// All RGB values are in normalized [0..1] linear-friendly sRGB space
// for direct upload to WebGL uniforms, with CSS hex values for UI swatches.

export const PALETTES = [
  {
    id: 'magma',
    name: 'Classic Magma',
    swatch: 'linear-gradient(135deg, #ffb347 0%, #ff4518 52%, #6d124a 100%)',
    themeColor: '#120810',
    // Wax colors from cool/thick -> warm/mid -> hot/subsurface core (high contrast molten red)
    waxCool: [0.42, 0.022, 0.042],
    waxMid: [0.98, 0.16, 0.025],
    waxHot: [1.0, 0.72, 0.16],
    // Crystal-clear deep tinted liquid (bottom near bulb -> top near cap)
    liquidBottom: [0.24, 0.022, 0.10],
    liquidTop: [0.045, 0.010, 0.075],
    // Bulb & external cast light tint
    bulbColor: [1.0, 0.48, 0.14],
    castColor: [0.96, 0.20, 0.10],
    castSecondary: [0.44, 0.06, 0.24],
    // Spun metal finish: Satin Brushed Aluminum
    metalBase: [0.64, 0.66, 0.70],
    metalSpec: [0.95, 0.96, 1.0],
    metalRoughness: 0.28,
  },
  {
    id: 'solar',
    name: 'Solar Amber',
    swatch: 'linear-gradient(135deg, #fff099 0%, #f59a1a 50%, #7a1414 100%)',
    themeColor: '#140a07',
    waxCool: [0.72, 0.22, 0.04],
    waxMid: [0.98, 0.56, 0.08],
    waxHot: [1.0, 0.94, 0.56],
    liquidBottom: [0.56, 0.12, 0.05],
    liquidTop: [0.19, 0.03, 0.05],
    bulbColor: [1.0, 0.74, 0.30],
    castColor: [1.0, 0.48, 0.12],
    castSecondary: [0.62, 0.14, 0.08],
    // Satin Champagne Brass
    metalBase: [0.76, 0.63, 0.42],
    metalSpec: [1.0, 0.92, 0.74],
    metalRoughness: 0.26,
  },
  {
    id: 'biolum',
    name: 'Abyssal Cyan',
    swatch: 'linear-gradient(135deg, #a8fff4 0%, #00d2c8 50%, #101b52 100%)',
    themeColor: '#060c16',
    waxCool: [0.04, 0.36, 0.56],
    waxMid: [0.05, 0.80, 0.82],
    waxHot: [0.72, 1.0, 0.96],
    liquidBottom: [0.05, 0.22, 0.48],
    liquidTop: [0.03, 0.05, 0.20],
    bulbColor: [0.48, 0.96, 1.0],
    castColor: [0.10, 0.74, 0.86],
    castSecondary: [0.12, 0.22, 0.66],
    // Matte Anodized Obsidian
    metalBase: [0.22, 0.25, 0.30],
    metalSpec: [0.58, 0.68, 0.78],
    metalRoughness: 0.36,
  },
  {
    id: 'ultraviolet',
    name: 'Ultraviolet Rose',
    swatch: 'linear-gradient(135deg, #ffb4e6 0%, #e8268c 50%, #241054 100%)',
    themeColor: '#100717',
    waxCool: [0.46, 0.06, 0.36],
    waxMid: [0.95, 0.18, 0.58],
    waxHot: [1.0, 0.76, 0.90],
    liquidBottom: [0.30, 0.07, 0.54],
    liquidTop: [0.09, 0.03, 0.24],
    bulbColor: [1.0, 0.54, 0.84],
    castColor: [0.88, 0.20, 0.62],
    castSecondary: [0.34, 0.12, 0.68],
    // Brushed Silver
    metalBase: [0.72, 0.72, 0.78],
    metalSpec: [0.98, 0.96, 1.0],
    metalRoughness: 0.24,
  },
  {
    id: 'emerald',
    name: 'Emerald Alchemy',
    swatch: 'linear-gradient(135deg, #e8ff8c 0%, #34d65a 50%, #0a332b 100%)',
    themeColor: '#07110d',
    waxCool: [0.08, 0.42, 0.22],
    waxMid: [0.34, 0.88, 0.34],
    waxHot: [0.90, 1.0, 0.56],
    liquidBottom: [0.06, 0.32, 0.24],
    liquidTop: [0.02, 0.11, 0.12],
    bulbColor: [0.76, 1.0, 0.48],
    castColor: [0.28, 0.82, 0.38],
    castSecondary: [0.08, 0.38, 0.30],
    // Antique Bronze
    metalBase: [0.50, 0.40, 0.30],
    metalSpec: [0.84, 0.74, 0.58],
    metalRoughness: 0.32,
  },
  {
    id: 'moonstone',
    name: 'Moonstone Glow',
    swatch: 'linear-gradient(135deg, #fff5e8 0%, #e5a888 50%, #26293d 100%)',
    themeColor: '#0d0e14',
    waxCool: [0.54, 0.36, 0.34],
    waxMid: [0.92, 0.66, 0.52],
    waxHot: [1.0, 0.94, 0.86],
    liquidBottom: [0.30, 0.24, 0.36],
    liquidTop: [0.10, 0.11, 0.18],
    bulbColor: [1.0, 0.86, 0.70],
    castColor: [0.92, 0.64, 0.48],
    castSecondary: [0.32, 0.30, 0.48],
    // Brushed Titanium
    metalBase: [0.58, 0.57, 0.56],
    metalSpec: [0.90, 0.89, 0.88],
    metalRoughness: 0.29,
  },
];

export function getPaletteById(id) {
  return PALETTES.find((p) => p.id === id) || PALETTES[0];
}
