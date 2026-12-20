// Raised roads: flyovers, the elevated highways along the Han, the bridges over it.
// Worked out for the whole city at once, from every harvested chunk, because one viaduct
// can run for kilometers.
//
// OSM says "this stretch is a bridge" and gives a stacking order (layer), not a height.
// So heights are inferred:
//   - Where a bridge shares a point with an ordinary road, it is on the ground there.
//   - Away from those points it climbs, no steeper than SLOPE, to a clearance above the
//     ground set by its layer: FIRST meters for the lowest, STACK more for each one above.
//   - It never drops much below the ground level it left (a bridge stays up at bank
//     height when the ground falls away to the river), and its height changes smoothly.
//   - A group of bridges that never gets MIN_RISE above the ground (a culvert, a bridge
//     over a ditch) is not raised at all: it stays an ordinary road.
import fs from 'node:fs';
import { OSM_DIR } from '../config.mjs';
import { toLocal, setWorkArea, flat, r1, ORIGIN_GRID_XY as ORIGIN } from './geo.mjs';
import { isVehicleRoad, roadShade, roadWidth } from './osm.mjs';
import { loadTerrain } from './terrain.mjs';

const CACHE = new URL('../../data/viaducts-built.json', import.meta.url);
const VERSION = 'v3';
const SPACING = 12; // meters between points along a viaduct
const SLOPE = 0.06; // the steepest a ramp climbs
const SAG = 0.03; // how fast a deck may fall below the level of the ground it left
const FIRST = 7; // meters of clearance for a bridge on the lowest level
const STACK = 6; // more for each level above that
const MIN_RISE = 3;
const MIN_WIDTH = 6;
const LIFT = 0.15; // a deck is never lower than this above the ground, so it doesn't flicker through it
const SAME_LEVEL = 2.5; // decks within this many meters of each other in height are one level
const CELL = 2000; // terrain is sampled in squares this size

const keyOf = (g) => `${g.lat},${g.lon}`;
const isBridge = (tags) => tags.bridge && tags.bridge !== 'no' && tags.area !== 'yes' && isVehicleRoad(tags);

