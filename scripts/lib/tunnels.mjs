// Road tunnels, worked out for the whole city at once (see harvest.mjs).
//
// OSM gives each tunnel's path from portal to portal but not how deep it runs.
// So: the road meets the ground at each portal, and in between the floor runs
// in a smooth line from one portal's height to the other's, while the hill rises
// above it. A tunnel only counts if the ground ends up well above its roof
// somewhere; underpasses and cut-and-cover roads under flat ground are left as
// the dashed surface marking.
import fs from 'node:fs';
import { TUNNELS_PATH } from '../config.mjs';
import { toLocal, setWorkArea, flat, r1, ORIGIN_GRID_XY as ORIGIN } from './geo.mjs';
import { isRoadTunnel, roadWidth } from './osm.mjs';
import { loadTerrain } from './terrain.mjs';

const CACHE = new URL('../../data/tunnels-built.json', import.meta.url);
const SPACING = 12; // meters between points along a tunnel
const MIN_COVER = 8; // meters of hill over the floor, somewhere, for it to be a real tunnel
const MIN_WIDTH = 8;
// Tunnels are drawn at the full width of the road they carry (20 m for a main road),
// wider than a real tube: the roomier interior reads better on foot.
const CELL = 2000; // terrain is sampled in squares this size
// An open cutting can be built outside each portal (a level stretch of road between
// walls, running straight out of the mouth). It is switched off: laid over the real
// approach road it cluttered the entrance rather than tidying it. Set above 0 to try it.
const APPROACH_STEPS = 0; // points of open cutting outside each portal (× SPACING meters)
const MAX_LOWERING = 7; // meters a portal may be dropped below the smoothed ground

const keyOf = (g) => `${g.lat},${g.lon}`;

