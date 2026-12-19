// Curated calm mineral sand palettes.
// Species are ordered from heaviest/coarsest (index 0) to lightest/finest (index 4).
// Slight physical differences in density, radius, and fluid drag naturally cause
// sand to stratify into organic sedimentary layers as it cascades through the liquid.

export const PALETTES = [
  {
    id: 'dune-tide',
    name: 'Dune & Tide',
    waterTop: [228, 238, 241],
    waterBottom: [208, 223, 229],
    bubbleTint: [246, 251, 252],
    frameStyle: 'walnut',
    species: [
      { name: 'Basalt',     rgb: [56, 68, 78],    density: 2.95, radius: 0.60, drag: 0.80, share: 0.17 },
      { name: 'Sea Sage',   rgb: [116, 147, 145], density: 2.58, radius: 0.58, drag: 0.96, share: 0.21 },
      { name: 'Ochre Clay', rgb: [196, 152, 117], density: 2.28, radius: 0.56, drag: 1.12, share: 0.23 },
      { name: 'Sandstone',  rgb: [224, 207, 184], density: 1.98, radius: 0.54, drag: 1.32, share: 0.21 },
      { name: 'Ivory Mist', rgb: [242, 237, 227], density: 1.70, radius: 0.52, drag: 1.62, share: 0.18 },
    ],
  },
  {
    id: 'kyoto-moss',
    name: 'Kyoto Moss',
    waterTop: [230, 237, 233],
    waterBottom: [212, 223, 218],
    bubbleTint: [246, 250, 247],
    frameStyle: 'oak',
    species: [
      { name: 'Charcoal',   rgb: [52, 61, 58],    density: 2.95, radius: 0.60, drag: 0.80, share: 0.16 },
      { name: 'Pine Moss',  rgb: [95, 123, 108],  density: 2.58, radius: 0.58, drag: 0.96, share: 0.22 },
      { name: 'River Stone',rgb: [149, 164, 153], density: 2.28, radius: 0.56, drag: 1.12, share: 0.22 },
      { name: 'Warm Linen', rgb: [208, 199, 183], density: 1.98, radius: 0.54, drag: 1.32, share: 0.22 },
      { name: 'Rice Paper', rgb: [240, 237, 229], density: 1.70, radius: 0.52, drag: 1.62, share: 0.18 },
    ],
  },
  {
    id: 'evening-canyon',
    name: 'Evening Canyon',
    waterTop: [237, 233, 236],
    waterBottom: [222, 215, 221],
    bubbleTint: [250, 247, 248],
    frameStyle: 'walnut',
    species: [
      { name: 'Deep Umber', rgb: [75, 60, 62],    density: 2.95, radius: 0.60, drag: 0.80, share: 0.16 },
      { name: 'Dusty Plum', rgb: [135, 106, 114], density: 2.58, radius: 0.58, drag: 0.96, share: 0.20 },
      { name: 'Terracotta', rgb: [193, 134, 114], density: 2.28, radius: 0.56, drag: 1.12, share: 0.24 },
      { name: 'Soft Peach', rgb: [225, 190, 169], density: 1.98, radius: 0.54, drag: 1.32, share: 0.22 },
      { name: 'Alabaster',  rgb: [245, 237, 230], density: 1.70, radius: 0.52, drag: 1.62, share: 0.18 },
    ],
  },
  {
    id: 'nordic-fjord',
    name: 'Nordic Fjord',
    waterTop: [227, 236, 243],
    waterBottom: [206, 220, 233],
    bubbleTint: [245, 249, 253],
    frameStyle: 'ash',
    species: [
      { name: 'Midnight',   rgb: [45, 59, 77],    density: 2.95, radius: 0.60, drag: 0.80, share: 0.18 },
      { name: 'Fjord Blue', rgb: [91, 122, 147],  density: 2.58, radius: 0.58, drag: 0.96, share: 0.22 },
      { name: 'Glacier',    rgb: [148, 174, 193], density: 2.28, radius: 0.56, drag: 1.12, share: 0.22 },
      { name: 'Silver Mist',rgb: [199, 213, 223], density: 1.98, radius: 0.54, drag: 1.32, share: 0.20 },
      { name: 'Snow Quartz',rgb: [239, 243, 247], density: 1.70, radius: 0.52, drag: 1.62, share: 0.18 },
    ],
  },
];
