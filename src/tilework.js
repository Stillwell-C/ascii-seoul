// Turns a tile's data into the raw numbers the graphics card needs: every triangle of
// every building, road and tunnel. This is the slow part of loading a tile, so it runs
// in a background worker (tileworker.js) and nothing here touches the page or the
// graphics card. city.js makes meshes out of the result.
import * as THREE from 'three';
import { KIND, FACADE, SHOW_WALKWAYS, MAX_HEIGHT, TUNNEL_HEIGHT, TUNNEL_CUT } from './kinds.js';

// Collects triangles for one mesh. World axes: x = east, y = up, z = south.
class Builder {
  pos = [];
  nor = [];
  kind = [];
  id = [];
  shade = [];
  base = [];
  style = [];
  center = [];
  facade = 0; // the wall style given to vertices added from now on
  middle = [0, 0]; // world x, z of the middle of the building being added

  // base: for buildings, the height of the ground they stand on
  vert(x, y, z, nx, ny, nz, kind, id, shade, base = 0) {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.kind.push(kind);
    this.id.push(id);
    this.shade.push(shade);
    this.base.push(base);
    this.style.push(this.facade);
    this.center.push(this.middle[0], this.middle[1]);
  }

  get triangles() {
    return this.pos.length / 9;
  }

  // The named lists as compact arrays, which can be handed to another thread without copying.
  arrays(names) {
    return Object.fromEntries(names.map((name) => [name, new Float32Array(this[name])]));
  }
}

const toVecs = (flat) => {
  const out = [];
  for (let i = 0; i < flat.length; i += 2) out.push(new THREE.Vector2(flat[i], flat[i + 1]));
  return out;
};

// A flat polygon lying on the ground.
function addPolygon(b, flat, kind, shade) {
  const pts = toVecs(flat);
  if (pts.length < 3) return;
  for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(pts, [])) {
    for (const p of [pts[i], pts[j], pts[k]]) b.vert(p.x, 0, -p.y, 0, 1, 0, kind, -1, shade);
  }
}

// The same line broken into dashes (road tunnels).
function addDashes(b, flat, width, kind, shade, dash = 14, gap = 12) {
  let travelled = 0; // distance along the whole line, so dashes stay evenly spaced around corners
  for (let i = 0; i < flat.length - 2; i += 2) {
    const ax = flat[i];
    const ay = flat[i + 1];
    const dx = flat[i + 2] - ax;
    const dy = flat[i + 3] - ay;
    const len = Math.hypot(dx, dy);
    if (len < 0.01) continue;
    let from = 0;
    while (from < len) {
      const phase = (travelled + from) % (dash + gap);
      const to = Math.min(len, from + (phase < dash ? dash - phase : dash + gap - phase));
      if (phase < dash) {
        addRibbon(b, [ax + (dx * from) / len, ay + (dy * from) / len, ax + (dx * to) / len, ay + (dy * to) / len], width, kind, shade, 0);
      }
      from = to + 0.001;
    }
    travelled += len;
  }
}

// A line with a width, lying on the ground (roads, streams).
// overlap: how far each piece is stretched so corners between pieces don't leave gaps.
function addRibbon(b, flat, width, kind, shade, overlap = 0.5) {
  const hw = width / 2;
  for (let i = 0; i < flat.length - 2; i += 2) {
    let ax = flat[i];
    let ay = flat[i + 1];
    let bx = flat[i + 2];
    let by = flat[i + 3];
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (len < 0.01) continue;
    const ux = dx / len;
    const uy = dy / len;
    ax -= ux * hw * overlap;
    ay -= uy * hw * overlap;
    bx += ux * hw * overlap;
    by += uy * hw * overlap;
    const ox = -uy * hw;
    const oy = ux * hw;
    const quad = [
      [ax + ox, ay + oy],
      [ax - ox, ay - oy],
      [bx - ox, by - oy],
      [bx + ox, by + oy],
    ];
    for (const q of [0, 1, 2, 0, 2, 3]) b.vert(quad[q][0], 0, -quad[q][1], 0, 1, 0, kind, -1, shade);
  }
}

