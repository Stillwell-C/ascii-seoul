// Lays out a race course along real streets: npm run course
//
// A course is described by a handful of points to pass through, in order. This finds
// the way between them along the harvested OpenStreetMap roads (keeping to the proper
// side of divided roads and out of tunnels), and writes the route as one line, with
// checkpoints along it, to public/data/courses/<id>.json for the app to load.
//
// It also measures, every few meters, how much room there is to the buildings on each
// side (from the built tiles, so run `npm run tiles` first). The computer drivers use
// that to know how wide they can take each corner.
import fs from 'node:fs';
import { CHUNK_KM, OUT_DIR, ORIGIN_GRID } from './config.mjs';
import { toGrid } from './lib/geo.mjs';
import { loadOsm, osmFile, roadWidth } from './lib/osm.mjs';
import { loadViaducts } from './lib/viaducts.mjs';
import { decodeTile } from '../src/tilecodec.js';
import { Route } from '../src/rival.js';
import { inRoadway } from '../src/walk.js';

const COURSES = [
  {
    id: 'jongno',
    name: '종로 · 청계천 · 을지로',
    nameEn: 'Jongno–Cheonggyecheon–Euljiro loop',
    // [latitude, longitude], clockwise; the first is the start line, and the route returns to it
    via: [
      [37.5683, 126.9772], // Sejong-daero, northbound, by the Press Center
      [37.5701, 126.983], // Jongno, at Jonggak
      [37.5683, 126.9878], // Samil-daero, southbound, between Jongno and Eulji-ro
      [37.566, 126.982], // Eulji-ro, at Euljiro 1-ga
    ],
  },
  {
    id: 'namsan',
    name: '퇴계로 · 소파로 · 소월로',
    nameEn: 'Namsan foot',
    via: [
      [37.5595, 126.9799], // Toegye-ro, eastbound
      [37.561, 126.9878], // the turn up onto Sopa-ro, at Myeong-dong
      [37.5565, 126.985], // Sopa-ro, winding along the foot of the hill
      [37.5548, 126.9816],
      [37.5577, 126.9763], // Sowol-ro, down to Toegye-ro again (kept out of the alleys)
    ],
  },
  {
    id: 'itaewon',
    name: '이태원로 · 녹사평대로 · 회나무로',
    nameEn: 'Itaewon hills',
    via: [
      [37.5345, 126.9934], // Itaewon-ro, westbound
      [37.5384, 126.9868], // Noksapyeong-daero, north to Hoenamu-ro
      [37.5397, 126.9915], // Hoenamu-ro, over the hill
      [37.5409, 126.9968], // Hoenamu-ro
      [37.5377, 127.0013], // Itaewon-ro, back from Hannam
    ],
  },
  {
    id: 'seongbuk',
    name: '대사관로 · 선잠로 · 성북로',
    nameEn: 'Seongbuk-dong hillside',
    via: [
      [37.6005, 126.9951], // Daesagwan-ro, climbing past the embassies
      [37.5983, 126.9973], // Seonjam-ro, back down
      [37.5947, 126.9941], // Seongbuk-ro, westbound
    ],
  },
  {
    id: 'inwangsan',
    name: '인왕산로 · 창의문로 · 자하문로',
    nameEn: 'Inwangsan mountain road',
    via: [
      [37.5789, 126.963], // Inwangsan-ro, north along the mountain
      [37.5878, 126.9643],
      [37.5864, 126.9728], // Changuimun-ro, down from the gate
      [37.5801, 126.9712], // Jahamun-ro, southbound
    ],
  },
  {
    id: 'sangdo',
    name: '상도터널 · 상도로 · 노량진로',
    nameEn: 'Sangdo tunnel',
    tunnels: true, // the route may use tunnels
    via: [
      [37.5108, 126.9533], // Yangnyeong-ro, south through Sangdo tunnel
      [37.5062, 126.9507],
      [37.5051, 126.9401], // Sangdo-ro, westbound
      [37.511, 126.9402], // Jangseungbaegi-ro, north
      [37.5128, 126.9518], // Noryangjin-ro, east to the tunnel again
    ],
  },
  {
    id: 'nangok',
    name: '난곡터널 · 난곡로 · 호암로',
    nameEn: 'Nangok long run',
    tunnels: true,
    via: [
      [37.4784, 126.9211], // Nangok tunnel
      [37.4617, 126.919], // Nangok-ro, winding south
      [37.4519, 126.9207], // Hoam-ro, and back through Sanbok tunnel
    ],
  },
  {
    id: 'gangnam',
    name: '강남대로 · 봉은사로 · 테헤란로',
    nameEn: 'Gangnam block',
    via: [
      [37.5012, 127.0263], // Gangnam-daero, northbound, above Gangnam station
      [37.5059, 127.0295], // Bongeunsa-ro, eastbound
      [37.50694, 127.0401], // Eonju-ro, southbound
      [37.5007, 127.0365], // Teheran-ro, westbound, at Yeoksam
    ],
  },
  {
    id: 'gwanghwamun',
    name: '세종대로 · 율곡로 · 종로',
    nameEn: 'Gwanghwamun loop',
    via: [
      [37.573, 126.977], // Sejong-daero, northbound, toward Gwanghwamun
      [37.5759, 126.9815], // Yulgok-ro, eastbound, past the palace wall
      [37.5701, 126.98], // Jongno, westbound
    ],
  },
  // Street runs: no points to pass through. The route is found by wandering the main
  // streets round a spot, turning at junctions, and keeping the lap with the most turns
  // (see wander below). The same every time: the wandering is seeded by the name.
  { id: 'hongdae', name: '홍대 · 합정 · 상수', nameEn: 'Hongdae street run', wander: { center: [37.554, 126.923], radius: 1100, length: 3600 } },
  { id: 'yeouido', name: '여의도', nameEn: 'Yeouido street run', wander: { center: [37.525, 126.925], radius: 1100, length: 3800 } },
  { id: 'jamsil', name: '잠실 · 방이 · 송파', nameEn: 'Jamsil street run', wander: { center: [37.508, 127.108], radius: 1200, length: 4000 } },
  { id: 'nowon', name: '노원 · 상계 · 중계', nameEn: 'Nowon street run', wander: { center: [37.654, 127.064], radius: 1200, length: 3800 } },
  { id: 'mokdong', name: '목동 · 오목교', nameEn: 'Mok-dong street run', wander: { center: [37.527, 126.872], radius: 1200, length: 3800 } },
];

