// Coordinates and polygon helpers shared by the converters.
//
// Everything is converted to "local" coordinates: meters east (x) and north (y)
// of one fixed origin, on the Korean national grid (EPSG:5186). OSM arrives as
// latitude/longitude and is projected onto that grid; V-World data is already on it.
import { TILE_SIZE, CHUNK_KM, ORIGIN_GRID } from '../config.mjs';

// ---------- projection: latitude/longitude → EPSG:5186 (Transverse Mercator, GRS80) ----------

const A = 6378137;
const F = 1 / 298.257222101;
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);
const LAT0 = (38 * Math.PI) / 180;
const LON0 = (127 * Math.PI) / 180;
const FALSE_E = 200000;
const FALSE_N = 600000;

const meridian = (p) =>
  A *
  ((1 - E2 / 4 - (3 * E2 ** 2) / 64 - (5 * E2 ** 3) / 256) * p -
    ((3 * E2) / 8 + (3 * E2 ** 2) / 32 + (45 * E2 ** 3) / 1024) * Math.sin(2 * p) +
    ((15 * E2 ** 2) / 256 + (45 * E2 ** 3) / 1024) * Math.sin(4 * p) -
    ((35 * E2 ** 3) / 3072) * Math.sin(6 * p));

export function toGrid(lat, lon) {
  const p = (lat * Math.PI) / 180;
  const l = (lon * Math.PI) / 180;
  const N = A / Math.sqrt(1 - E2 * Math.sin(p) ** 2);
  const T = Math.tan(p) ** 2;
  const C = EP2 * Math.cos(p) ** 2;
  const a = (l - LON0) * Math.cos(p);
  const x = FALSE_E + N * (a + ((1 - T + C) * a ** 3) / 6 + ((5 - 18 * T + T * T + 72 * C - 58 * EP2) * a ** 5) / 120);
  const y =
    FALSE_N +
    (meridian(p) -
      meridian(LAT0) +
      N *
        Math.tan(p) *
        ((a * a) / 2 + ((5 - T + 9 * C + 4 * C * C) * a ** 4) / 24 + ((61 - 58 * T + T * T + 600 * C - 330 * EP2) * a ** 6) / 720));
  return [x, y];
}

// The reverse, by stepping toward the answer (accurate to well under a millimeter here).
export function toLatLon(x, y) {
  let lat = 37.56;
  let lon = 127;
  for (let i = 0; i < 6; i++) {
    const [gx, gy] = toGrid(lat, lon);
    lat += (y - gy) / 110990;
    lon += (x - gx) / (111320 * Math.cos((lat * Math.PI) / 180));
  }
  return { lat, lon };
}

const [OX, OY] = ORIGIN_GRID;
export const ORIGIN_GRID_XY = ORIGIN_GRID;
export const ORIGIN = toLatLon(OX, OY);

export const fromGrid = (x, y) => [x - OX, y - OY];
export const toLocal = (lat, lon) => {
  const [x, y] = toGrid(lat, lon);
  return [x - OX, y - OY];
};

// The area currently being worked on (one chunk plus a margin), on the national
// grid and in local meters. Set with setWorkArea before reading or converting data.
export const GRID_BOUNDS = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
export const COVER = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
export function setWorkArea(grid) {
  Object.assign(GRID_BOUNDS, grid);
  Object.assign(COVER, { minX: grid.minX - OX, maxX: grid.maxX - OX, minY: grid.minY - OY, maxY: grid.maxY - OY });
}

// A chunk's square on the national grid, optionally grown by a margin in meters.
export const chunkGridBounds = (cx, cy, margin = 0) => ({
  minX: cx * TILE_SIZE - margin,
  maxX: (cx + CHUNK_KM) * TILE_SIZE + margin,
  minY: cy * TILE_SIZE - margin,
  maxY: (cy + CHUNK_KM) * TILE_SIZE + margin,
});

// The chunks that cover a range of tiles (inclusive, in km).
export function chunksCovering(x0, x1, y0, y1) {
  const down = (v) => Math.floor(v / CHUNK_KM) * CHUNK_KM;
  const chunks = [];
  for (let cy = down(y0); cy <= down(y1); cy += CHUNK_KM) {
    for (let cx = down(x0); cx <= down(x1); cx += CHUNK_KM) chunks.push({ cx, cy, key: `${cx}_${cy}` });
  }
  return chunks;
}

// One tile's rectangle, in local meters.
export const tileBounds = (i, j) => ({
  minX: i * TILE_SIZE - OX,
  maxX: (i + 1) * TILE_SIZE - OX,
  minY: j * TILE_SIZE - OY,
  maxY: (j + 1) * TILE_SIZE - OY,
});

