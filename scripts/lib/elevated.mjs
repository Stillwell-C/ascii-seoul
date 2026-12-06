// Works out which paths are raised above the street, and how high.
//
// The map only says "this is a bridge" and gives a stacking order, not a height,
// so heights here are inferred:
//   - Bridges that touch each other form one deck, at one height.
//   - Where a long deck's loose end meets a street-level path, it ramps down to the street.
//   - A short piece joining the street to a deck is a straight slope between the two.
//   - A deck too short to climb to full height (a bridge over a stream) is left
//     flat as an ordinary road.
//   - Stairs take the height of whatever they join at each end.
import { toLocal, inBounds, flat, r1 } from './geo.mjs';

const DECK_HEIGHT = 6; // meters, for an ordinary footbridge
const HIGH_DECK_HEIGHT = 9; // decks the map stacks above other bridges (the Seun deck, at third-floor level)
const RAMP_SLOPE = 1 / 5; // rise per meter where a deck meets the street
const SPACING = 8; // meters between height samples along a deck
const MIN_DECK_WIDTH = 3;
const STAIR_WIDTH = 2.5;

const keyOf = (g) => `${g.lat},${g.lon}`;

// ways: the OSM road/path ways that will be drawn. widthOf(tags) gives a width in meters.
// Returns the raised pieces and the ids of the ways they replace.
export function elevatedWays(ways, widthOf) {
  const isSteps = (w) => w.tags.highway === 'steps';
  // Only footpaths count as raised walkways. Road bridges (river crossings, flyovers,
  // elevated highways) always stay ordinary roads drawn over whatever they cross.
  const onFoot = (w) => /^(footway|path|pedestrian|cycleway)$/.test(w.tags.highway);
  const isBridge = (w) => !isSteps(w) && onFoot(w) && w.tags.bridge && w.tags.bridge !== 'no';
  const bridges = ways.filter(isBridge);
  const stairs = ways.filter(isSteps);

  const groundKeys = new Set();
  const stairKeys = new Set();
  for (const w of ways) {
    if (isBridge(w)) continue;
    for (const g of w.geometry) (isSteps(w) ? stairKeys : groundKeys).add(keyOf(g));
  }
  const bridgesAt = new Map(); // map point → how many bridges pass through it
  for (const w of bridges) {
    for (const k of new Set(w.geometry.map(keyOf))) bridgesAt.set(k, (bridgesAt.get(k) || 0) + 1);
  }

  // ---- build a graph of points along all bridges, sampled every few meters ----
  const nodes = []; // { x, y, links: [[node, distance]], group, anchor }
  const byKey = new Map();
  const parent = []; // union-find, to group bridges that touch
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));

  const addNode = (x, y, key) => {
    if (key && byKey.has(key)) return byKey.get(key);
    const node = { x, y, links: [], anchor: false };
    node.index = nodes.push(node) - 1;
    parent.push(node.index);
    if (key) byKey.set(key, node);
    return node;
  };
  const link = (a, b) => {
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    a.links.push([b, d]);
    b.links.push([a, d]);
    parent[find(a.index)] = find(b.index);
  };

  const paths = new Map(); // bridge way → its sampled nodes, in order
  for (const w of bridges) {
    const path = [];
    w.geometry.forEach((g, i) => {
      const [x, y] = toLocal(g.lat, g.lon);
      const node = addNode(x, y, keyOf(g));
      if (i > 0) {
        // extra samples between map points, so ramps have somewhere to bend
        let prev = path[path.length - 1];
        const steps = Math.ceil(Math.hypot(node.x - prev.x, node.y - prev.y) / SPACING);
        const from = prev;
        for (let s = 1; s < steps; s++) {
          const mid = addNode(from.x + ((node.x - from.x) * s) / steps, from.y + ((node.y - from.y) * s) / steps, null);
          link(prev, mid);
          path.push(mid);
          prev = mid;
        }
        link(prev, node);
      }
      path.push(node);
    });
    paths.set(w, path);
  }

  // ---- one height per connected deck ----
  const groupHeight = new Map();
  for (const [w, path] of paths) {
    const group = find(path[0].index);
    const high = parseFloat(w.tags.layer) >= 2 ? HIGH_DECK_HEIGHT : DECK_HEIGHT;
    groupHeight.set(group, Math.max(groupHeight.get(group) || 0, high));
  }

  // ---- where decks touch the ground ----
  // A loose end of a deck that meets a street-level path touches the ground there.
  // If the piece is long enough it ramps; if not, the whole piece is a connector slope.
  const connectors = new Map(); // bridge way → index of its ground end (0 or last)
  for (const [w, path] of paths) {
    const length = path.reduce((sum, n, i) => (i ? sum + Math.hypot(n.x - path[i - 1].x, n.y - path[i - 1].y) : 0), 0);
    const rampLength = groupHeight.get(find(path[0].index)) / RAMP_SLOPE;
    [w.geometry[0], w.geometry[w.geometry.length - 1]].forEach((g, end) => {
      const k = keyOf(g);
      if (!groundKeys.has(k) || stairKeys.has(k) || bridgesAt.get(k) !== 1) return;
      if (length >= rampLength) byKey.get(k).anchor = true;
      else if (!connectors.has(w)) connectors.set(w, end === 0 ? 0 : path.length - 1);
      else connectors.set(w, -1); // short and grounded at both ends: a flat span
    });
  }

  // ---- distance from each point to the nearest ground contact, along the deck ----
  for (const n of nodes) n.dist = n.anchor ? 0 : Infinity;
  const queue = nodes.filter((n) => n.anchor);
  while (queue.length) {
    queue.sort((a, b) => b.dist - a.dist);
    const n = queue.pop();
    for (const [m, d] of n.links) {
      if (n.dist + d < m.dist) {
        m.dist = n.dist + d;
        queue.push(m);
      }
    }
  }

  // ---- heights: full deck height, ramping down near ground contacts ----
  const groupPeak = new Map();
  for (const n of nodes) {
    const group = find(n.index);
    n.h = Math.min(groupHeight.get(group), n.dist * RAMP_SLOPE);
    groupPeak.set(group, Math.max(groupPeak.get(group) || 0, n.h));
  }

  const decks = [];
  const used = new Set();

  // Emits a raised strip, split wherever it leaves the area.
  const emit = (points, heights, width, extra = {}) => {
    let run = [];
    const flush = () => {
      if (run.length > 1) decks.push({ w: r1(width), pts: flat(run.map((p) => p.xy)), z: run.map((p) => r1(p.z)), ...extra });
      run = [];
    };
    points.forEach((xy, i) => (inBounds(xy) ? run.push({ xy, z: heights[i] }) : flush()));
    flush();
  };

  // A deck counts as raised only if it reaches its full height somewhere.
  const raised = (node) => {
    const group = find(node.index);
    return groupPeak.get(group) >= groupHeight.get(group);
  };

  for (const [w, path] of paths) {
    if (!raised(path[0])) continue; // stays an ordinary flat bridge
    if (connectors.get(w) === -1) continue;
    used.add(w.id);
    let heights = path.map((n) => n.h);
    if (connectors.has(w)) {
      // straight slope from the street up to wherever the far end sits
      const ground = connectors.get(w);
      const far = ground === 0 ? path.length - 1 : 0;
      heights = path.map((_, i) => (path[far].h * Math.abs(i - ground)) / Math.max(1, path.length - 1));
    }
    emit(path.map((n) => [n.x, n.y]), heights, Math.max(MIN_DECK_WIDTH, widthOf(w.tags)));
  }

  // ---- stairs: straight slope between the heights at their two ends ----
  const heightAt = (g) => {
    const node = byKey.get(keyOf(g));
    return node && raised(node) ? node.h : 0;
  };
  for (const w of stairs) {
    const top = heightAt(w.geometry[0]);
    const bottom = heightAt(w.geometry[w.geometry.length - 1]);
    if (Math.max(top, bottom) < 0.5) continue; // street-level steps stay as a flat path
    used.add(w.id);
    const points = w.geometry.map((g) => toLocal(g.lat, g.lon));
    const along = [0];
    for (let i = 1; i < points.length; i++) {
      along.push(along[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    }
    const total = along[along.length - 1] || 1;
    emit(points, along.map((d) => top + ((bottom - top) * d) / total), STAIR_WIDTH, { steps: 1 });
  }

  return { decks, used };
}