function build(files) {
  // ---- every road bridge, and the points where one meets an ordinary road ----
  const bridges = new Map(); // id → way
  const onBridge = new Set(); // every point of every bridge
  const grounded = new Set(); // those shared with a road that is not a bridge
  for (const file of files) {
    const elements = JSON.parse(fs.readFileSync(new URL(file, OSM_DIR), 'utf8')).elements;
    const roads = elements.filter((el) => el.type === 'way' && el.geometry && el.tags?.highway);
    for (const w of roads) {
      w.geometry = w.geometry.filter(Boolean);
      if (!isBridge(w.tags) || w.geometry.length < 2) continue;
      bridges.set(w.id, w);
      for (const g of w.geometry) onBridge.add(keyOf(g));
    }
    // (a road touching a bridge is always in the same file as the point where they touch)
    for (const w of roads) {
      if (isBridge(w.tags) || !isVehicleRoad(w.tags, true)) continue;
      for (const g of w.geometry) if (onBridge.has(keyOf(g))) grounded.add(keyOf(g));
    }
  }

  // ---- points along every bridge, joined into a graph ----
  const nodes = [];
  const byKey = new Map();
  const parent = [];
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const addNode = (x, y, key) => {
    if (key && byKey.has(key)) return byKey.get(key);
    const node = { x, y, links: [], anchor: !!key && grounded.has(key), level: 0 };
    node.index = nodes.push(node) - 1;
    parent.push(node.index);
    if (key) byKey.set(key, node);
    return node;
  };
  const link = (a, b) => {
    const d = Math.hypot(a.x - b.x, a.y - b.y) || 0.01;
    a.links.push([b, d]);
    b.links.push([a, d]);
    parent[find(a.index)] = find(b.index);
  };
  const paths = [];
  for (const way of bridges.values()) {
    const level = Math.max(1, parseFloat(way.tags.layer) || 1);
    const path = [];
    way.geometry.forEach((g, i) => {
      const [x, y] = toLocal(g.lat, g.lon);
      const node = addNode(x, y, keyOf(g));
      if (i > 0) {
        let prev = path[path.length - 1];
        const from = prev;
        const steps = Math.ceil(Math.hypot(node.x - prev.x, node.y - prev.y) / SPACING);
        for (let s = 1; s < steps; s++) {
          const mid = addNode(from.x + ((node.x - from.x) * s) / steps, from.y + ((node.y - from.y) * s) / steps, null);
          link(prev, mid);
          path.push(mid);
          prev = mid;
        }
        if (prev !== node) link(prev, node);
      }
      if (path[path.length - 1] !== node) path.push(node);
    });
    const half = Math.max(MIN_WIDTH, roadWidth(way.tags)) / 2;
    for (const n of path) {
      n.level = Math.max(n.level, level);
      n.half = Math.max(n.half || 0, half);
      (n.ways ||= new Set()).add(way.id);
    }
    if (path.length > 1) paths.push({ way, path, half });
  }

  // ---- the ground under every point (where terrain has been harvested) ----
  const cells = new Map();
  for (const n of nodes) {
    const key = `${Math.floor(n.x / CELL)},${Math.floor(n.y / CELL)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(n);
  }
  for (const [key, list] of cells) {
    const [cx, cy] = key.split(',').map(Number);
    const [ox, oy] = ORIGIN;
    setWorkArea({ minX: cx * CELL - 60 + ox, maxX: (cx + 1) * CELL + 60 + ox, minY: cy * CELL - 60 + oy, maxY: (cy + 1) * CELL + 60 + oy });
    const terrain = loadTerrain();
    for (const n of list) n.ground = terrain ? terrain.heightAt(n.x, n.y) : null;
  }

  // ---- how far each point is, along the bridges, from where they touch the ground ----
  // (and the ground level there)
  const heap = []; // a small priority queue of [distance, node]
  const push = (item) => {
    let i = heap.push(item) - 1;
    while (i > 0 && heap[(i - 1) >> 1][0] > heap[i][0]) {
      [heap[(i - 1) >> 1], heap[i]] = [heap[i], heap[(i - 1) >> 1]];
      i = (i - 1) >> 1;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ; ) {
        let m = i;
        for (const c of [2 * i + 1, 2 * i + 2]) if (c < heap.length && heap[c][0] < heap[m][0]) m = c;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  for (const n of nodes) {
    n.dist = n.anchor ? 0 : Infinity;
    n.left = n.anchor ? n.ground : null; // the ground level at the nearest point of contact
    if (n.anchor) push([0, n]);
  }
  while (heap.length) {
    const [d, n] = pop();
    if (d > n.dist) continue;
    for (const [m, step] of n.links) {
      if (d + step < m.dist) {
        m.dist = d + step;
        m.left = n.left;
        push([m.dist, m]);
      }
    }
  }

  // ---- heights ----
  const groups = new Map();
  for (const n of nodes) {
    const g = find(n.index);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(n);
  }
  const raised = new Set();
  for (const [g, list] of groups) {
    if (list.some((n) => n.ground === null)) continue; // outside the harvested terrain
    for (const n of list) {
      const clear = Math.min(FIRST + (n.level - 1) * STACK, n.dist * SLOPE);
      n.least = n.ground + clear;
      if (n.left !== null) n.least = Math.max(n.least, n.left - SAG * n.dist);
      n.z = n.least;
    }
    // no steeper than SLOPE: a high point holds its neighbors up
    for (let changed = true, pass = 0; changed && pass < 3000; pass++) {
      changed = false;
      for (const order of [list, [...list].reverse()]) {
        for (const n of order) {
          for (const [m, d] of n.links) {
            if (m.z < n.z - SLOPE * d - 1e-6) {
              m.z = n.z - SLOPE * d;
              changed = true;
            }
          }
        }
      }
    }
    // round off the kinks, without dipping under what is needed
    const floor = list.map((n) => n.z);
    for (let pass = 0; pass < 40; pass++) {
      list.forEach((n, i) => {
        let sum = n.z;
        for (const [m] of n.links) sum += m.z;
        n.z = Math.max(floor[i], sum / (n.links.length + 1));
      });
    }
    for (const n of list) n.z = Math.max(n.z, n.ground + LIFT);
    if (Math.max(...list.map((n) => n.z - n.ground)) >= MIN_RISE) raised.add(g);
  }

  // ---- decks lying side by side ----
  // The two carriageways of one road are separate bridges in the map, drawn overlapping
  // or edge to edge. They are brought to one height where they run together, so they make
  // one surface; and (below) neither gets a side wall where the other's deck carries on.
  const SQUARE = 40;
  const squares = new Map();
  const live = nodes.filter((n) => raised.has(find(n.index)));
  for (const n of live) {
    const key = `${Math.floor(n.x / SQUARE)},${Math.floor(n.y / SQUARE)}`;
    if (!squares.has(key)) squares.set(key, []);
    squares.get(key).push(n);
  }
  const around = (x, y) => {
    const found = [];
    for (let gx = Math.floor(x / SQUARE) - 1; gx <= Math.floor(x / SQUARE) + 1; gx++) {
      for (let gy = Math.floor(y / SQUARE) - 1; gy <= Math.floor(y / SQUARE) + 1; gy++) found.push(...(squares.get(`${gx},${gy}`) || []));
    }
    return found;
  };
  const shares = (a, b) => [...a.ways].some((id) => b.ways.has(id));
  for (const n of live) {
    n.beside = around(n.x, n.y).filter((m) => m !== n && !shares(n, m) && Math.abs(m.z - n.z) < SAME_LEVEL && Math.hypot(m.x - n.x, m.y - n.y) < n.half + m.half);
  }
  for (let pass = 0; pass < 30; pass++) {
    for (const n of live) {
      if (n.anchor || !n.beside.length) continue;
      n.z = (n.z + n.beside.reduce((sum, m) => sum + m.z, 0) / n.beside.length) / 2;
    }
  }
  // (that can leave a step where a deck parts from its neighbor: ease those out again,
  // without lifting the points where a bridge meets the ground)
  for (let changed = true, pass = 0; changed && pass < 3000; pass++) {
    changed = false;
    for (const order of [live, [...live].reverse()]) {
      for (const n of order) {
        for (const [m, d] of n.links) {
          if (!m.anchor && m.z < n.z - SLOPE * d - 1e-6) {
            m.z = n.z - SLOPE * d;
            changed = true;
          }
        }
      }
    }
  }
  for (const n of live) n.z = Math.max(n.z, n.ground + LIFT);
  // Is this spot on the deck of some other bridge at about this height?
  const onAnother = (x, y, z, path) => {
    for (const m of around(x, y)) {
      if (Math.abs(m.z - z) > SAME_LEVEL || path.includes(m)) continue;
      for (const [o, d] of m.links) {
        if (o.index < m.index || path.includes(o)) continue;
        const [dx, dy] = [o.x - m.x, o.y - m.y];
        const t = Math.min(1, Math.max(0, ((x - m.x) * dx + (y - m.y) * dy) / (d * d)));
        if (Math.hypot(x - (m.x + dx * t), y - (m.y + dy * t)) < Math.min(m.half, o.half)) return true;
      }
    }
    return false;
  };

  const viaducts = [];
  for (const { way, path, half } of paths) {
    if (!raised.has(find(path[0].index))) continue;
    const t = way.tags;
    const viaduct = {
      id: way.id,
      w: Math.max(MIN_WIDTH, r1(roadWidth(t))),
      s: roadShade(t),
      pts: flat(path.map((n) => [n.x, n.y])),
      z: path.map((n) => r1(n.z)), // height of the road surface
      r: path.map((n) => r1(n.z - n.ground)), // how far that is above the ground
      // which sides have a wall at each point: 1 = the left, 2 = the right, going along
      e: path.map((n, i) => {
        const [a, c] = [path[Math.max(0, i - 1)], path[Math.min(path.length - 1, i + 1)]];
        const len = Math.hypot(c.x - a.x, c.y - a.y) || 1;
        const [lx, ly] = [(-(c.y - a.y) / len) * (half + 0.6), ((c.x - a.x) / len) * (half + 0.6)];
        return (onAnother(n.x + lx, n.y + ly, n.z, path) ? 0 : 1) + (onAnother(n.x - lx, n.y - ly, n.z, path) ? 0 : 2);
      }),
    };
    if (/^(motorway|trunk)/.test(t.highway)) viaduct.wall = 1; // a highway: taller side walls
    viaducts.push(viaduct);
  }
  return viaducts;
}

let cached = null;

// All raised roads in the harvested area. Working them out means reading every chunk, so
// the result is kept until a harvested file changes.
export function loadViaducts() {
  if (cached) return cached;
  if (!fs.existsSync(OSM_DIR)) return (cached = []);
  const files = fs.readdirSync(OSM_DIR).filter((f) => /^\d+_\d+\.json$/.test(f)).sort();
  const stamp = `${VERSION}|${files.map((f) => { const s = fs.statSync(new URL(f, OSM_DIR)); return `${f}:${s.size}:${Math.round(s.mtimeMs)}`; }).join('|')}`;
  if (fs.existsSync(CACHE)) {
    const saved = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
    if (saved.stamp === stamp) return (cached = saved.viaducts);
  }
  cached = build(files);
  fs.writeFileSync(CACHE, JSON.stringify({ stamp, viaducts: cached }));
  return cached;
}

// OSM ids of the ways that are raised. They stay in a tile's list of roads (for the
// small maps and street names) marked `up`, and are left off the ground.
export const viaductIds = () => new Set(loadViaducts().map((v) => v.id));

// The pieces of viaducts that pass through (or within a few meters of) a tile.
export function viaductsIn(bounds) {
  const PAD = 20;
  const inside = (x, y) => x >= bounds.minX - PAD && x <= bounds.maxX + PAD && y >= bounds.minY - PAD && y <= bounds.maxY + PAD;
  const out = [];
  for (const v of loadViaducts()) {
    const n = v.z.length;
    let run = null;
    const flush = () => {
      if (run && run.z.length > 1) out.push(run);
      run = null;
    };
    for (let i = 0; i < n; i++) {
      // keep a point if it, or the one before or after it, is inside
      const keep = [i - 1, i, i + 1].some((k) => k >= 0 && k < n && inside(v.pts[k * 2], v.pts[k * 2 + 1]));
      if (!keep) {
        flush();
        continue;
      }
      if (!run) run = { w: v.w, s: v.s, pts: [], z: [], r: [], e: [], ...(v.wall ? { wall: 1 } : {}) };
      run.pts.push(v.pts[i * 2], v.pts[i * 2 + 1]);
      run.z.push(v.z[i]);
      run.r.push(v.r[i]);
      run.e.push(v.e[i]);
    }
    flush();
  }
  return out;
}