export function* tilesOfChunk(cx, cy) {
  for (let j = cy; j < cy + CHUNK_KM; j++) {
    for (let i = cx; i < cx + CHUNK_KM; i++) yield { i, j, key: `${i}_${j}`, bounds: tileBounds(i, j) };
  }
}

// ---------- polygons ----------

export const r1 = (v) => Math.round(v * 10) / 10;
export const flat = (ring) => ring.flatMap(([x, y]) => [r1(x), r1(y)]);
// Inside a rectangle; the top and right edges belong to the next tile over.
export const inBounds = ([x, y], B = COVER) => x >= B.minX && x < B.maxX && y >= B.minY && y < B.maxY;

// Drops repeated points, including the closing point that repeats the first.
export function cleanRing(points) {
  const pts = [];
  for (const p of points) {
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 0.05) pts.push(p);
  }
  if (pts.length > 1) {
    const a = pts[0];
    const z = pts[pts.length - 1];
    if (Math.hypot(a[0] - z[0], a[1] - z[1]) < 0.05) pts.pop();
  }
  return pts;
}

export function signedArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

// The renderer expects outer rings counter-clockwise and holes clockwise.
export function orient(ring, ccw) {
  return signedArea(ring) > 0 === ccw ? ring : ring.slice().reverse();
}

export function centroid(ring) {
  let x = 0;
  let y = 0;
  for (const p of ring) {
    x += p[0];
    y += p[1];
  }
  return [x / ring.length, y / ring.length];
}

export function pointInRing([px, py], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Clip a polygon to a rectangle (Sutherland–Hodgman).
export function clipPolygon(ring, B) {
  const edges = [
    [(p) => p[0] >= B.minX, (a, b) => [B.minX, a[1] + ((b[1] - a[1]) * (B.minX - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= B.maxX, (a, b) => [B.maxX, a[1] + ((b[1] - a[1]) * (B.maxX - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= B.minY, (a, b) => [a[0] + ((b[0] - a[0]) * (B.minY - a[1])) / (b[1] - a[1]), B.minY]],
    [(p) => p[1] <= B.maxY, (a, b) => [a[0] + ((b[0] - a[0]) * (B.maxY - a[1])) / (b[1] - a[1]), B.maxY]],
  ];
  let out = ring;
  for (const [inside, cross] of edges) {
    const src = out;
    out = [];
    for (let i = 0; i < src.length; i++) {
      const a = src[i];
      const b = src[(i + 1) % src.length];
      const ain = inside(a);
      const bin = inside(b);
      if (ain && bin) out.push(b);
      else if (ain && !bin) out.push(cross(a, b));
      else if (!ain && bin) out.push(cross(a, b), b);
    }
    if (out.length < 3) return null;
  }
  return out;
}

// Clip a polyline to a rectangle (Liang–Barsky per segment).
// Returns a list of polylines, since clipping can split a line.
export function clipLine(pts, B) {
  const lines = [];
  let cur = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    const dx = x1 - x0;
    const dy = y1 - y0;
    let t0 = 0;
    let t1 = 1;
    let ok = true;
    for (const [p, q] of [
      [-dx, x0 - B.minX],
      [dx, B.maxX - x0],
      [-dy, y0 - B.minY],
      [dy, B.maxY - y0],
    ]) {
      if (p === 0) {
        if (q < 0) ok = false;
      } else {
        const t = q / p;
        if (p < 0) t0 = Math.max(t0, t);
        else t1 = Math.min(t1, t);
      }
    }
    if (!ok || t0 > t1) {
      cur = null;
      continue;
    }
    const a = [x0 + t0 * dx, y0 + t0 * dy];
    const b = [x0 + t1 * dx, y0 + t1 * dy];
    if (!cur || t0 > 0) {
      cur = [a];
      lines.push(cur);
    }
    cur.push(b);
    if (t1 < 1) cur = null;
  }
  return lines.filter((l) => l.length > 1);
}

// ---------- heights ----------

export const FLOOR_M = 3.3; // assumed height of one floor

// Deterministic pseudo-random 0..1 from an id, so estimates are stable between runs.
function rand(id) {
  let h = (id ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// A guess for buildings with no height or floor count, from footprint size.
export function estimateHeight(area, id) {
  const r = rand(id);
  let floors;
  if (area < 60) floors = 1 + r * 2;
  else if (area < 150) floors = 2 + r * 3;
  else if (area < 400) floors = 3 + r * 3;
  // Big unlabelled footprints here are mostly low market blocks; real towers are labelled.
  else if (area < 1000) floors = 3 + r * 5;
  else floors = 4 + r * 6;
  return Math.round(floors) * FLOOR_M;
}