// A shaped roof over an outline, rising from eaveY to topY.
//   pyramidal: every edge rises to one point above the middle (spires, masts)
//   hipped:    edges rise to a ridge along the long side, sloping on all four sides
//   gabled:    the ridge runs the full length, leaving upright triangles at the ends
function addRoof(b, ring, shape, eaveY, topY, id, hNorm, ground) {
  const n = ring.length / 2;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    cx += ring[i * 2] / n;
    cy += ring[i * 2 + 1] / n;
  }

  // The ridge follows the direction of the outline's longest edge.
  let ux = 1;
  let uy = 0;
  let longest = 0;
  for (let i = 0; i < n; i++) {
    const dx = ring[((i + 1) % n) * 2] - ring[i * 2];
    const dy = ring[((i + 1) % n) * 2 + 1] - ring[i * 2 + 1];
    const len = Math.hypot(dx, dy);
    if (len > longest) [longest, ux, uy] = [len, dx / len, dy / len];
  }
  // how far the outline reaches along the ridge and across it
  let along = 0;
  let across = 0;
  for (let i = 0; i < n; i++) {
    const dx = ring[i * 2] - cx;
    const dy = ring[i * 2 + 1] - cy;
    along = Math.max(along, Math.abs(dx * ux + dy * uy));
    across = Math.max(across, Math.abs(-dx * uy + dy * ux));
  }
  let reach = 0; // half the ridge's length; 0 makes a single point
  if (shape === 'gabled') reach = along;
  else if (shape === 'hipped') reach = Math.max(0, along - across);

  // each corner of the outline climbs to the nearest point of the ridge
  const ridgePoint = (x, y) => {
    const t = Math.min(reach, Math.max(-reach, (x - cx) * ux + (y - cy) * uy));
    return new THREE.Vector3(cx + ux * t, topY, -(cy + uy * t));
  };
  const face = (points) => {
    const normal = new THREE.Vector3()
      .subVectors(points[1], points[0])
      .cross(new THREE.Vector3().subVectors(points[2], points[0]));
    if (normal.lengthSq() < 1e-6) return;
    normal.normalize();
    if (normal.y < 0) normal.negate();
    for (const v of points) b.vert(v.x, v.y, v.z, normal.x, normal.y, normal.z, KIND.ROOF, id, hNorm, ground);
  };
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const p = new THREE.Vector3(ring[i * 2], eaveY, -ring[i * 2 + 1]);
    const q = new THREE.Vector3(ring[j * 2], eaveY, -ring[j * 2 + 1]);
    const P = ridgePoint(ring[i * 2], ring[i * 2 + 1]);
    const Q = ridgePoint(ring[j * 2], ring[j * 2 + 1]);
    face([p, q, Q]);
    if (P.distanceToSquared(Q) > 1e-4) face([p, Q, P]);
  }
}

// Uses (OSM tags and Korean land-register categories) that mean a structure has no windows.
const NO_WINDOWS =
  /^landmark tower$|^statue$|monument|memorial|beacon|ruins|bunker|silo|storage_tank|chimney|transformer|bridge|roof|carport|canopy|shelter|grandstand|stadium|발전시설|묘지|위험물|동물및식물|자원순환/;

