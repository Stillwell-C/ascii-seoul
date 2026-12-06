// The real outlines of Seoul's 25 districts (구), harvested from OSM.
import fs from 'node:fs';
import { BOUNDARIES_PATH } from '../config.mjs';
import { pointInRing } from './geo.mjs';
import { polygonsOf } from './osm.mjs';
import { GU_NAMES } from './districts.mjs';

let cached = null;

function load() {
  if (cached) return cached;
  cached = [];
  if (!fs.existsSync(BOUNDARIES_PATH)) return cached;
  for (const el of JSON.parse(fs.readFileSync(BOUNDARIES_PATH, 'utf8')).elements) {
    const tags = el.tags || {};
    const gu = GU_NAMES.indexOf(tags.name);
    if (tags.admin_level !== '6' || gu < 0) continue;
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
      cached.push({ gu, ring: poly.outer, box: [minX, minY, maxX, maxY] });
    }
  }
  return cached;
}

export const haveBoundaries = () => load().length > 0;

// Position in GU_NAMES of the district containing a point, or -1 if outside Seoul.
export function guAt(x, y) {
  for (const b of load()) {
    if (x < b.box[0] || x > b.box[2] || y < b.box[1] || y > b.box[3]) continue;
    if (pointInRing([x, y], b.ring)) return b.gu;
  }
  return -1;
}
