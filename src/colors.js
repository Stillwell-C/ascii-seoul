import * as THREE from 'three';

// Building colors. Each scheme is a plain function from a building to a color,
// so adding a new one means adding an entry to SCHEMES below.
// Colors are [red, green, blue], each 0..1.

// Housing is well over half of all buildings, so its colors set the tone of the whole
// city: cool blue and violet, split by houses and apartment blocks. The warm and loud
// colors go to the rarer kinds, as accents. Green is left to the parks.
const GROUPS = {
  house: { label: 'houses', color: [0.4, 0.68, 1.0] },
  apartment: { label: 'apartments', color: [0.66, 0.58, 1.0] },
  shop: { label: 'shops', color: [1.0, 0.68, 0.25] },
  office: { label: 'offices', color: [1.0, 0.5, 0.88] },
  hotel: { label: 'hotels', color: [1.0, 0.42, 0.6] },
  industry: { label: 'industry', color: [1.0, 0.5, 0.42] },
  public: { label: 'schools · hospitals', color: [0.4, 0.9, 0.88] },
  culture: { label: 'culture · religion', color: [1.0, 0.92, 0.4] },
  other: { label: 'unknown', color: [0.56, 0.63, 0.7] },
};

// Matches the Korean use names in the V-World data and the English tags in OSM.
const GROUP_PATTERNS = [
  ['culture', /^historic/], // first, so "historic gatehouse" isn't read as a house
  ['office', /업무|office|commercial|government/],
  ['shop', /근린생활|판매|retail|shop|supermarket|kiosk/],
  ['apartment', /공동주택|apartments|residential|dormitory/],
  ['house', /주택|house/],
  ['hotel', /숙박|hotel/],
  ['industry', /공장|창고|자동차|위험물|industrial|warehouse|parking|garage/],
  ['public', /교육|의료|노유자|수련|school|university|hospital|civic|public|college/],
  ['culture', /문화|종교|위락|운동|관광|church|temple|cathedral|museum|theatre|stadium|tower|attraction|historic|monument|memorial|palace|gate|castle/],
];

function groupOf(building) {
  const use = building.use || '';
  for (const [group, pattern] of GROUP_PATTERNS) if (pattern.test(use)) return group;
  return 'other';
}

// Color stops along a scale, blended in between.
function ramp(stops, value) {
  if (value <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (value <= stops[i][0]) {
      const [v0, c0] = stops[i - 1];
      const [v1, c1] = stops[i];
      const t = (value - v0) / (v1 - v0);
      return c0.map((c, k) => c + (c1[k] - c) * t);
    }
  }
  return stops[stops.length - 1][1];
}

const AGE_STOPS = [
  [1940, [1.0, 0.4, 0.32]],
  [1965, [1.0, 0.7, 0.3]],
  [1985, [0.95, 0.92, 0.45]],
  [2000, [0.4, 0.88, 0.85]],
  [2015, [0.4, 0.72, 1.0]],
];

const HEIGHT_STOPS = [
  [6, [0.25, 0.8, 0.78]],
  [30, [0.86, 0.9, 0.76]],
  [70, [1.0, 0.78, 0.35]],
  [140, [1.0, 0.5, 0.4]],
];

export const SCHEMES = {
  use: {
    label: 'by use',
    color: (b) => GROUPS[groupOf(b)].color,
    legend: () => Object.values(GROUPS).map((g) => [g.label, g.color]),
  },
  age: {
    label: 'by age',
    color: (b) => (b.year ? ramp(AGE_STOPS, b.year) : GROUPS.other.color),
    legend: () => [
      ...AGE_STOPS.map(([year, color], i) => [i === 0 ? `before ${year}` : i === AGE_STOPS.length - 1 ? `${year}+` : `${year}`, color]),
      ['unknown', GROUPS.other.color],
    ],
  },
  height: {
    label: 'by height',
    color: (b) => ramp(HEIGHT_STOPS, b.h),
    legend: () => HEIGHT_STOPS.map(([h, color], i) => [i === HEIGHT_STOPS.length - 1 ? `${h} m+` : `${h} m`, color]),
  },
};

// How much each building drifts from its scheme color, so neighbors differ.
const VARIATION = { hue: 0.05, saturation: 0.25, lightness: 0.2 };

function hash(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

const scratch = new THREE.Color();

export function buildingColor(building, index, scheme) {
  if (building.tint) return building.tint; // statues keep their own color whatever the scheme
  const [r, g, b] = SCHEMES[scheme].color(building);
  scratch.setRGB(r, g, b);
  scratch.offsetHSL(
    (hash(index) - 0.5) * VARIATION.hue,
    (hash(index + 0.37) - 0.5) * VARIATION.saturation,
    (hash(index + 0.71) - 0.5) * VARIATION.lightness,
  );
  return [scratch.r, scratch.g, scratch.b];
}
