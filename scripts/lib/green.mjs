// Big woods and parks, harvested for the whole city in one go (see harvest.mjs).
// These are mostly the forested mountains, which OSM stores as multi-part shapes.
import fs from 'node:fs';
import { GREEN_PATH } from '../config.mjs';
import { clipPolygon, flat } from './geo.mjs';
import { polygonsOf } from './osm.mjs';

let cached = null;

function load() {
  if (cached) return cached;
  cached = [];
  if (!fs.existsSync(GREEN_PATH)) return cached;
  for (const el of JSON.parse(fs.readFileSync(GREEN_PATH, 'utf8')).elements) {
    for (const poly of polygonsOf(el)) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [x, y] of poly.outer) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
      // Clearings inside a wood (the holes) are ignored: roads and buildings draw on top anyway.
      cached.push({ ring: poly.outer, box: [minX, minY, maxX, maxY] });
    }
  }
  return cached;
}

// The parts of those woods and parks that fall inside a tile, as flat rings.
export function greenIn(bounds) {
  const out = [];
  for (const g of load()) {
    if (g.box[2] < bounds.minX || g.box[0] > bounds.maxX || g.box[3] < bounds.minY || g.box[1] > bounds.maxY) continue;
    const ring = clipPolygon(g.ring, bounds);
    if (ring) out.push(flat(ring));
  }
  return out;
}
