// Street trees for the whole city, from data/raw/trees.json (made by import-trees.mjs
// out of the city's street-tree spreadsheet).
import fs from 'node:fs';
import { TREES_PATH } from '../config.mjs';

const CELL = 500; // meters: trees are sorted into squares this size, to find a tile's quickly
let cached = null;

function load() {
  if (cached) return cached;
  cached = { species: [], cells: new Map() };
  if (!fs.existsSync(TREES_PATH)) return cached; // no trees imported: the map is built without them
  const { species, trees } = JSON.parse(fs.readFileSync(TREES_PATH, 'utf8'));
  cached.species = species;
  for (let i = 0; i < trees.length; i += 3) {
    const key = `${Math.floor(trees[i] / CELL)}_${Math.floor(trees[i + 1] / CELL)}`;
    if (!cached.cells.has(key)) cached.cells.set(key, []);
    cached.cells.get(key).push(trees[i], trees[i + 1], trees[i + 2]);
  }
  return cached;
}

// The trees standing in a tile, or undefined if there are none:
//   names  the species found in this tile
//   pts    x, y of each tree
//   s      each tree's species, as a position in names
export function treesIn(B) {
  const { species, cells } = load();
  const names = [];
  const local = new Map(); // species number in the whole city -> position in names
  const pts = [];
  const s = [];
  for (let cx = Math.floor(B.minX / CELL); cx <= Math.floor(B.maxX / CELL); cx++) {
    for (let cy = Math.floor(B.minY / CELL); cy <= Math.floor(B.maxY / CELL); cy++) {
      const cell = cells.get(`${cx}_${cy}`) || [];
      for (let i = 0; i < cell.length; i += 3) {
        const [x, y, kind] = [cell[i], cell[i + 1], cell[i + 2]];
        if (x < B.minX || x >= B.maxX || y < B.minY || y >= B.maxY) continue;
        if (!local.has(kind)) {
          local.set(kind, names.length);
          names.push(species[kind]);
        }
        pts.push(x, y);
        s.push(local.get(kind));
      }
    }
  }
  return pts.length ? { names, pts, s } : undefined;
}