// Picks how a building's walls look up close, from what it is and how big it is.
// Buildings with no recorded use are guessed from their size.
function facadeOf(building) {
  const use = building.use || '';
  const floors = building.floors || Math.round(building.h / 3.3);
  const traditional = /^historic/.test(use) || building.roof?.shape === 'hipped';
  // inside palace and temple grounds nothing has windows: timber halls, or plain walls
  if (building.site) return traditional ? FACADE.TRADITIONAL : FACADE.PLAIN;
  if (traditional) return FACADE.TRADITIONAL;
  // Things that aren't really buildings with rooms: towers and masts, monuments,
  // canopies, stadium stands, tanks and plant. Textured walls, no windows.
  if (building.roof?.shape === 'pyramidal' || NO_WINDOWS.test(use)) return FACADE.PLAIN;
  if (/church|cathedral|chapel|종교/.test(use)) return FACADE.CHURCH;
  if (/업무|office|commercial/.test(use)) return building.h > 60 || building.year >= 1995 ? FACADE.GLASS : FACADE.GRID;
  if (/숙박|hotel/.test(use)) return FACADE.GRID;
  if (/공동주택|apartments/.test(use) || (/주택|residential/.test(use) && floors >= 5)) return FACADE.APARTMENT;
  if (/주택|house/.test(use)) return FACADE.HOUSE;
  if (/근린생활|판매|retail|shop/.test(use)) return FACADE.SHOP;
  if (/공장|창고|industrial|warehouse/.test(use)) return FACADE.INDUSTRIAL;
  if (building.h > 80) return FACADE.GLASS;
  if (building.h > 25) return FACADE.GRID;
  return building.h < 8 ? FACADE.HOUSE : FACADE.SHOP;
}

// Posts under an open building: one at each corner of the outline, and along long sides.
function addPosts(b, ring, ground, top, id) {
  const HALF = 0.22; // posts are 0.44 m square
  const SPACING = 3.5;
  const n = ring.length / 2;
  const post = (x, y) => {
    const corners = [
      [x - HALF, y - HALF],
      [x + HALF, y - HALF],
      [x + HALF, y + HALF],
      [x - HALF, y + HALF],
    ];
    const normals = [
      [0, 0, 1],
      [1, 0, 0],
      [0, 0, -1],
      [-1, 0, 0],
    ];
    for (let k = 0; k < 4; k++) {
      const p = corners[k];
      const q = corners[(k + 1) % 4];
      const quad = [
        [p[0], ground, -p[1]],
        [q[0], ground, -q[1]],
        [q[0], top, -q[1]],
        [p[0], top, -p[1]],
      ];
      for (const c of [0, 1, 2, 0, 2, 3]) b.vert(...quad[c], ...normals[k], KIND.WALL, id, 0, ground);
    }
  };
  for (let i = 0; i < n; i++) {
    const ax = ring[i * 2];
    const ay = ring[i * 2 + 1];
    const bx = ring[((i + 1) % n) * 2];
    const by = ring[((i + 1) % n) * 2 + 1];
    const steps = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / SPACING));
    for (let s = 0; s < steps; s++) post(ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps);
  }
}

