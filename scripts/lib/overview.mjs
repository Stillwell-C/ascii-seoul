// The zoomed-out map of the whole city: every tile boiled down to a small grid
// of cells, each saying what is mostly there. The app draws this when the view
// is too far out to load real tiles.
//
// Four bytes per cell: [what, value, district + 1, 255]
//   what:  0 nothing built here, 1 open ground, 2 main road, 3 water, 4 green, 5 buildings
//   value: for buildings, the tallest one in the cell, in meters (capped at 255)
//   district + 1: 0 means outside Seoul
import { TILE_SIZE } from '../config.mjs';
import { pointInRing } from './geo.mjs';
import { guAt } from './boundaries.mjs';

export const CELLS = 32; // cells along one side of a tile (about 31 m each)
const SIZE = TILE_SIZE / CELLS;

export function overviewOfTile(bounds, buildings, layers) {
  const count = new Uint16Array(CELLS * CELLS);
  const tallest = new Float32Array(CELLS * CELLS);
  const road = new Uint8Array(CELLS * CELLS);
  const water = new Uint8Array(CELLS * CELLS);
  const green = new Uint8Array(CELLS * CELLS);
  const cellOf = (x, y) => {
    const col = Math.floor((x - bounds.minX) / SIZE);
    const row = Math.floor((y - bounds.minY) / SIZE);
    return col < 0 || col >= CELLS || row < 0 || row >= CELLS ? -1 : row * CELLS + col;
  };

  for (const b of buildings) {
    const ring = b.rings[0];
    let x = 0;
    let y = 0;
    for (let k = 0; k < ring.length; k += 2) {
      x += ring[k];
      y += ring[k + 1];
    }
    const cell = cellOf(x / (ring.length / 2), y / (ring.length / 2));
    if (cell < 0) continue;
    count[cell]++;
    tallest[cell] = Math.max(tallest[cell], b.h);
  }

  // marks every cell whose middle is inside a polygon
  const fill = (flatRing, into) => {
    const ring = [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let k = 0; k < flatRing.length; k += 2) {
      ring.push([flatRing[k], flatRing[k + 1]]);
      minX = Math.min(minX, flatRing[k]);
      maxX = Math.max(maxX, flatRing[k]);
      minY = Math.min(minY, flatRing[k + 1]);
      maxY = Math.max(maxY, flatRing[k + 1]);
    }
    const c0 = Math.max(0, Math.floor((minX - bounds.minX) / SIZE));
    const c1 = Math.min(CELLS - 1, Math.floor((maxX - bounds.minX) / SIZE));
    const r0 = Math.max(0, Math.floor((minY - bounds.minY) / SIZE));
    const r1 = Math.min(CELLS - 1, Math.floor((maxY - bounds.minY) / SIZE));
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        if (pointInRing([bounds.minX + (col + 0.5) * SIZE, bounds.minY + (row + 0.5) * SIZE], ring)) into[row * CELLS + col] = 1;
      }
    }
  };
  // marks the cells a line passes through
  const trace = (pts, into) => {
    for (let k = 0; k < pts.length - 2; k += 2) {
      const steps = Math.max(1, Math.ceil(Math.hypot(pts[k + 2] - pts[k], pts[k + 3] - pts[k + 1]) / (SIZE / 2)));
      for (let s = 0; s <= steps; s++) {
        const cell = cellOf(pts[k] + ((pts[k + 2] - pts[k]) * s) / steps, pts[k + 1] + ((pts[k + 3] - pts[k + 1]) * s) / steps);
        if (cell >= 0) into[cell] = 1;
      }
    }
  };

  for (const ring of layers.green) fill(ring, green);
  for (const ring of layers.waterPolys) fill(ring, water);
  for (const line of layers.waterLines) if (line.w >= 10) trace(line.pts, water);
  for (const r of layers.roads) if (r.s >= 0.85 && !r.tunnel) trace(r.pts, road);

  const out = new Uint8Array(CELLS * CELLS * 4);
  for (let row = 0; row < CELLS; row++) {
    for (let col = 0; col < CELLS; col++) {
      const i = row * CELLS + col;
      let what = 1;
      if (road[i] && count[i] <= 2) what = 2; // a main road, unless the cell is mostly buildings
      else if (count[i]) what = 5;
      else if (water[i]) what = 3;
      else if (green[i]) what = 4;
      out[i * 4] = what;
      out[i * 4 + 1] = what === 5 ? Math.min(255, Math.round(tallest[i])) : 0;
      out[i * 4 + 2] = guAt(bounds.minX + (col + 0.5) * SIZE, bounds.minY + (row + 0.5) * SIZE) + 1;
      out[i * 4 + 3] = 255;
    }
  }
  return out;
}

// Joins every tile's cells into one picture covering all built tiles.
// tiles: [{ bounds, cells: Uint8Array }]. Rows run south to north.
export function assembleOverview(tiles) {
  const minX = Math.min(...tiles.map((t) => t.bounds.minX));
  const maxX = Math.max(...tiles.map((t) => t.bounds.maxX));
  const minY = Math.min(...tiles.map((t) => t.bounds.minY));
  const maxY = Math.max(...tiles.map((t) => t.bounds.maxY));
  const cols = Math.round((maxX - minX) / SIZE);
  const rows = Math.round((maxY - minY) / SIZE);
  const data = new Uint8Array(cols * rows * 4);
  for (const t of tiles) {
    const c0 = Math.round((t.bounds.minX - minX) / SIZE);
    const r0 = Math.round((t.bounds.minY - minY) / SIZE);
    for (let row = 0; row < CELLS; row++) {
      data.set(t.cells.subarray(row * CELLS * 4, (row + 1) * CELLS * 4), ((r0 + row) * cols + c0) * 4);
    }
  }
  return { data, info: { minX, minY, maxX, maxY, cols, rows, cell: SIZE } };
}
