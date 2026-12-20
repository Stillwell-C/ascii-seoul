// Turns a tile's data into the raw numbers the graphics card needs: every triangle of
// every building, road and tunnel. This is the slow part of loading a tile, so it runs
// in a background worker (tileworker.js) and nothing here touches the page or the
// graphics card. city.js makes meshes out of the result.
import * as THREE from 'three';
import { KIND, FACADE, BUILT, SHOW_WALKWAYS, MAX_HEIGHT, TUNNEL_HEIGHT, TUNNEL_CUT } from './kinds.js';
import { treeStyle, MIN_HEIGHT, VARIATION, TRUNK_COLOR } from './trees.js';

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

// The same, for things that bring their own color (trees) instead of being painted later.
class TintedBuilder extends Builder {
  tint = [];
  color = [0, 0, 0]; // given to vertices added from now on

  vert(...args) {
    super.vert(...args);
    this.tint.push(this.color[0], this.color[1], this.color[2]);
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

// What a building is made of, from the land register's wording (철근콘크리트구조, 벽돌구조...).
function builtOf(building) {
  const structure = building.structure || '';
  if (/벽돌|블록|조적/.test(structure)) return BUILT.BRICK; // brick, concrete block, other masonry
  if (/콘크리트/.test(structure)) return BUILT.CONCRETE; // reinforced, precast, steel-and-concrete
  if (/목구조|목조/.test(structure)) return BUILT.TIMBER;
  if (/경량철골/.test(structure)) return BUILT.LIGHT_STEEL;
  if (/철골|강/.test(structure)) return BUILT.STEEL;
  if (/석구조|석조/.test(structure)) return BUILT.STONE;
  return BUILT.UNKNOWN;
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
  // One number carries three things: the wall style (0..15), what the building is
  // made of (x 16), and in the fraction its radius (meters / 1000).
  b.facade = facadeOf(building) + 16 * builtOf(building) + Math.min(radius, 999) / 1000;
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

const SLAB = 1.2; // thickness of a viaduct's deck
const PARAPET = 1.0; // height of its side walls
const HIGHWAY_WALL = 1.7; // and of a highway's
const PIER_SPACING = 36;
const PIER_SIZE = 1.8;

// A raised road: a slab that follows a height at each point, with a wall along each side
// wherever it is off the ground, standing on piers. The top is road, like the roads
// painted on the ground; the rest is concrete.
function addViaduct(b, viaduct, data) {
  const hw = viaduct.w / 2;
  const n = viaduct.z.length;
  const wall = viaduct.wall ? HIGHWAY_WALL : PARAPET;
  const face = (corners, nx, ny, nz, kind = KIND.DECK, shade = 0) => {
    for (const q of [0, 1, 2, 0, 2, 3]) b.vert(...corners[q], nx, ny, nz, kind, -1, shade);
  };
  const at = (x, y, z) => [x, z, -y]; // world space: (x, height, -north)
  // the direction of the road at each point (averaged over the two pieces that meet
  // there, so the edges of the deck join up round bends)
  const side = [];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const c = Math.min(n - 1, i + 1);
    const dx = viaduct.pts[c * 2] - viaduct.pts[a * 2];
    const dy = viaduct.pts[c * 2 + 1] - viaduct.pts[a * 2 + 1];
    const len = Math.hypot(dx, dy) || 1;
    side.push([(-dy / len) * hw, (dx / len) * hw]); // to the left edge
  }
  let sincePier = PIER_SPACING / 2;
  for (let i = 0; i < n - 1; i++) {
    const [ax, ay, bx, by] = [viaduct.pts[i * 2], viaduct.pts[i * 2 + 1], viaduct.pts[i * 2 + 2], viaduct.pts[i * 2 + 3]];
    const [az, bz] = [viaduct.z[i], viaduct.z[i + 1]];
    const [ar, br] = [viaduct.r[i], viaduct.r[i + 1]];
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 0.01) continue;
    const [ux, uy] = [(bx - ax) / len, (by - ay) / len];
    const aL = [ax + side[i][0], ay + side[i][1]];
    const aR = [ax - side[i][0], ay - side[i][1]];
    const bL = [bx + side[i + 1][0], by + side[i + 1][1]];
    const bR = [bx - side[i + 1][0], by - side[i + 1][1]];
    // the slab is as thick as there is room for between the road and the ground
    const [au, bu] = [az - Math.min(SLAB, ar), bz - Math.min(SLAB, br)];

    face([at(...aL, az), at(...aR, az), at(...bR, bz), at(...bL, bz)], 0, 1, 0, KIND.ROAD, viaduct.s);
    if (Math.max(ar, br) > SLAB) face([at(...aL, au), at(...aR, au), at(...bR, bu), at(...bL, bu)], 0, -1, 0);
    // each side: the edge of the slab, with the wall standing on it where the drop is worth a wall
    // (no wall on a side where another deck carries on at the same level: viaduct.e)
    for (const [p, q, nx, ny, bit] of [[aL, bL, -uy, ux, 1], [aR, bR, uy, -ux, 2]]) {
      const walled = viaduct.e ? viaduct.e[i] & viaduct.e[i + 1] & bit : bit;
      const [pw, qw] = [walled && ar > 0.5 ? wall : 0, walled && br > 0.5 ? wall : 0];
      face([at(...p, au), at(...q, bu), at(...q, bz + qw), at(...p, az + pw)], nx, 0, -ny);
    }

    sincePier += len;
    const inTile = bx >= data.bounds.minX && bx < data.bounds.maxX && by >= data.bounds.minY && by < data.bounds.maxY;
    if (sincePier >= PIER_SPACING && br > 3.5 && inTile) {
      sincePier = 0;
      const half = PIER_SIZE / 2;
      // one pier under a narrow deck, two under a wide one
      for (const across of viaduct.w > 13 ? [-0.3, 0.3] : [0]) {
        const [cx, cy] = [bx + side[i + 1][0] * 2 * across, by + side[i + 1][1] * 2 * across];
        const foot = groundAt(data, cx, cy) - 0.5;
        const corners = [[cx - half, cy - half], [cx + half, cy - half], [cx + half, cy + half], [cx - half, cy + half]];
        const normals = [[0, 0, 1], [1, 0, 0], [0, 0, -1], [-1, 0, 0]];
        for (let k = 0; k < 4; k++) {
          const [c, d] = [corners[k], corners[(k + 1) % 4]];
          face([at(...c, foot), at(...d, foot), at(...d, bu), at(...c, bu)], ...normals[k]);
        }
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

const TREE_SIDES = 5;
// A crown's outline from bottom to top: [how far up the crown, how far out from the trunk].
const CROWNS = {
  round: [[0, 0], [0.12, 0.8], [0.45, 1], [0.8, 0.65], [1, 0]],
  cone: [[0, 0], [0.08, 1], [1, 0]],
};
// a number from 0 to 1 that is always the same for the same place
const chance = (x, y, n) => {
  const v = Math.sin(x * 12.9898 + y * 78.233 + n * 37.719) * 43758.5453;
  return v - Math.floor(v);
};

// A street tree: a trunk and a few-sided crown, standing on the ground at x, y.
function addTree(b, x, y, ground, style) {
  const grow = (n) => 1 - VARIATION + 2 * VARIATION * chance(x, y, n);
  const h = Math.max(MIN_HEIGHT, style.h * grow(1));
  const r = style.r * grow(2);
  const trunkTop = ground + h * (style.form === 'cone' ? 0.18 : 0.34);
  const turn = chance(x, y, 3) * Math.PI * 2; // so the trees of a row don't all face the same way

  // The shader only draws wall detail on buildings near the camera, judged from the
  // building's middle. A trunk is never a building, so its "middle" is put out of reach.
  b.middle = [1e7, 1e7];
  b.facade = 0;

  // trunk: four sides
  b.color = TRUNK_COLOR;
  const half = 0.16 + h * 0.012;
  const corners = [
    [x - half, y - half],
    [x + half, y - half],
    [x + half, y + half],
    [x - half, y + half],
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
      [q[0], trunkTop + 0.5, -q[1]],
      [p[0], trunkTop + 0.5, -p[1]],
    ];
    for (const c of [0, 1, 2, 0, 2, 3]) b.vert(...quad[c], ...normals[k], KIND.WALL, -1, 0, ground);
  }

  // crown: rings of points around the trunk, joined by flat faces
  b.color = style.color;
  const profile = CROWNS[style.form];
  const crown = ground + h - trunkTop;
  const ring = ([up, out]) =>
    Array.from({ length: TREE_SIDES }, (_, k) => {
      const a = turn + (k / TREE_SIDES) * Math.PI * 2;
      return [x + Math.cos(a) * out * r, trunkTop + up * crown, -(y + Math.sin(a) * out * r)];
    });
  const face = (p, q, s) => {
    // the face's own direction, turned to point away from the trunk
    const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    const v = [s[0] - p[0], s[1] - p[1], s[2] - p[2]];
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(...n);
    if (length < 1e-9) return;
    const outward = n[0] * (p[0] + q[0] + s[0] - 3 * x) + n[2] * (p[2] + q[2] + s[2] + 3 * y) + n[1] * (p[1] + q[1] + s[1] - 3 * (trunkTop + crown * 0.45));
    n = n.map((c) => (c / length) * (outward < 0 ? -1 : 1));
    for (const corner of [p, q, s]) b.vert(...corner, ...n, KIND.TREE, -1, 1, ground);
  };
  for (let i = 0; i < profile.length - 1; i++) {
    const low = ring(profile[i]);
    const high = ring(profile[i + 1]);
    for (let k = 0; k < TREE_SIDES; k++) {
      const m = (k + 1) % TREE_SIDES;
      if (profile[i][1] > 0) face(low[k], low[m], high[k]);
      if (profile[i + 1][1] > 0) face(low[m], high[m], high[k]);
    }
  }
}

// How far water lies below the ground beside it, in meters. Nobody has measured this
// for the map: these are rules of thumb, so rivers and streams read as channels.
// Flowing water sinks further the wider it is: a brook a little over a meter, a stream
// like Cheonggyecheon about two, and anything 40 m across or more (the Han) the full drop.
const RIVER_DROP = 4; // the most
const dropFor = (width) => Math.min(RIVER_DROP, Math.max(1, 0.8 + 0.08 * width));
const STILL_DROP = 0.3; // lakes, ponds and other still water: just a lip, level with the ground
const BANK_BELOW = 2; // bank walls carry on this far under the water, so no gap can show

const inRing = (x, y, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if (ring[i + 1] > y !== ring[j + 1] > y && x < ((ring[j] - ring[i]) * (y - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]) inside = !inside;
  }
  return inside;
};

// Water as a surface of its own, sunk below the ground around it, with a wall up
// each bank. (The ground itself is left open wherever the land picture says water.)
function addWater(b, data) {
  const { minX, maxX, minY, maxY } = data.bounds;
  const ground = (x, y) => groundAt(data, x, y);
  const near = (a, c) => Math.abs(a - c) < 0.06;
  // an edge lying along the tile's own edge is where the outline was cut, not a bank
  const cutEdge = (ax, ay, bx, by) =>
    (near(ax, minX) && near(bx, minX)) || (near(ax, maxX) && near(bx, maxX)) || (near(ay, minY) && near(by, minY)) || (near(ay, maxY) && near(by, maxY));
  b.middle = [1e7, 1e7]; // not a building: see addTree
  b.facade = 0;

  // A bank: a wall from under the water up to the ground, facing the water (which is
  // on the left going from a to b). Drawn like the raised walkways: pale stone.
  const bank = (ax, ay, bx, by, drop) => {
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 0.01) return;
    const [ga, gb] = [ground(ax, ay), ground(bx, by)];
    const corners = [
      [ax, ga - drop - BANK_BELOW, -ay],
      [bx, gb - drop - BANK_BELOW, -by],
      [bx, gb, -by],
      [ax, ga, -ay],
    ];
    for (const q of [0, 1, 2, 0, 2, 3]) b.vert(...corners[q], -(by - ay) / len, 0, -(bx - ax) / len, KIND.DECK, -1, 0);
  };
  const banks = (ring, drop) => {
    for (let i = 0; i < ring.length; i += 2) {
      const j = (i + 2) % ring.length;
      if (!cutEdge(ring[i], ring[i + 1], ring[j], ring[j + 1])) bank(ring[i], ring[i + 1], ring[j], ring[j + 1], drop);
    }
  };

  // outlines: rivers, lakes, ponds
  data.waterPolys.forEach((ring, n) => {
    const pts = toVecs(ring);
    if (pts.length < 3) return;
    const width = data.waterWidths?.[n] || 0; // how wide the river is; 0 for still water
    const drop = width > 0 ? dropFor(width) : STILL_DROP;
    for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(pts, [])) {
      for (const p of [pts[i], pts[j], pts[k]]) b.vert(p.x, ground(p.x, p.y) - drop, -p.y, 0, 1, 0, KIND.WATER, -1, 0);
    }
    banks(ring, drop);
  });
  // islands have banks of their own
  for (const ring of data.islands || []) banks(ring, RIVER_DROP);

  // streams known only as a line: a strip of water with a bank each side
  for (const line of data.waterLines) {
    const hw = line.w / 2;
    for (let i = 0; i < line.pts.length - 2; i += 2) {
      // the piece of this stretch that is inside the tile (lines run a little past its edge)
      let [ax, ay, bx, by] = line.pts.slice(i, i + 4);
      let [from, to] = [0, 1];
      const [dx, dy] = [bx - ax, by - ay];
      for (const [p, q] of [[-dx, ax - minX], [dx, maxX - ax], [-dy, ay - minY], [dy, maxY - ay]]) {
        if (p === 0) {
          if (q < 0) from = 2; // parallel to this edge and outside it
        } else if (p < 0) from = Math.max(from, q / p);
        else to = Math.min(to, q / p);
      }
      if (from >= to) continue;
      [ax, ay, bx, by] = [ax + dx * from, ay + dy * from, ax + dx * to, ay + dy * to];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 0.01) continue;
      // where the stream runs through water that has an outline, the outline is the water
      if (data.waterPolys.some((ring) => inRing((ax + bx) / 2, (ay + by) / 2, ring))) continue;
      const [ux, uy] = [(bx - ax) / len, (by - ay) / len];
      const [ox, oy] = [-uy * hw, ux * hw]; // sideways to the left bank
      const drop = dropFor(line.w);
      const [za, zb] = [ground(ax, ay) - drop, ground(bx, by) - drop];
      // stretched a little at each end so bends don't leave gaps (as addRibbon does)
      const [ex, ey] = [ux * hw * 0.5, uy * hw * 0.5];
      const quad = [
        [ax - ex + ox, za, -(ay - ey + oy)],
        [ax - ex - ox, za, -(ay - ey - oy)],
        [bx + ex - ox, zb, -(by + ey - oy)],
        [bx + ex + ox, zb, -(by + ey + oy)],
      ];
      for (const q of [0, 1, 2, 0, 2, 3]) b.vert(...quad[q], 0, 1, 0, KIND.WATER, -1, 0);
      bank(bx + ox, by + oy, ax + ox, ay + oy, drop); // left bank, water on its left going back
      bank(ax - ox, ay - oy, bx - ox, by - oy, drop); // right bank
    }
  }
}

// Ground height at a map point (x east, y north) inside a tile.
function groundAt(data, x, y) {
  if (!data.terrain) return 0;
  const { n, step, h } = data.terrain;
  const gx = Math.min(n - 1.001, Math.max(0, (x - data.bounds.minX) / step));
  const gy = Math.min(n - 1.001, Math.max(0, (y - data.bounds.minY) / step));
  const i = Math.floor(gx);
  const j = Math.floor(gy);
  const ax = gx - i;
  const ay = gy - j;
  return (h[j * n + i] * (1 - ax) + h[j * n + i + 1] * ax) * (1 - ay) + (h[(j + 1) * n + i] * (1 - ax) + h[(j + 1) * n + i + 1] * ax) * ay;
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
  // (roads up in the air, marked `up`, are not painted on the ground: see addViaduct)
  for (const road of data.roads) if (!road.bridge && !road.tunnel && !road.up) addRibbon(flat, road.pts, road.w, KIND.ROAD, road.s);
  for (const ring of data.waterPolys) addPolygon(flat, ring, KIND.WATER, 0);
  for (const line of data.waterLines) addRibbon(flat, line.pts, line.w, KIND.WATER, 0);
  // islands are land again (the water outline above covered them), shown as green
  for (const ring of data.islands || []) addPolygon(flat, ring, KIND.GREEN, 0);
  // bridges go on after the water, so roads connect across streams
  for (const road of data.roads) if (road.bridge && !road.up) addRibbon(flat, road.pts, road.w, KIND.ROAD, road.s);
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
  for (const viaduct of data.viaducts || []) addViaduct(solid, viaduct, data);
  addWater(solid, data);

  // Street trees, as a mesh of their own so they can be shown only when walking.
  let trees = null;
  if (data.trees) {
    const builder = new TintedBuilder();
    const styles = data.trees.names.map(treeStyle);
    data.trees.s.forEach((species, i) => {
      const x = data.trees.pts[i * 2];
      const y = data.trees.pts[i * 2 + 1];
      addTree(builder, x, y, groundAt(data, x, y), styles[species]);
    });
    trees = builder.arrays(['pos', 'nor', 'kind', 'id', 'shade', 'base', 'style', 'center', 'tint']);
    trees.sphere = boundingSphere(trees.pos);
  }

  const solidArrays = solid.arrays(['pos', 'nor', 'kind', 'id', 'shade', 'base', 'style', 'center']);
  return {
    trees,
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
  if (prepared.trees) arrays.push(...Object.values(prepared.trees).filter((a) => a instanceof Float32Array));
  return arrays.map((a) => a.buffer);
}