// A building: walls around each ring, plus a roof (flat unless the data says otherwise).
// id: the building's unique number, which the hover highlight matches on.
function addBuilding(b, building, id) {
  // Every vertex carries the building's middle and rough radius, so the shader can
  // decide once per building, not per pixel, whether it is near enough for detail.
  const outline = building.rings[0];
  const corners = outline.length / 2;
  let midX = 0;
  let midY = 0;
  for (let i = 0; i < corners; i++) {
    midX += outline[i * 2] / corners;
    midY += outline[i * 2 + 1] / corners;
  }
  let radius = 0;
  for (let i = 0; i < corners; i++) radius = Math.max(radius, Math.hypot(outline[i * 2] - midX, outline[i * 2 + 1] - midY));
  b.middle = [midX, -midY];
  // the style is a whole number; the radius rides along in the fraction (meters / 1000)
  b.facade = facadeOf(building) + Math.min(radius, 999) / 1000;
  const ground = building.g || 0; // the lowest ground under the footprint
  const top = ground + building.h;
  // Open buildings (gates, pavilions, palace corridors) stand on posts: the walls
  // start above head height, so you can see and walk through underneath.
  const clearance = building.open ? Math.min(3.2, building.h * 0.5) : 0;
  const base = ground + (building.base || 0) + clearance;
  if (building.open) addPosts(b, building.rings[0], ground, base, id);
  const hNorm = Math.min(building.h / MAX_HEIGHT, 1);
  const bodyTop = building.roof ? top - building.roof.h : top; // where the walls stop
  // Statues are drawn like sloping roofs rather than walls: brightly lit by direction
  // and in their full color, so a figure stands out instead of fading into the park.
  const sideKind = building.use === 'statue' ? KIND.ROOF : KIND.WALL;

  for (const ring of building.rings) {
    const n = ring.length / 2;
    for (let i = 0; i < n; i++) {
      const ax = ring[i * 2];
      const ay = ring[i * 2 + 1];
      const bx = ring[((i + 1) % n) * 2];
      const by = ring[((i + 1) % n) * 2 + 1];
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      if (len < 0.01) continue;
      // Outer rings run counter-clockwise and holes clockwise,
      // so this always points away from the solid part.
      const nx = dy / len;
      const nz = dx / len;
      if (bodyTop <= base + 0.01) continue; // all roof, no walls
      const quad = [
        [ax, base, -ay],
        [bx, base, -by],
        [bx, bodyTop, -by],
        [ax, bodyTop, -ay],
      ];
      for (const q of [0, 1, 2, 0, 2, 3]) b.vert(...quad[q], nx, 0, nz, sideKind, id, hNorm, ground);
    }
  }

  if (building.roof) {
    addRoof(b, building.rings[0], building.roof.shape, bodyTop, top, id, hNorm, ground);
    return;
  }

  const outer = toVecs(building.rings[0]);
  const holes = building.rings.slice(1).map(toVecs);
  const all = outer.concat(...holes);
  for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(outer, holes)) {
    for (const p of [all[i], all[j], all[k]]) b.vert(p.x, top, -p.y, 0, 1, 0, KIND.ROOF, id, hNorm, ground);
  }
}

const DECK_THICKNESS = 0.5;
const PILLAR_SPACING = 28;
const PILLAR_SIZE = 0.9;

// A raised walkway or staircase: a strip that follows a height at each point.
// Walkways are thin slabs on pillars; stairs are solid down to the ground.
function addDeck(b, deck) {
  const hw = deck.w / 2;
  const n = deck.pts.length / 2;
  const face = (corners, nx, ny, nz) => {
    for (const q of [0, 1, 2, 0, 2, 3]) b.vert(...corners[q], nx, ny, nz, KIND.DECK, -1, 0);
  };
  let sincePillar = PILLAR_SPACING / 2;

  for (let i = 0; i < n - 1; i++) {
    const ax = deck.pts[i * 2];
    const ay = deck.pts[i * 2 + 1];
    const bx = deck.pts[i * 2 + 2];
    const by = deck.pts[i * 2 + 3];
    const az = deck.z[i];
    const bz = deck.z[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 0.01) continue;
    const ux = (bx - ax) / len;
    const uy = (by - ay) / len;
    const ox = -uy * hw; // sideways offset to the left edge
    const oy = ux * hw;
    // corners in world space (x, height, -north)
    const top = (x, y, z) => [x, z, -y];
    const aL = [ax + ox, ay + oy];
    const aR = [ax - ox, ay - oy];
    const bL = [bx + ox, by + oy];
    const bR = [bx - ox, by - oy];
    const under = (z) => (deck.steps ? 0 : Math.max(0, z - DECK_THICKNESS));

    face([top(...aL, az), top(...aR, az), top(...bR, bz), top(...bL, bz)], 0, 1, 0);
    if (!deck.steps && Math.max(az, bz) > 1) {
      face([top(...aL, under(az)), top(...aR, under(az)), top(...bR, under(bz)), top(...bL, under(bz))], 0, -1, 0);
    }
    // the two long edges
    face([top(...aL, under(az)), top(...bL, under(bz)), top(...bL, bz), top(...aL, az)], -uy, 0, -ux);
    face([top(...aR, under(az)), top(...bR, under(bz)), top(...bR, bz), top(...aR, az)], uy, 0, ux);

    if (deck.steps) continue;
    sincePillar += len;
    if (sincePillar >= PILLAR_SPACING && bz > 3) {
      sincePillar = 0;
      const s = PILLAR_SIZE / 2;
      const h = under(bz);
      const c = [
        [bx - s, by - s],
        [bx + s, by - s],
        [bx + s, by + s],
        [bx - s, by + s],
      ];
      const normals = [
        [0, 0, 1],
        [1, 0, 0],
        [0, 0, -1],
        [-1, 0, 0],
      ];
      for (let k = 0; k < 4; k++) {
        const p = c[k];
        const q = c[(k + 1) % 4];
        face([top(...p, 0), top(...q, 0), top(...q, h), top(...p, h)], ...normals[k]);
      }
    }
  }
}