const CHECKPOINT_SPACING = 320; // meters, roughly
const MAP_MARGIN = 450; // meters of surroundings kept for the small map of a circuit
const listed = []; // the circuits made, for the app's race menu
const SNAP = 45; // meters: how far a "pass through" point may be from the road it means

// The raised roads (see lib/viaducts.mjs), and how wide each is: OSM way id → meters
const raisedWidth = new Map(loadViaducts().map((v) => [v.id, v.w]));

// How much a meter of each kind of road counts for when choosing a route. Big roads are preferred.
const COST = { motorway: 1.6, trunk: 1, primary: 1, secondary: 1.1, tertiary: 1.4, unclassified: 2.5, residential: 3, motorway_link: 2, trunk_link: 1.3, primary_link: 1.3, secondary_link: 1.4, tertiary_link: 1.6 };

const local = (lat, lon) => {
  const [x, y] = toGrid(lat, lon);
  return [x - ORIGIN_GRID[0], y - ORIGIN_GRID[1]];
};
const r1 = (v) => Math.round(v * 10) / 10;
// link roads (slip roads) aren't in the app's table of road widths
const width = (tags) => (/_link$/.test(tags.highway) ? Math.max(4, (parseFloat(tags.lanes) || 1) * 3.2) : roadWidth(tags));

// A lap as one line of points: [x, y, ...]
const lapLine = (lap) => [lap.start, ...lap.route.map((r) => r.node)].flatMap((n) => [r1(n.x), r1(n.y)]);
// How many points of a route have under 6 m between the buildings (or trees) either side.
const tightSpots = (room) => {
  let count = 0;
  for (let i = 0; i < room.length; i += 2) if (room[i] + room[i + 1] < 6) count++;
  return count;
};

