// The grounds of palaces, royal shrines and tombs, and Buddhist temples, as harvested
// from OSM (see harvest.mjs). Used to treat everything standing inside them as traditional.
import fs from 'node:fs';
import { SITES_PATH } from '../config.mjs';
import { pointInRing } from './geo.mjs';
import { polygonsOf } from './osm.mjs';

let cached = null;

// Returns [{ name, ring, box }] in local meters. Empty if sites haven't been harvested.
export function loadSites() {
  if (cached) return cached;
  cached = [];
  if (!fs.existsSync(SITES_PATH)) return cached;
  for (const el of JSON.parse(fs.readFileSync(SITES_PATH, 'utf8')).elements) {
    const tags = el.tags || {};
    // convents and the like are tagged the same way as temple grounds; leave them out
    if (!tags.historic && tags.religion !== 'buddhist') continue;
    for (const poly of polygonsOf(el)) {
      const xs = poly.outer.map((p) => p[0]);
      const ys = poly.outer.map((p) => p[1]);
      cached.push({
        name: tags.name || '',
        ring: poly.outer,
        box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
      });
    }
  }
  return cached;
}

// The site a point stands in, or null.
export function siteAt([x, y]) {
  for (const site of loadSites()) {
    if (x < site.box[0] || x > site.box[2] || y < site.box[1] || y > site.box[3]) continue;
    if (pointInRing([x, y], site.ring)) return site;
  }
  return null;
}
