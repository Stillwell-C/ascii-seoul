// Reads harvested OpenStreetMap data: buildings, roads, water and green areas.
import fs from 'node:fs';
import { OSM_DIR } from '../config.mjs';
import {
  toLocal, cleanRing, signedArea, orient, centroid, pointInRing, inBounds,
  clipPolygon, clipLine, flat, r1, FLOOR_M, estimateHeight,
} from './geo.mjs';
import { elevatedWays } from './elevated.mjs';

export const osmFile = (chunkKey) => new URL(`${chunkKey}.json`, OSM_DIR);

// One harvested chunk (see harvest.mjs).
export function loadOsm(chunkKey) {
  const raw = JSON.parse(fs.readFileSync(osmFile(chunkKey), 'utf8'));
  return { elements: raw.elements, dataDate: raw.osm3s?.timestamp_osm_base || null };
}

// Big shapes such as the Han River are stored as many separate lines that only
// form a closed outline once joined end to end. This joins them.
function stitch(ways) {
  const same = (a, b) => a.lat === b.lat && a.lon === b.lon;
  const closed = (w) => w.length > 3 && same(w[0], w[w.length - 1]);
  const rings = [];
  const open = [];
  for (const w of ways) (closed(w) ? rings : open).push(w);
  while (open.length) {
    let cur = open.pop();
    let grew = true;
    while (grew && !closed(cur)) {
      grew = false;
      for (let i = 0; i < open.length; i++) {
        const w = open[i];
        const end = cur[cur.length - 1];
        if (same(w[0], end)) cur = cur.concat(w.slice(1));
        else if (same(w[w.length - 1], end)) cur = cur.concat(w.slice(0, -1).reverse());
        else if (same(w[w.length - 1], cur[0])) cur = w.concat(cur.slice(1));
        else if (same(w[0], cur[0])) cur = w.slice().reverse().concat(cur.slice(1));
        else continue;
        open.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (closed(cur)) rings.push(cur);
  }
  return rings;
}

const ringOf = (geometry) => cleanRing(geometry.filter(Boolean).map((g) => toLocal(g.lat, g.lon)));
const lineOf = (geometry) => geometry.filter(Boolean).map((g) => toLocal(g.lat, g.lon));

// Returns [{ outer, holes }] for a way or multipolygon relation.
export function polygonsOf(el) {
  if (el.type === 'way') {
    if (!el.geometry) return [];
    const ring = ringOf(el.geometry);
    return ring.length >= 3 ? [{ outer: orient(ring, true), holes: [] }] : [];
  }
  const members = (el.members || []).filter((m) => m.type === 'way' && m.geometry);
  const ringsOf = (role) =>
    stitch(members.filter((m) => (m.role === 'inner') === (role === 'inner')).map((m) => m.geometry.filter(Boolean)))
      .map(ringOf)
      .filter((ring) => ring.length >= 3);
  const outers = ringsOf('outer');
  const inners = ringsOf('inner');
  const polys = outers.map((o) => ({ outer: orient(o, true), holes: [] }));
  for (const inner of inners) {
    const c = centroid(inner);
    const host = polys.find((p) => pointInRing(c, p.outer)) || polys[0];
    if (host) host.holes.push(orient(inner, false));
  }
  return polys;
}

function buildingCandidates(elements) {
  const candidates = [];
  for (const el of elements) {
    const tags = el.tags || {};
    const isPart = 'building:part' in tags && tags['building:part'] !== 'no';
    const isBuilding = 'building' in tags && tags.building !== 'no';
    if (!isPart && !isBuilding) continue;
    for (const poly of polygonsOf(el)) {
      const c = centroid(poly.outer);
      if (!inBounds(c)) continue; // outside everything being built
      candidates.push({ el, tags, poly, c, isPart: isPart && !isBuilding });
    }
  }
  return candidates;
}

// Buildings straight from OSM (the fallback when no V-World file is available).
export function osmBuildings(elements) {
  const candidates = buildingCandidates(elements);

  // A building drawn in detail has an outline plus "parts" (podium, tower, ...).
  // Keep the parts and drop the outline, otherwise the outline hides them.
  const parts = candidates.filter((b) => b.isPart);
  const hasParts = new Set();
  for (const part of parts) {
    for (const b of candidates) {
      if (!b.isPart && pointInRing(part.c, b.poly.outer)) hasParts.add(b);
    }
  }

  const buildings = [];
  const stats = { height: 0, levels: 0, estimate: 0 };
  for (const b of candidates) {
    if (hasParts.has(b)) continue;
    const area = Math.abs(signedArea(b.poly.outer));
    if (area < 4) continue;
    const type = b.tags.building || b.tags['building:part'] || 'yes';
    const tagged = parseFloat(b.tags.height);
    const levels = parseFloat(b.tags['building:levels']);
    let h;
    let src;
    if (tagged > 0) [h, src] = [tagged, 'height'];
    else if (levels > 0) [h, src] = [levels * FLOOR_M, 'levels'];
    else [h, src] = [type === 'roof' ? 4 : estimateHeight(area, b.el.id), 'estimate'];
    let base = parseFloat(b.tags.min_height) || 0;
    if (!base && parseFloat(b.tags['building:min_level']) > 0) base = parseFloat(b.tags['building:min_level']) * FLOOR_M;
    if (base >= h) base = 0;
    stats[src]++;
    const out = { id: b.el.id, h: r1(h), src, rings: [flat(b.poly.outer), ...b.poly.holes.map(flat)], _c: b.c };
    if (levels > 0) out.floors = levels;
    if (type !== 'yes') out.use = type;
    if (base) out.base = r1(base);
    const name = b.tags.name || b.tags['name:ko'];
    if (name) out.name = name;
    if (b.tags['name:en']) out.nameEn = b.tags['name:en'];
    const roof = roofOf(b.tags, h, base);
    if (roof) out.roof = roof;
    buildings.push(out);
  }
  return { buildings, stats };
}

// A shaped roof, where the map records one. { shape, h }: h is how much of the
// building's height the roof takes up. Shapes the app draws: pyramidal, hipped, gabled.
const ROOF_SHAPES = {
  pyramidal: 'pyramidal',
  cone: 'pyramidal',
  hipped: 'hipped',
  'hipped-and-gabled': 'hipped', // the classic palace-hall roof
  mansard: 'hipped',
  dome: 'hipped',
  round: 'hipped',
  gabled: 'gabled',
};
function roofOf(tags, height, base) {
  const shape = ROOF_SHAPES[tags['roof:shape']];
  if (!shape) return null;
  const tagged = parseFloat(tags['roof:height']) || 0;
  const h = Math.min(tagged || (height - base) * 0.4, height - base);
  return h > 0.3 ? { shape, h: r1(h) } : null;
}

// ---------- palaces, gates, shrines, churches ----------
//
// OSM is the better source for historic buildings: it has their outlines and names.
// It rarely has their heights or roofs, so those are filled in from the kind of building.

// height in meters when nothing better is known, and the roof to give it
const HISTORIC_KINDS = {
  city_gate: { h: 12, roof: 'hipped' },
  gate: { h: 6, roof: 'hipped' },
  gatehouse: { h: 6, roof: 'hipped' },
  pavilion: { h: 5, roof: 'hipped' },
  shrine: { h: 8, roof: 'hipped' },
  temple: { h: 9, roof: 'hipped' },
  palace: { h: 9, roof: 'hipped' },
  hanok: { h: 5, roof: 'hipped' },
  hall: { h: 8, roof: 'hipped' }, // palace and shrine halls recognised by name, see below
  cathedral: { h: 25, roof: 'gabled' },
  church: { h: 14, roof: 'gabled' },
  chapel: { h: 8, roof: 'gabled' },
};

function historicKind(tags) {
  const building = tags.building || '';
  if (tags.historic === 'city_gate' || building === 'city_gate') return 'city_gate';
  if (HISTORIC_KINDS[building]) return building;
  if (tags['building:architecture'] === 'hanok') return 'hanok';
  if (/^(castle|gate|shrine|manor)$/.test(tags.historic || '')) return tags.historic === 'gate' ? 'gate' : 'hall';
  // Traditional halls are often tagged only "historic" with a name. Korean hall names end
  // in 전, 당, 문, 각, 루, 정 or 헌 (but 성당 and 교회당 are churches, handled above).
  const name = tags.name || '';
  if ((tags.historic || tags.heritage) && /[전당문각루정헌]$/.test(name) && !/성당$|교회당$|본당$/.test(name)) {
    return /문$/.test(name) ? 'gate' : 'hall';
  }
  return null;
}

// Historic buildings to take from OSM in place of other sources.
// skip: outlines already handled as 3D-modelled landmarks.
// Each result has _outer (its outline) and _tagged (true if OSM itself gave a height).
export function osmHistoric(elements, skip = []) {
  const out = [];
  for (const b of buildingCandidates(elements)) {
    if (b.isPart) continue;
    const kind = historicKind(b.tags);
    if (!kind) continue;
    if (skip.some((outer) => pointInRing(b.c, outer))) continue;
    const spec = HISTORIC_KINDS[kind];
    const tagged = parseFloat(b.tags.height);
    const levels = parseFloat(b.tags['building:levels']);
    const h = tagged > 0 ? tagged : levels > 1 ? levels * FLOOR_M + 3 : spec.h;
    const building = {
      id: b.el.id,
      h: r1(h),
      src: tagged > 0 ? 'height' : 'estimate',
      rings: [flat(b.poly.outer), ...b.poly.holes.map(flat)],
      use: /church|cathedral|chapel/.test(kind) ? kind : `historic ${kind.replace('_', ' ')}`,
      roof: roofOf(b.tags, h, 0) || { shape: spec.roof, h: r1(h * 0.4) },
      _c: b.c,
      _outer: b.poly.outer,
      _tagged: tagged > 0,
    };
    // gates and pavilions are open underneath: you walk through or into them
    if (/^(gate|gatehouse|pavilion)$/.test(kind)) building.open = 1;
    const name = b.tags.name || b.tags['name:ko'];
    if (name) building.name = name;
    if (b.tags['name:en']) building.nameEn = b.tags['name:en'];
    const year = parseInt(b.tags.start_date, 10);
    if (year > 1000 && year < 2100) building.year = year;
    out.push(building);
  }
  return out;
}

// A tower in the sense of a mast or lookout. (A skyscraper can be tagged building=tower,
// as 63 Building is; that is a different tag and keeps its windows.)
const isMast = (tags) => tags.man_made === 'tower' && !(parseFloat(tags['building:levels']) > 3);

// Landmarks that OSM models in 3D: an outline plus stacked "parts" (podium, shaft,
// observation deck, spire...). These replace the plain footprints from other sources.
// Only outlines whose parts are measured and cover most of the outline are used.
export function osmLandmarks(elements) {
  const candidates = buildingCandidates(elements);
  const parts = candidates.filter((b) => b.isPart);
  const landmarks = [];
  for (const outline of candidates) {
    if (outline.isPart) continue;
    const mine = parts.filter((p) => pointInRing(p.c, outline.poly.outer));
    const measured = mine.filter((p) => parseFloat(p.tags.height) > 0 || parseFloat(p.tags['building:levels']) > 0);
    if (measured.length < 2) continue;
    const outlineArea = Math.abs(signedArea(outline.poly.outer));
    const covered = mine.reduce((sum, p) => sum + Math.abs(signedArea(p.poly.outer)), 0);
    if (covered < outlineArea * 0.6) continue;

    const t = outline.tags;
    const name = t.name || t['name:ko'];
    // a tower is a tower even when it is also a tourist attraction (N Seoul Tower)
    const use =
      (isMast(t) ? 'landmark tower' : null) || t.tourism || (t.historic ? `historic ${t.historic}` : null) || (t.building !== 'yes' ? t.building : null);
    const fallback = parseFloat(t.height) || parseFloat(t['building:levels']) * FLOOR_M || 10;
    const buildings = [];
    for (const p of mine) {
      const tagged = parseFloat(p.tags.height);
      const levels = parseFloat(p.tags['building:levels']);
      const h = tagged > 0 ? tagged : levels > 0 ? levels * FLOOR_M : fallback;
      let base = parseFloat(p.tags.min_height) || 0;
      if (!base && parseFloat(p.tags['building:min_level']) > 0) base = parseFloat(p.tags['building:min_level']) * FLOOR_M;
      if (base >= h) base = 0;
      const out = {
        id: p.el.id,
        h: r1(h),
        src: tagged > 0 ? 'height' : levels > 0 ? 'levels' : 'estimate',
        rings: [flat(p.poly.outer), ...p.poly.holes.map(flat)],
        _c: p.c,
      };
      if (base) out.base = r1(base);
      const roof = roofOf(p.tags, h, base);
      if (roof) out.roof = roof;
      if (name) out.name = name;
      if (t['name:en']) out.nameEn = t['name:en'];
      if (use) out.use = use;
      const year = parseInt(t.start_date, 10);
      if (year > 1000 && year < 2100) out.year = year;
      buildings.push(out);
    }
    landmarks.push({ name: name || '(unnamed)', outer: outline.poly.outer, buildings });
  }
  return landmarks;
}

// What OSM knows about named or measured buildings, as points.
// Used to add names (and landmark heights) to buildings from another source.
export function osmBuildingHints(elements) {
  const hints = [];
  for (const b of buildingCandidates(elements)) {
    if (b.isPart) continue;
    const name = b.tags.name || b.tags['name:ko'];
    const height = parseFloat(b.tags.height) || 0;
    const tower = isMast(b.tags); // masts, bell towers, lookouts: no windows
    if (!name && !height && !tower) continue;
    hints.push({
      tower,
      at: b.c,
      area: Math.abs(signedArea(b.poly.outer)),
      name,
      nameEn: b.tags['name:en'],
      height,
      roof: height ? roofOf(b.tags, height, 0) : null, // e.g. a lattice mast that tapers to a point
    });
  }
  return hints.sort((a, b) => b.area - a.area); // bigger buildings claim their match first
}

// width in meters, and a 0..1 "importance" that picks the glyph
const ROADS = {
  motorway: [22, 0.95],
  trunk: [22, 0.95],
  motorway_link: [9, 0.85], // the slip roads on and off the highways
  trunk_link: [9, 0.85],
  primary: [20, 0.95],
  primary_link: [10, 0.85],
  secondary: [14, 0.85],
  secondary_link: [8, 0.75],
  tertiary: [10, 0.65],
  tertiary_link: [7, 0.65],
  unclassified: [6, 0.55],
  residential: [6, 0.55],
  living_street: [5, 0.55],
  service: [4, 0.35],
  pedestrian: [5, 0.45],
  footway: [2, 0.25],
  path: [2, 0.25],
  cycleway: [2, 0.25],
  steps: [2, 0.25],
};

// A road tunnel or underpass for vehicles (not a pedestrian subway or underground arcade).
export const isRoadTunnel = (tags) =>
  tags.tunnel && tags.tunnel !== 'no' && ROADS[tags.highway] && ROADS[tags.highway][1] >= 0.55;

// A road for cars. withLanes: also the service lanes (car parks, driveways).
export const isVehicleRoad = (tags, withLanes = false) => !!ROADS[tags.highway] && (ROADS[tags.highway][1] >= 0.55 || (withLanes && tags.highway === 'service'));
export const roadShade = (tags) => ROADS[tags.highway][1];

const isDrawnRoad = (el) => {
  const tags = el.tags || {};
  if (el.type !== 'way' || !ROADS[tags.highway] || !el.geometry) return false;
  if (isRoadTunnel(tags)) return true; // drawn as a dashed line over whatever it passes under
  return !(tags.tunnel === 'yes' || tags.indoor === 'yes' || parseFloat(tags.layer) < 0);
};

export function roadWidth(tags) {
  const lanes = parseFloat(tags.lanes);
  const base = parseFloat(tags.width) || ROADS[tags.highway][0];
  return lanes > 0 ? Math.max(base, lanes * 3.2) : base;
}

// The roadways cars drive on at ground level, as straight pieces with a half width, for
// finding what stands in them. Left out: footpaths and service lanes (often drawn through
// buildings and car parks), bridges and raised roads (things do stand under those),
// tunnels, and squares.
export function osmCarriageways(elements) {
  const pieces = [];
  for (const el of elements) {
    const tags = el.tags || {};
    const spec = ROADS[tags.highway];
    if (el.type !== 'way' || !spec || !el.geometry || spec[1] < 0.55) continue;
    if (tags.area === 'yes' || tags.covered === 'yes' || parseFloat(tags.layer) > 0) continue;
    if ((tags.bridge && tags.bridge !== 'no') || (tags.tunnel && tags.tunnel !== 'no')) continue;
    const half = roadWidth(tags) / 2;
    const line = lineOf(el.geometry);
    for (let i = 0; i + 1 < line.length; i++) pieces.push({ ax: line[i][0], ay: line[i][1], bx: line[i + 1][0], by: line[i + 1][1], half });
  }
  return pieces;
}

// Raised walkways and their stairs, worked out once for the whole map
// because a deck's height depends on everything it connects to.
export function osmElevated(elements) {
  return elevatedWays(elements.filter((el) => isDrawnRoad(el) && el.tags.area !== 'yes'), roadWidth);
}

// Roads, plazas, water, parks and raised walkways for one tile.
// elevated: the result of osmElevated.
// hidden: ids of ways not to draw at all (real tunnels, which the app builds in 3D instead).
// raised: ids of ways that are viaducts, also built in 3D; they stay in the list, marked `up`.
export function osmLayers(elements, bounds, elevated, hidden = new Set(), raised = new Set()) {
  const { used } = elevated;
  // A walkway belongs to the tile it starts in, and is kept whole.
  const decks = elevated.decks.filter((d) => inBounds([d.pts[0], d.pts[1]], bounds));
  // Lines are kept a little past the tile edge, so a road running along the edge
  // keeps its full width; the app trims the picture exactly at the edge.
  const padded = { minX: bounds.minX - 15, maxX: bounds.maxX + 15, minY: bounds.minY - 15, maxY: bounds.maxY + 15 };
  const roads = [];
  const plazas = [];
  const waterPolys = [];
  const waterWidths = []; // for each of waterPolys: how wide the river is in meters, or 0 for still water
  const waterLines = [];
  const islands = []; // land standing in the water: the holes in water outlines
  const green = [];

  for (const el of elements) {
    const tags = el.tags || {};
    const spec = ROADS[tags.highway];

    if (el.type === 'way' && spec && el.geometry) {
      if (!isDrawnRoad(el) || used.has(el.id) || hidden.has(el.id)) continue;
      if (tags.area === 'yes') {
        const ring = clipPolygon(ringOf(el.geometry), bounds);
        if (ring) plazas.push(flat(ring));
        continue;
      }
      const width = roadWidth(tags);
      const bridge = tags.bridge && tags.bridge !== 'no';
      for (const line of clipLine(lineOf(el.geometry), padded)) {
        const road = { w: r1(width), s: spec[1], pts: flat(line) };
        if (bridge) road.bridge = 1; // drawn over water instead of under it
        if (raised.has(el.id)) road.up = 1; // up in the air: not painted on the ground
        if (isRoadTunnel(tags)) road.tunnel = 1; // drawn dashed, so the road visibly continues
        // the street's name, shown when you walk along it
        if (tags.name) road.name = tags.name;
        if (tags['name:en'] && tags['name:en'] !== tags.name) road.nameEn = tags['name:en'];
        roads.push(road);
      }
    } else if (tags.natural === 'water') {
      // Rivers, streams and canals flow in a channel below their banks; lakes, ponds,
      // reservoirs and the rest are still water lying level with the ground.
      const flowing = /^(river|stream|canal|drain|ditch)$/.test(tags.water || '');
      for (const poly of polygonsOf(el)) {
        const ring = clipPolygon(poly.outer, bounds);
        if (!ring) continue;
        waterPolys.push(flat(ring));
        // Width of the whole outline, not just the part in this tile: for a long shape,
        // about twice its area divided by the distance round it.
        let around = 0;
        poly.outer.forEach(([x, y], i) => {
          const [nx, ny] = poly.outer[(i + 1) % poly.outer.length];
          around += Math.hypot(nx - x, ny - y);
        });
        waterWidths.push(flowing ? Math.max(1, Math.round((2 * Math.abs(signedArea(poly.outer))) / around)) : 0);
        for (const hole of poly.holes) {
          const island = clipPolygon(hole, bounds);
          if (island) islands.push(flat(island));
        }
      }
    } else if (/^(river|stream|canal|drain|ditch)$/.test(tags.waterway || '') && el.type === 'way' && el.geometry && tags.tunnel !== 'yes' && tags.tunnel !== 'culvert') {
      // Just the centerline; where the map has the real outline it comes through as a polygon above.
      const width = parseFloat(tags.width) || (tags.waterway === 'river' ? 12 : 6);
      for (const line of clipLine(lineOf(el.geometry), padded)) waterLines.push({ w: r1(width), pts: flat(line) });
    } else if (tags.leisure === 'park' || tags.natural === 'wood' || /^(grass|forest)$/.test(tags.landuse || '')) {
      for (const poly of polygonsOf(el)) {
        const ring = clipPolygon(poly.outer, bounds);
        if (ring) green.push(flat(ring));
      }
    }
  }

  roads.sort((a, b) => a.s - b.s); // minor roads first, so major roads draw on top
  return { roads, plazas, waterPolys, waterWidths, waterLines, islands, green, decks };
}