// A small repeatable random number maker.
function seeded(text) {
  let a = 2166136261;
  for (const ch of text) a = Math.imul(a ^ ch.charCodeAt(0), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Finds street-race laps: wanders the main streets within `radius` of `center`, going
// straight for a block or two and then turning at a junction, never using a street
// twice, until it has gone far enough and can get back to where it began. Thousands of
// such wanders are tried; the ones with the most turns per kilometer (both left and
// right, and no long straights) are returned, best first.
function wander(course, nodes, ways) {
  const { center, radius, length: target } = course.wander;
  const [cx, cy] = local(...center);
  const random = seeded(course.id);
  const inside = (n) => Math.hypot(n.x - cx, n.y - cy) <= radius;
  // streets worth racing on: the main ones, and lesser ones if they are wide
  const usable = (edge) => (ways.get(edge.way).main || ways.get(edge.way).w >= 8) && inside(edge.to);
  const heading = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
  const turnBy = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
  const starts = [...nodes.values()].filter((n) => inside(n) && Math.hypot(n.x - cx, n.y - cy) < radius * 0.6 && n.out.some(usable));

  // The turns along a closed path of nodes: bends of over 55 degrees, taken together where
  // a junction is drawn as several short pieces.
  const measure = (path) => {
    let lefts = 0;
    let rights = 0;
    let straight = 0;
    let run = 0;
    let bend = 0;
    let since = 0;
    for (let i = 1; i < path.length; i++) {
      const [a, b, c] = [path[i - 1], path[i], path[i + 1 < path.length ? i + 1 : 1]];
      const step = Math.hypot(b.x - a.x, b.y - a.y);
      run += step;
      since += step;
      if (since > 30) bend = 0; // a new bend, not more of the last one
      const by = turnBy(heading(a, b), heading(b, c));
      if (Math.abs(by) > 0.12) {
        bend += by;
        since = 0;
      }
      if (Math.abs(bend) > 0.96) {
        if (bend > 0) lefts++;
        else rights++;
        straight = Math.max(straight, run);
        run = 0;
        bend = 0;
      }
    }
    return { lefts, rights, straight: Math.max(straight, run) };
  };

  // The shortest way from one node to another along usable streets, keeping off `used` nodes.
  const wayBack = (from, to, used) => {
    const best = new Map([[from, { cost: 0, prev: null, way: null }]]);
    const queue = [[0, from]];
    const done = new Set();
    while (queue.length) {
      queue.sort((a, b) => b[0] - a[0]);
      const [cost, node] = queue.pop();
      if (node === to) break;
      if (done.has(node) || cost > target * 0.4) continue;
      done.add(node);
      for (const edge of node.out) {
        if (!usable(edge) || (used.has(edge.to) && edge.to !== to)) continue;
        const next = cost + edge.length;
        if (!best.has(edge.to) || next < best.get(edge.to).cost) {
          best.set(edge.to, { cost: next, prev: node, way: edge.way });
          queue.push([next, edge.to]);
        }
      }
    }
    if (!best.has(to) || !best.get(to).prev) return null;
    const route = [];
    for (let node = to; node !== from; node = best.get(node).prev) route.push({ node, way: best.get(node).way });
    return route.reverse();
  };

  const laps = [];
  const tally = { tried: 0, far: 0, deadEnd: 0, noWayBack: 0, length: 0, turns: 0 };
  const cell = (n) => `${Math.floor(n.x / 45)},${Math.floor(n.y / 45)}`;
  for (let attempt = 0; attempt < 20000 && starts.length; attempt++) {
    tally.tried++;
    const start = starts[Math.floor(random() * starts.length)];
    const used = new Set([start]);
    // Where the lap has been, in 45 m squares, and how far along it was then: it may not come
    // back alongside an earlier stretch (the other side of a divided road counts as the same street).
    const been = new Map([[cell(start), 0]]);
    const fresh = (n, at) => {
      const [gx, gy] = [Math.floor(n.x / 45), Math.floor(n.y / 45)];
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const when = been.get(`${gx + dx},${gy + dy}`);
        if (when !== undefined && at - when > 160) return false;
      }
      return true;
    };
    const route = [];
    let [node, came, gone, sinceTurn, lastTurn] = [start, null, 0, 0, 0];
    while (gone < target * 0.75) {
      const open = (e) => usable(e) && !used.has(e.to) && fresh(e.to, gone);
      // (not into a street with no way on)
      const options = node.out.filter((e) => open(e) && e.to.out.some((f) => f.to !== node && usable(f) && !used.has(f.to))).map((e) => ({ e, by: came === null ? 0 : turnBy(came, heading(node, e.to)) })).filter((o) => Math.abs(o.by) < 2.6);
      if (!options.length) break;
      const ahead = options.filter((o) => Math.abs(o.by) < 0.6).sort((a, b) => Math.abs(a.by) - Math.abs(b.by))[0];
      const turns = options.filter((o) => Math.abs(o.by) > 0.96 && Math.abs(o.by) < 2.2);
      let pick;
      if (turns.length && ((sinceTurn > 110 && random() < 0.7) || sinceTurn > 380 || !ahead)) {
        // (more often the other way from the last turn: a zigzag, not a spiral)
        // Which turn: near the edge of the area, the one back toward the middle; late in the lap,
        // the one toward the start; otherwise more often the other way from the last turn (a
        // zigzag, not a spiral).
        const toward = (o, x, y) => Math.cos(turnBy(heading(node, o.e.to), Math.atan2(y - node.y, x - node.x)));
        const other = turns.filter((o) => Math.sign(o.by) !== lastTurn);
        if (Math.hypot(node.x - cx, node.y - cy) > radius * 0.7) pick = turns.slice().sort((a, b) => toward(b, cx, cy) - toward(a, cx, cy))[0];
        else if (gone > target * 0.5 && random() < 0.7) pick = turns.slice().sort((a, b) => toward(b, start.x, start.y) - toward(a, start.x, start.y))[0];
        else pick = other.length && random() < 0.65 ? other[Math.floor(random() * other.length)] : turns[Math.floor(random() * turns.length)];
      } else pick = ahead || options[Math.floor(random() * options.length)];
      if (Math.abs(pick.by) > 0.96) {
        sinceTurn = 0;
        lastTurn = Math.sign(pick.by);
      }
      came = heading(node, pick.e.to);
      gone += pick.e.length;
      sinceTurn += pick.e.length;
      node = pick.e.to;
      used.add(node);
      if (!been.has(cell(node))) been.set(cell(node), gone);
      route.push({ node, way: pick.e.way });
    }
    if (gone >= target * 0.75 && Math.hypot(node.x - start.x, node.y - start.y) > target * 0.3) tally.far++;
    if (gone < target * 0.75 || Math.hypot(node.x - start.x, node.y - start.y) > target * 0.3) {
      tally.deadEnd++;
      continue;
    }
    const back = wayBack(node, start, used);
    if (!back) {
      tally.noWayBack++;
      continue;
    }
    route.push(...back);
    const path = [start, ...route.map((r) => r.node)];
    let length = 0;
    for (let i = 1; i < path.length; i++) length += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
    if (length < target * 0.8 || length > target * 1.4) {
      tally.length++;
      continue;
    }
    // no doubling back on itself where the lap closes
    if (Math.abs(turnBy(heading(path.at(-2), start), heading(start, path[1]))) > 2.4) continue;
    const { lefts, rights, straight } = measure(path);
    if (Math.min(lefts, rights) < 2 || lefts + rights < 8 || straight > 650) {
      tally.turns++;
      continue;
    }
    laps.push({ start, route, cost: length, lefts, rights, straight, score: (lefts + rights) / (length / 1000) - straight / 400 });
  }
  console.log(`  (wandered ${tally.tried} times: ${tally.deadEnd} got stuck (${tally.far} of them ended too far from the start), ${tally.noWayBack} found no way back, ${tally.length} the wrong length, ${tally.turns} too few turns or too long a straight, ${laps.length} kept)`);
  laps.sort((a, b) => b.score - a.score);
  // (near-identical laps crowd the top: keep ones that differ in where they start or how long they are)
  const kept = [];
  for (const lap of laps) if (kept.length < 10 && !kept.some((k) => Math.abs(k.cost - lap.cost) < 40)) kept.push(lap);
  return kept;
}

function build(course) {
  // every harvested chunk within a kilometer of the points
  const keys = new Set();
  for (const [lat, lon] of course.via || [course.wander.center]) {
    const [gx, gy] = toGrid(lat, lon);
    for (const dx of [-1000, 1000]) for (const dy of [-1000, 1000]) {
      const size = CHUNK_KM * 1000;
      const key = `${(Math.floor((gx + dx) / size) * size) / 1000}_${(Math.floor((gy + dy) / size) * size) / 1000}`;
      if (fs.existsSync(osmFile(key))) keys.add(key);
    }
  }

  // The road network: a node for each point where roads meet or bend.
  const nodes = new Map(); // id -> { x, y, out: [{ to, cost, length, way }] }
  const ways = new Map();
  for (const key of keys) {
    for (const el of loadOsm(key).elements) {
      const tags = el.tags || {};
      if (el.type !== 'way' || !COST[tags.highway] || !el.geometry || !el.nodes || ways.has(el.id)) continue;
      const tunnel = tags.tunnel && tags.tunnel !== 'no';
      // (tunnels only for a circuit that asks for them)
      if (((tunnel || parseFloat(tags.layer) < 0) && !(tunnel && course.tunnels)) || tags.area === 'yes' || tags.access === 'private') continue;
      ways.set(el.id, { name: tags.name || '', nameEn: tags['name:en'] || '', w: width(tags), big: COST[tags.highway] <= 1.4 || !!course.small, main: COST[tags.highway] <= 1.4, tunnel: !!tunnel, up: raisedWidth.get(el.id) || 0, pts: el.geometry.flatMap((g) => local(g.lat, g.lon).map(Math.round)) });
      const oneway = tags.oneway === 'yes' || tags.oneway === '1' || tags.highway === 'motorway' || tags.junction === 'roundabout' ? 1 : tags.oneway === '-1' ? -1 : 0;
      el.nodes.forEach((id, i) => {
        if (!el.geometry[i]) return;
        if (!nodes.has(id)) {
          const [x, y] = local(el.geometry[i].lat, el.geometry[i].lon);
          nodes.set(id, { id, x, y, out: [], big: false });
        }
        if (ways.get(el.id).big) nodes.get(id).big = true;
      });
      for (let i = 0; i < el.nodes.length - 1; i++) {
        const a = nodes.get(el.nodes[i]);
        const b = nodes.get(el.nodes[i + 1]);
        if (!a || !b) continue;
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        const cost = length * COST[tags.highway];
        if (oneway >= 0) a.out.push({ to: b, cost, length, way: el.id });
        if (oneway <= 0) b.out.push({ to: a, cost, length, way: el.id });
      }
    }
  }

  // Main-road nodes near each point to pass through. Which of them (which side of a
  // divided road) is left to the route: whichever makes the trip shortest.
  const stops = (course.via || []).map(([lat, lon]) => {
    const [x, y] = local(lat, lon);
    const near = [...nodes.values()].filter((n) => n.big && Math.hypot(n.x - x, n.y - y) < SNAP);
    if (!near.length) throw new Error(`${course.id}: no main road within ${SNAP} m of ${lat}, ${lon}`);
    return near;
  });

  // Cheapest way from any of `from` (each with a head start cost) to each of `to`.
  function reach(from, to) {
    const best = new Map(); // node -> { cost, via: edge, prev: node }
    const queue = [];
    for (const [node, cost] of from) {
      best.set(node, { cost, prev: null, way: null });
      queue.push([cost, node]);
    }
    const wanted = new Set(to);
    const done = new Set();
    while (queue.length) {
      queue.sort((a, b) => b[0] - a[0]); // small network: a sorted list is quick enough
      const [cost, node] = queue.pop();
      if (done.has(node)) continue;
      done.add(node);
      wanted.delete(node);
      if (!wanted.size) break;
      for (const edge of node.out) {
        const next = cost + edge.cost;
        if (!best.has(edge.to) || next < best.get(edge.to).cost) {
          best.set(edge.to, { cost: next, prev: node, way: edge.way });
          queue.push([next, edge.to]);
        }
      }
    }
    return best;
  }

  // Try each possible start node, go round through every stop and back to it, keep the best lap.
  let lap = null;
  if (course.wander) {
    // the laps with the most turns, best first: take the first that isn't squeezed between buildings
    const found = wander(course, nodes, ways);
    lap = found.find((one) => tightSpots(roomBeside(lapLine(one))) <= 3) || null;
    if (lap) console.log(`  (street run: ${lap.lefts} left turns, ${lap.rights} right, longest straight ${Math.round(lap.straight)} m; choice ${found.indexOf(lap) + 1} of ${found.length})`);
  }
  for (const start of stops[0] || []) {
    let from = new Map([[start, 0]]);
    const legs = [];
    let ok = true;
    for (let i = 1; i <= stops.length && ok; i++) {
      const to = i === stops.length ? [start] : stops[i];
      const best = reach(from, to);
      legs.push(best);
      from = new Map(to.filter((n) => best.has(n) && best.get(n).prev).map((n) => [n, best.get(n).cost]));
      ok = from.size > 0;
    }
    if (!ok || !from.has(start)) continue;
    const cost = from.get(start);
    if (lap && cost >= lap.cost) continue;
    // walk the legs backwards to recover the route
    const route = [];
    let node = start;
    for (let i = legs.length - 1; i >= 0; i--) {
      while (legs[i].get(node).prev) {
        route.push({ node, way: legs[i].get(node).way });
        node = legs[i].get(node).prev;
      }
    }
    route.reverse();
    lap = { cost, start, route };
  }
  if (!lap) throw new Error(`${course.id}: no route joins the points`);

  // The line: start node, then each node reached (the last is the start again).
  const points = [{ x: lap.start.x, y: lap.start.y, way: lap.route[0].way }, ...lap.route.map(({ node, way }) => ({ x: node.x, y: node.y, way }))];
  const line = [];
  const lineWay = [];
  for (const p of points) {
    const n = line.length;
    if (n && Math.hypot(p.x - line[n - 2], p.y - line[n - 1]) < 1.5) continue; // drop near-duplicates
    line.push(r1(p.x), r1(p.y));
    lineWay.push(p.way);
  }
  const along = [0]; // distance from the start to each point of the line
  for (let i = 2; i < line.length; i += 2) along.push(along.at(-1) + Math.hypot(line[i] - line[i - 2], line[i + 1] - line[i - 1]));
  const length = along.at(-1);

  // Checkpoints evenly round the lap; the first is the start and finish line.
  const count = Math.max(3, Math.round(length / CHECKPOINT_SPACING));
  const checkpoints = [];
  for (let c = 0; c < count; c++) {
    const d = (c / count) * length;
    let i = 0;
    while (i < along.length - 2 && along[i + 1] < d) i++;
    const t = (d - along[i]) / (along[i + 1] - along[i] || 1);
    const [ax, ay, bx, by] = [line[i * 2], line[i * 2 + 1], line[i * 2 + 2], line[i * 2 + 3]];
    const span = Math.hypot(bx - ax, by - ay) || 1;
    checkpoints.push({ x: r1(ax + (bx - ax) * t), y: r1(ay + (by - ay) * t), dx: +((bx - ax) / span).toFixed(3), dy: +((by - ay) / span).toFixed(3), w: r1(ways.get(lineWay[i + 1]).w), at: Math.round(d) });
  }

  // the streets in the order driven, for checking the route by eye
  const streets = [];
  for (const id of lineWay) {
    const name = ways.get(id).nameEn || ways.get(id).name;
    if (name && streets.at(-1) !== name) streets.push(name);
  }

  // the stretches of the route that run in tunnels, or on raised roads between their side
  // walls: [x0, y0, x1, y1, half width]
  const bores = [];
  for (let i = 1; i < lineWay.length; i++) {
    const way = ways.get(lineWay[i]);
    if (way.tunnel || way.up) bores.push([line[i * 2 - 2], line[i * 2 - 1], line[i * 2], line[i * 2 + 1], way.up ? way.up / 2 : way.w / 2]);
  }
  const room = roomBeside(line, bores);
  let shut = 0;
  for (let i = 0; i < room.length; i += 2) if (room[i] + room[i + 1] < 4) shut++;
  if (shut) console.log(`  WARNING: ${shut} points of the route have under 4 m between buildings`);
  // The main roads round about, for drawing a small map of the circuit: [[x, y, ...], ...]
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < line.length; i += 2) {
    box[0] = Math.min(box[0], line[i] - MAP_MARGIN);
    box[1] = Math.min(box[1], line[i + 1] - MAP_MARGIN);
    box[2] = Math.max(box[2], line[i] + MAP_MARGIN);
    box[3] = Math.max(box[3], line[i + 1] + MAP_MARGIN);
  }
  const map = [];
  for (const way of ways.values()) {
    if (!way.big) continue;
    let inside = false;
    for (let i = 0; i < way.pts.length; i += 2) if (way.pts[i] >= box[0] && way.pts[i] <= box[2] && way.pts[i + 1] >= box[1] && way.pts[i + 1] <= box[3]) inside = true;
    if (inside) map.push(way.pts);
  }
  const out = { id: course.id, name: course.name, nameEn: course.nameEn, length: Math.round(length), streets, line, checkpoints, room, map };
  listed.push({ id: course.id, name: course.name, nameEn: course.nameEn, length: Math.round(length) });
  fs.mkdirSync(new URL('courses/', OUT_DIR), { recursive: true });
  fs.writeFileSync(new URL(`courses/${course.id}.json`, OUT_DIR), JSON.stringify(out));
  console.log(`${course.id}: ${Math.round(length)} m, ${checkpoints.length} checkpoints, ${line.length / 2} points`);
  console.log(`  ${streets.join(' → ')}`);
  // how winding it is: degrees turned per kilometer
  let turned = 0;
  for (let i = 2; i < line.length - 2; i += 2) {
    const bend = Math.atan2(line[i + 3] - line[i + 1], line[i + 2] - line[i]) - Math.atan2(line[i + 1] - line[i - 1], line[i] - line[i - 2]);
    turned += Math.abs(Math.atan2(Math.sin(bend), Math.cos(bend)));
  }
  console.log(`  ${Math.round((turned * 180) / Math.PI / (length / 1000))}° of turning per km`);
}