function build() {
  const ways = JSON.parse(fs.readFileSync(TUNNELS_PATH, 'utf8')).elements.filter(
    (el) => el.type === 'way' && el.geometry && isRoadTunnel(el.tags || {}),
  );

  // How many tunnel ways pass through each map point: an end shared with no other
  // tunnel is a portal, where the road comes out into the open.
  const waysAt = new Map();
  for (const w of ways) for (const k of new Set(w.geometry.map(keyOf))) waysAt.set(k, (waysAt.get(k) || 0) + 1);

  // ---- points along every tunnel, joined into a graph ----
  const nodes = [];
  const byKey = new Map();
  const parent = [];
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const addNode = (x, y, key) => {
    if (key && byKey.has(key)) return byKey.get(key);
    const node = { x, y, links: [], portal: false };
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
  for (const w of ways) {
    const path = [];
    w.geometry.forEach((g, i) => {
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
    for (const g of [w.geometry[0], w.geometry[w.geometry.length - 1]]) {
      if (waysAt.get(keyOf(g)) === 1) byKey.get(keyOf(g)).portal = true;
    }
    if (path.length > 1) {
      // points continuing straight out of each portal end, for the open cutting
      const approach = (end, inner) => {
        if (!end.portal) return [];
        const len = Math.hypot(end.x - inner.x, end.y - inner.y) || 1;
        const ux = (end.x - inner.x) / len;
        const uy = (end.y - inner.y) / len;
        return Array.from({ length: APPROACH_STEPS }, (_, k) => ({ x: end.x + ux * SPACING * (k + 1), y: end.y + uy * SPACING * (k + 1) }));
      };
      paths.push({ way: w, path, before: approach(path[0], path[1]), after: approach(path[path.length - 1], path[path.length - 2]) });
    }
  }

  // ---- ground height above every point (where terrain has been harvested) ----
  const cells = new Map();
  const everyPoint = nodes.concat(...paths.map((p) => p.before), ...paths.map((p) => p.after));
  for (const n of everyPoint) {
    const key = `${Math.floor(n.x / CELL)},${Math.floor(n.y / CELL)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(n);
  }
  for (const [key, list] of cells) {
    const [cx, cy] = key.split(',').map(Number);
    // the square in national-grid meters, with a small margin (work areas are in grid meters)
    const local = { minX: cx * CELL - 60, maxX: (cx + 1) * CELL + 60, minY: cy * CELL - 60, maxY: (cy + 1) * CELL + 60 };
    setWorkArea(toGridBounds(local));
    const terrain = loadTerrain();
    for (const n of list) n.ground = terrain ? terrain.heightAt(n.x, n.y) : null;
  }

  // ---- each portal sits at road level: the ground where its approach begins ----
  for (const { path, before, after } of paths) {
    for (const [portal, outside] of [
      [path[0], before],
      [path[path.length - 1], after],
    ]) {
      if (!outside.length || portal.ground === null || outside.some((p) => p.ground === null)) continue;
      const roadLevel = outside[outside.length - 1].ground;
      portal.mouth = Math.max(portal.ground - MAX_LOWERING, Math.min(portal.ground, roadLevel));
    }
  }

  // ---- floor height: fixed at portals, smoothed in between ----
  const groups = new Map();
  for (const n of nodes) {
    const g = find(n.index);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(n);
  }
  const real = new Set();
  for (const [g, list] of groups) {
    if (list.some((n) => n.ground === null)) continue; // outside the harvested area
    const portals = list.filter((n) => n.portal);
    if (!portals.length) continue;
    for (const n of portals) n.mouth ??= n.ground;
    const mean = portals.reduce((s, n) => s + n.mouth, 0) / portals.length;
    for (const n of list) n.floor = n.portal ? n.mouth : mean;
    // each inside point settles to the weighted average of its neighbors:
    // a straight slope between two portals, a smooth blend where tunnels branch
    for (let pass = 0; pass < 600; pass++) {
      for (const n of list) {
        if (n.portal) continue;
        let sum = 0;
        let weight = 0;
        for (const [m, d] of n.links) {
          sum += m.floor / d;
          weight += 1 / d;
        }
        n.floor = sum / weight;
      }
    }
    if (Math.max(...list.map((n) => n.ground - n.floor)) >= MIN_COVER) real.add(g);
  }

  const tunnels = [];
  for (const { way, path, before, after } of paths) {
    if (!real.has(find(path[0].index))) continue;
    // The open cutting outside a portal: a straight grade from the mouth out to where
    // the road is back on the ground, never rising above the ground itself.
    const cutting = (portal, outside) =>
      outside.map((p, k) => {
        const far = outside[outside.length - 1].ground;
        const grade = portal.floor + ((far - portal.floor) * (k + 1)) / outside.length;
        return { x: p.x, y: p.y, floor: Math.min(p.ground, grade), ground: p.ground, open: 1 };
      });
    const usable = (outside) => outside.length && outside.every((p) => p.ground !== null);
    const points = [
      ...(usable(before) ? cutting(path[0], before).reverse() : []),
      ...path,
      ...(usable(after) ? cutting(path[path.length - 1], after) : []),
    ];
    const along = [0];
    for (let i = 1; i < points.length; i++) along.push(along[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
    tunnels.push({
      name: way.tags['tunnel:name'] || way.tags.name || '',
      id: way.id,
      w: Math.max(MIN_WIDTH, r1(roadWidth(way.tags))),
      pts: flat(points.map((n) => [n.x, n.y])),
      z: points.map((n) => r1(n.floor)), // floor height
      // how much hill is above the floor (0 along the open cuttings, so the ground is cut away there)
      c: points.map((n) => (n.open ? 0 : r1(Math.max(0, n.ground - n.floor)))),
      d: along.map(r1), // meters from the start, for spacing the lights
      o: points.map((n) => (n.open ? 1 : 0)), // 1 = open cutting outside a portal: no roof
    });
  }
  return tunnels;
}

// Local-meter bounds → national-grid bounds, for setWorkArea.
function toGridBounds(local) {
  const [ox, oy] = ORIGIN;
  return { minX: local.minX + ox, maxX: local.maxX + ox, minY: local.minY + oy, maxY: local.maxY + oy };
}

let cached = null;

// All real tunnels in the harvested area. Working them out takes a while (terrain is
// read for every tunnel), so the result is kept until the harvested tunnel file changes.
export function loadTunnels() {
  if (cached) return cached;
  if (!fs.existsSync(TUNNELS_PATH)) return (cached = []);
  const s = fs.statSync(TUNNELS_PATH);
  const stamp = `${s.size}:${Math.round(s.mtimeMs)}:v4`;
  if (fs.existsSync(CACHE)) {
    const saved = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
    if (saved.stamp === stamp) return (cached = saved.tunnels);
  }
  cached = build();
  fs.writeFileSync(CACHE, JSON.stringify({ stamp, tunnels: cached }));
  return cached;
}

// OSM ids of the ways that are real tunnels. Their dashed surface marking is dropped:
// painted on the hillside over the mouth, it looked like the road carried on over the top.
export const realTunnelIds = () => new Set(loadTunnels().map((t) => t.id));

// The pieces of tunnels that pass through (or within a few meters of) a tile.
export function tunnelsIn(bounds) {
  const PAD = 20;
  const inside = (x, y) => x >= bounds.minX - PAD && x <= bounds.maxX + PAD && y >= bounds.minY - PAD && y <= bounds.maxY + PAD;
  const out = [];
  for (const t of loadTunnels()) {
    const n = t.z.length;
    let run = null;
    const flush = () => {
      if (run && run.z.length > 1) out.push(run);
      run = null;
    };
    for (let i = 0; i < n; i++) {
      // keep a point if it, or the one before or after it, is inside
      const keep = [i - 1, i, i + 1].some((k) => k >= 0 && k < n && inside(t.pts[k * 2], t.pts[k * 2 + 1]));
      if (!keep) {
        flush();
        continue;
      }
      if (!run) run = { w: t.w, pts: [], z: [], c: [], d: [], o: [] };
      run.pts.push(t.pts[i * 2], t.pts[i * 2 + 1]);
      run.z.push(t.z[i]);
      run.c.push(t.c[i]);
      run.d.push(t.d[i]);
      run.o.push(t.o[i]);
    }
    flush();
  }
  return out;
}