// A road tunnel: a long box under the hill, with a road surface, two walls and a ceiling.
// The shade value carries the distance along the tunnel, which the shader uses to space the lights.
function addTunnel(b, tunnel) {
  const hw = tunnel.w / 2;
  const n = tunnel.z.length;
  const face = (corners, nx, ny, nz, shades, floors) => {
    for (const q of [0, 1, 2, 0, 2, 3]) b.vert(...corners[q], nx, ny, nz, KIND.TUNNEL, -1, shades[q], floors[q]);
  };
  for (let i = 0; i < n - 1; i++) {
    const ax = tunnel.pts[i * 2];
    const ay = tunnel.pts[i * 2 + 1];
    const bx = tunnel.pts[i * 2 + 2];
    const by = tunnel.pts[i * 2 + 3];
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 0.01) continue;
    const ox = (-(by - ay) / len) * hw; // sideways to the left wall
    const oy = ((bx - ax) / len) * hw;
    const az = tunnel.z[i];
    const bz = tunnel.z[i + 1];
    const d = [tunnel.d[i], tunnel.d[i], tunnel.d[i + 1], tunnel.d[i + 1]];
    const at = (x, y, z) => [x, z, -y];
    const H = TUNNEL_HEIGHT;
    const aL = [ax + ox, ay + oy];
    const aR = [ax - ox, ay - oy];
    const bL = [bx + ox, by + oy];
    const bR = [bx - ox, by - oy];
    const floorsAB = [az, az, bz, bz];
    // Outside a portal the road runs in an open cutting: an ordinary road surface,
    // walls either side, and no roof.
    const open = tunnel.o && tunnel.o[i] && tunnel.o[i + 1];
    if (open) {
      for (const q of [0, 1, 2, 0, 2, 3]) {
        const corner = [at(...aL, az), at(...aR, az), at(...bR, bz), at(...bL, bz)][q];
        b.vert(...corner, 0, 1, 0, KIND.ROAD, -1, 0.9, floorsAB[q]);
      }
    } else {
      // road surface and ceiling
      face([at(...aL, az), at(...aR, az), at(...bR, bz), at(...bL, bz)], 0, 1, 0, d, floorsAB);
      face([at(...aL, az + H), at(...aR, az + H), at(...bR, bz + H), at(...bL, bz + H)], 0, -1, 0, d, floorsAB);
    }
    // the two walls (their normals point into the tunnel)
    const nx = -ox / hw;
    const nz = oy / hw;
    face([at(...aL, az), at(...aL, az + H), at(...bL, bz + H), at(...bL, bz)], nx, 0, nz, d, floorsAB);
    face([at(...aR, az), at(...aR, az + H), at(...bR, bz + H), at(...bR, bz)], -nx, 0, -nz, d, floorsAB);
  }
}