// For each point of the route as the app resamples it (see Route in src/rival.js): meters of
// open road to the left and to the right before a building, up to ROOM_LIMIT. [left, right, ...]
const ROOM_LIMIT = 16;
const BEYOND = 3.5; // meters of rough ground beside the paving that the racing line may use
const TREE_REACH = 4.5; // a tree this close to a probe's path (to either side of it) ends the room there
// Tiles read so far, kept between circuits.
const loaded = new Map(); // tile key -> its solid buildings, each with a box round it
const allTrees = []; // street trees of the tiles loaded so far
const allPieces = []; // and their roads, as straight pieces
const allPlazas = []; // and paved squares
let tileIndex = null;

function roomBeside(line, bores = []) {
  tileIndex ||= JSON.parse(fs.readFileSync(new URL('index.json', OUT_DIR), 'utf8'));
  const index = tileIndex;
  const buildingsAt = (x, y) => {
    const tile = index.tiles.find((t) => x >= t.bounds.minX && x < t.bounds.maxX && y >= t.bounds.minY && y < t.bounds.maxY);
    if (!tile) return [];
    if (!loaded.has(tile.key)) {
      const data = decodeTile(fs.readFileSync(new URL(`tiles/${tile.key}.bin`, OUT_DIR)));
      const trees = [];
      // (trees out in the roadway aren't solid in the app: see addTile in src/walk.js)
      const pieces = [];
      for (const road of data.roads || []) {
        if (road.up) continue; // overhead: not paving on the ground
        for (let i = 0; i < road.pts.length - 2; i += 2) pieces.push({ ax: road.pts[i], ay: road.pts[i + 1], bx: road.pts[i + 2], by: road.pts[i + 3], half: road.w / 2 + 0.5 });
      }
      for (let i = 0; i < (data.trees?.pts.length || 0); i += 2) {
        if (!inRoadway(data.trees.pts[i], data.trees.pts[i + 1], pieces)) trees.push([data.trees.pts[i], data.trees.pts[i + 1]]);
      }
      allTrees.push(...trees);
      allPieces.push(...pieces);
      for (const ring of data.plazas || []) allPlazas.push(ring);
      loaded.set(
        tile.key,
        data.buildings
          .filter((b) => !((b.base || 0) > 3) && !b.open) // the ones that block a car: see walk.js
          .map((b) => {
            const ring = b.rings[0];
            const box = [Infinity, Infinity, -Infinity, -Infinity];
            for (let i = 0; i < ring.length; i += 2) {
              box[0] = Math.min(box[0], ring[i]);
              box[1] = Math.min(box[1], ring[i + 1]);
              box[2] = Math.max(box[2], ring[i]);
              box[3] = Math.max(box[3], ring[i + 1]);
            }
            return { rings: b.rings, box };
          }),
      );
    }
    return loaded.get(tile.key);
  };
  const inRing = (x, y, ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      if (ring[i + 1] > y !== ring[j + 1] > y && x < ((ring[j] - ring[i]) * (y - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]) inside = !inside;
    }
    return inside;
  };
  const solid = (x, y) =>
    buildingsAt(x, y).some((b) => x >= b.box[0] && x <= b.box[2] && y >= b.box[1] && y <= b.box[3] && inRing(x, y, b.rings[0]) && !b.rings.slice(1).some((hole) => inRing(x, y, hole)));

  // Is a point on paving (a road or a square)? The pieces near the route are few enough to check each.
  const paved = (x, y) => {
    for (const p of allPieces) {
      if (Math.abs(p.ax - x) > 80 || Math.abs(p.ay - y) > 80) continue;
      const dx = p.bx - p.ax;
      const dy = p.by - p.ay;
      const t = Math.min(1, Math.max(0, ((x - p.ax) * dx + (y - p.ay) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(x - (p.ax + dx * t), y - (p.ay + dy * t)) <= p.half) return true;
    }
    return allPlazas.some((ring) => inRing(x, y, ring));
  };

  const route = new Route(line);
  const room = [];
  for (let i = 0; i < route.count; i++) {
    const j = route.wrap(i + 1);
    const [tx, ty] = [route.x[j] - route.x[i], route.y[j] - route.y[i]];
    const span = Math.hypot(tx, ty) || 1;
    // in a tunnel or on a raised road: its own walls, whatever stands above or below
    const bore = bores.find(([ax, ay, bx, by]) => {
      const [dx, dy] = [bx - ax, by - ay];
      const t = Math.min(1, Math.max(0, ((route.x[i] - ax) * dx + (route.y[i] - ay) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(route.x[i] - ax - dx * t, route.y[i] - ay - dy * t) < 3;
    });
    if (bore) {
      room.push(bore[4], bore[4]);
      continue;
    }
    for (const side of [1, -1]) {
      let d = 0;
      const [nx, ny] = [(-ty / span) * side, (tx / span) * side];
      while (d < ROOM_LIMIT && !solid(route.x[i] + nx * d, route.y[i] + ny * d)) d += 0.5;
      // a tree standing beside this stretch, nearer than the building
      for (const [ax, ay] of allTrees) {
        const [dx, dy] = [ax - route.x[i], ay - route.y[i]];
        const out = dx * nx + dy * ny;
        if (out > 0 && out < d && Math.abs((dx * tx + dy * ty) / span) <= TREE_REACH) d = out;
      }
      // The rough ground beside the road is slow: only BEYOND meters of it count as room, enough
      // to clip a corner but not to wander off across country.
      let onto = 0;
      while (onto < d && paved(route.x[i] + nx * (onto + 0.5), route.y[i] + ny * (onto + 0.5))) onto += 0.5;
      d = Math.min(d, onto + BEYOND);
      room.push(Math.round(d * 2) / 2);
    }
  }
  return room;
}

const only = process.env.ONLY ? process.env.ONLY.split(',') : null; // ONLY=id,id builds just those (and leaves the list alone)
for (const course of COURSES) {
  if (only && !only.includes(course.id)) continue;
  try {
    build(course);
  } catch (error) {
    console.log(String(error));
  }
}
if (!only) fs.writeFileSync(new URL('courses/index.json', OUT_DIR), JSON.stringify(listed));
