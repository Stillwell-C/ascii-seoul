// Builds a statue out of stacked slices, the same way OSM models a landmark out
// of building parts. Each slice is an oval seen from above, wider across the
// shoulders than front to back, turned to face the statue's direction.
import { toLocal, flat, r1 } from './geo.mjs';

// Figures, as slices of a figure 1 unit tall:
// [from, to, half-width across, half-depth front to back, corners, pointed top?]
const POSES = {
  standing: [
    [0, 0.3, 0.17, 0.135, 16], // robe or legs
    [0.3, 0.53, 0.155, 0.12, 16], // waist
    [0.53, 0.67, 0.18, 0.115, 16], // chest and shoulders
    [0.67, 0.71, 0.067, 0.062, 12], // neck
    [0.71, 0.88, 0.098, 0.093, 16], // head
  ],
  seated: [
    [0, 0.34, 0.3, 0.3, 16], // lap and throne
    [0.34, 0.66, 0.21, 0.16, 16], // body
    [0.66, 0.75, 0.25, 0.16, 16], // shoulders
    [0.75, 0.79, 0.08, 0.075, 12], // neck
    [0.79, 0.94, 0.115, 0.11, 16], // head
  ],
};
// what sits on the head, filling the rest of the height
const TOPS = {
  // the flat square hat and topknot of a Maitreya Buddha
  hat: (from) => [
    [from, from + 0.025, 0.15, 0.15, 4],
    [from + 0.025, 1, 0.052, 0.052, 8, true],
  ],
  // a helmet or crown coming to a point
  point: (from) => [[from, 1, 0.075, 0.075, 8, true]],
};

// statue: { name, nameEn, lat, lon, facing (compass degrees), pose, figure (m tall),
//           pedestal (m tall), pedestalWidth (m), top ('hat' or 'point'), color [r, g, b] }
// Returns building entries ready to go into a tile (with _c for placing them).
export function statueParts(statue, firstId) {
  const [cx, cy] = toLocal(statue.lat, statue.lon);
  const facing = (statue.facing * Math.PI) / 180; // compass: 0 = north, 90 = east
  const fx = Math.sin(facing); // the way the statue looks
  const fy = Math.cos(facing);
  const half = statue.pedestalWidth / 2;
  const p = statue.pedestal;

  // slices in meters: a stepped pedestal, then the figure on top of it
  const body = POSES[statue.pose];
  const headTop = body[body.length - 1][1];
  const slices = [
    [0, p * 0.4, half, half, 8],
    [p * 0.4, p, half * 0.8, half * 0.8, 8],
    ...body.concat(TOPS[statue.top || 'point'](headTop)).map(([from, to, across, depth, corners, pointed]) => [
      p + from * statue.figure,
      p + to * statue.figure,
      across * statue.figure,
      depth * statue.figure,
      corners,
      pointed,
    ]),
  ];

  return slices.map(([from, to, across, depth, corners, pointed], i) => {
    const ring = [];
    for (let k = 0; k < corners; k++) {
      const a = ((k + 0.5) / corners) * Math.PI * 2;
      const side = Math.cos(a) * across; // along the shoulders
      const front = Math.sin(a) * depth; // toward the face
      ring.push([cx + side * fy + front * fx, cy - side * fx + front * fy]);
    }
    const part = {
      id: firstId + i,
      h: r1(to),
      src: 'height',
      rings: [flat(ring)],
      use: 'statue',
      name: statue.name,
      tint: statue.color, // statues keep their own color in every color scheme
      _c: [cx, cy],
      _modelled: true,
    };
    if (from > 0) part.base = r1(from);
    if (pointed) part.roof = { shape: 'pyramidal', h: r1(to - from) };
    if (statue.nameEn) part.nameEn = statue.nameEn;
    return part;
  });
}

// Where a statue stands, for the "go to" list in the app.
export function statuePlace(statue) {
  const [x, y] = toLocal(statue.lat, statue.lon);
  return { name: statue.name, nameEn: statue.nameEn, x: Math.round(x), y: Math.round(y) };
}