// The smallest ball around a set of points (x, y, z, x, y, z...): three.js needs one
// per mesh to tell quickly whether the mesh is in view.
function boundingSphere(pos) {
  if (!pos.length) return { center: [0, 0, 0], radius: 0 };
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i++) {
    const v = pos[i];
    if (v < min[i % 3]) min[i % 3] = v;
    if (v > max[i % 3]) max[i % 3] = v;
  }
  const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  let far = 0;
  for (let i = 0; i < pos.length; i += 3) {
    far = Math.max(far, (pos[i] - center[0]) ** 2 + (pos[i + 1] - center[1]) ** 2 + (pos[i + 2] - center[2]) ** 2);
  }
  return { center, radius: Math.sqrt(far) };
}

// Everything city.js needs to put a tile on screen.
// firstId: the unique number of this tile's first building (see tiles.js).
export function prepareTile(data, firstId) {
  // The flat things (ground, parks, roads, water), which get painted into the tile's land picture.
  const { minX, maxX, minY, maxY } = data.bounds;
  const flat = new Builder();
  // Painted in order, so later layers cover earlier ones.
  addPolygon(flat, [minX, minY, maxX, minY, maxX, maxY, minX, maxY], KIND.GROUND, 0);
  for (const ring of data.green) addPolygon(flat, ring, KIND.GREEN, 0);
  for (const ring of data.plazas) addPolygon(flat, ring, KIND.ROAD, 0.45);
  // tunnels first, dashed and faint, so surface roads cross over them
  for (const road of data.roads) if (road.tunnel) addDashes(flat, road.pts, road.w, KIND.ROAD, 0.38);
  for (const road of data.roads) if (!road.bridge && !road.tunnel) addRibbon(flat, road.pts, road.w, KIND.ROAD, road.s);
  for (const ring of data.waterPolys) addPolygon(flat, ring, KIND.WATER, 0);
  for (const line of data.waterLines) addRibbon(flat, line.pts, line.w, KIND.WATER, 0);
  // bridges go on after the water, so roads connect across streams
  for (const road of data.roads) if (road.bridge) addRibbon(flat, road.pts, road.w, KIND.ROAD, road.s);
  // while raised walkways are switched off, footbridges and their stairs are drawn flat instead of not at all
  if (!SHOW_WALKWAYS) for (const deck of data.decks || []) addRibbon(flat, deck.pts, deck.w, KIND.ROAD, 0.25);

  // Where the ground is cut away over tunnel mouths.
  const cuts = new Builder();
  for (const tunnel of data.tunnels || []) {
    for (let i = 0; i < tunnel.z.length - 1; i++) {
      if (Math.min(tunnel.c[i], tunnel.c[i + 1]) >= TUNNEL_CUT) continue;
      addRibbon(cuts, tunnel.pts.slice(i * 2, i * 2 + 4), tunnel.w + 1, KIND.VOID, 0);
    }
  }

  // Everything with height.
  const solid = new Builder();
  // firstTriangle[i] is where building i starts, so a clicked triangle maps back to a building.
  const firstTriangle = new Uint32Array(data.buildings.length + 1);
  data.buildings.forEach((building, i) => {
    firstTriangle[i] = solid.triangles;
    addBuilding(solid, building, firstId + i);
  });
  firstTriangle[data.buildings.length] = solid.triangles;
  if (SHOW_WALKWAYS) for (const deck of data.decks || []) addDeck(solid, deck);
  for (const tunnel of data.tunnels || []) addTunnel(solid, tunnel);

  const solidArrays = solid.arrays(['pos', 'nor', 'kind', 'id', 'shade', 'base', 'style', 'center']);
  return {
    flat: flat.arrays(['pos', 'kind', 'shade']),
    cuts: cuts.triangles ? cuts.arrays(['pos']) : null,
    solid: solidArrays,
    sphere: boundingSphere(solidArrays.pos),
    firstTriangle,
  };
}

// The memory blocks inside a prepared tile, for handing it between threads without copying.
export function buffersOf(prepared) {
  const arrays = [...Object.values(prepared.flat), ...Object.values(prepared.cuts || {}), ...Object.values(prepared.solid), prepared.firstTriangle];
  return arrays.map((a) => a.buffer);
}
