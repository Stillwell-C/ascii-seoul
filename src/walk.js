import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { SHOW_WALKWAYS } from './kinds.js';

const TUNNEL_STEP = 1.6; // how far a tunnel floor can be from your feet and still be stepped onto

const EYE_HEIGHT = 1.7; // meters
const WALK_SPEED = 7; // meters per second (a brisk jog; real walking pace feels too slow)
const RUN_SPEED = 22;
const BODY_RADIUS = 0.5;
const VIADUCT_DROP = 2.5; // how far below your feet a raised road can be and still be the one you are on
export const RAISED = 1; // meters above the ground at which a raised road's side walls start to hold you on it
const STEP_UP = 0.9; // the tallest rise you can walk up in one step; anything higher is overhead
const GRID = 40; // size in meters of the lookup squares used for collisions
const TREE_GRID = 8; // and of the finer squares street trees are sorted into
export const TRUNK = 0.35; // meters: how thick a street tree's trunk is taken to be

// Is a point well inside one of these road pieces (more than KERB from its edge)?
const KERB = 2; // meters
export function inRoadway(x, y, pieces) {
  for (const p of pieces) {
    const dx = p.bx - p.ax;
    const dy = p.by - p.ay;
    const t = Math.min(1, Math.max(0, ((x - p.ax) * dx + (y - p.ay) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(x - (p.ax + dx * t), y - (p.ay + dy * t)) < p.half - KERB) return true;
  }
  return false;
}

function inRing(x, y, ring) {
  let inside = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2];
    const yi = ring[i * 2 + 1];
    const xj = ring[j * 2];
    const yj = ring[j * 2 + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// First-person movement on foot: buildings are obstacles, and raised walkways
// and stairs can be walked on (your height follows the surface under you).
// Positions here use map coordinates (x = east, y = north); the 3D world's z is -north.
export class Walker {
  // bounds: the edge of the whole map, which you can't walk past.
  constructor(camera, element, bounds) {
    this.camera = camera;
    this.bounds = bounds;
    this.look = new PointerLockControls(camera, element);
    this.keys = new Set();
    this.stick = { x: 0, y: 0 }; // touch joystick: -1..1 sideways and forward
    this.running = false; // run without holding shift (the touch run button)
    this.active = false;
    this.feet = 0; // height of the surface being stood on
    this.inTunnel = false; // deep enough inside a tunnel that its walls hold you in
    this.raised = false; // on a raised road, high enough that its side walls hold you on
    this.trees = true; // street trees are there to be driven into (off when they are switched off)
    // For each loaded tile: its buildings and walkway pieces, sorted into grid squares.
    this.tiles = new Map();

    window.addEventListener('keydown', (e) => this.active && this.keys.add(e.code));
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  // Makes one loaded tile's buildings and walkways solid.
  // heightAt(x, y): the tile's ground height at a map point.
  addTile(data, heightAt) {
    const grid = new Map();
    const deckGrid = new Map();
    const viaductGrid = new Map();
    const tunnelGrid = new Map();
    const roadGrid = new Map();
    const treeGrid = new Map();
    this.tiles.set(data.key, { grid, deckGrid, viaductGrid, tunnelGrid, roadGrid, treeGrid, plazas: [], bounds: data.bounds, heightAt });
    const into = (map, key, thing) => {
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(thing);
    };

    // Roads, cut into straight pieces: for telling paved ground from the rough beside it.
    for (const road of data.roads || []) {
      if (road.up) continue; // up in the air: see the viaducts below
      const half = road.w / 2 + 0.5;
      for (let i = 0; i < road.pts.length - 2; i += 2) {
        const piece = { ax: road.pts[i], ay: road.pts[i + 1], bx: road.pts[i + 2], by: road.pts[i + 3], half };
        for (let gx = Math.floor((Math.min(piece.ax, piece.bx) - half) / GRID); gx <= Math.floor((Math.max(piece.ax, piece.bx) + half) / GRID); gx++) {
          for (let gy = Math.floor((Math.min(piece.ay, piece.by) - half) / GRID); gy <= Math.floor((Math.max(piece.ay, piece.by) + half) / GRID); gy++) {
            into(roadGrid, `${gx},${gy}`, piece);
          }
        }
      }
    }
    // Squares and plazas are paved too.
    for (const ring of data.plazas || []) {
      const box = [Infinity, Infinity, -Infinity, -Infinity];
      for (let i = 0; i < ring.length; i += 2) {
        box[0] = Math.min(box[0], ring[i]);
        box[1] = Math.min(box[1], ring[i + 1]);
        box[2] = Math.max(box[2], ring[i]);
        box[3] = Math.max(box[3], ring[i + 1]);
      }
      this.tiles.get(data.key).plazas.push({ ring, box });
    }
    // Street trees. Some are recorded out in the roadway (on a median the map doesn't show,
    // or just placed on the road's middle line): those aren't solid, or roads would be blocked.
    for (let i = 0; i < (data.trees?.pts.length || 0); i += 2) {
      const [x, y] = [data.trees.pts[i], data.trees.pts[i + 1]];
      if (inRoadway(x, y, roadGrid.get(`${Math.floor(x / GRID)},${Math.floor(y / GRID)}`) || [])) continue;
      into(treeGrid, `${Math.floor(x / TREE_GRID)},${Math.floor(y / TREE_GRID)}`, [x, y]);
    }

    // Tunnels, cut into straight pieces: floor height and how deep under the hill at each end.
    for (const tunnel of data.tunnels || []) {
      for (let i = 0; i < tunnel.z.length - 1; i++) {
        const piece = {
          ax: tunnel.pts[i * 2],
          ay: tunnel.pts[i * 2 + 1],
          az: tunnel.z[i],
          ac: tunnel.c[i],
          bx: tunnel.pts[i * 2 + 2],
          by: tunnel.pts[i * 2 + 3],
          bz: tunnel.z[i + 1],
          bc: tunnel.c[i + 1],
          reach: tunnel.w / 2 - 0.6, // keeps you off the walls
        };
        const pad = piece.reach;
        for (let gx = Math.floor((Math.min(piece.ax, piece.bx) - pad) / GRID); gx <= Math.floor((Math.max(piece.ax, piece.bx) + pad) / GRID); gx++) {
          for (let gy = Math.floor((Math.min(piece.ay, piece.by) - pad) / GRID); gy <= Math.floor((Math.max(piece.ay, piece.by) + pad) / GRID); gy++) {
            const key = `${gx},${gy}`;
            if (!tunnelGrid.has(key)) tunnelGrid.set(key, []);
            tunnelGrid.get(key).push(piece);
          }
        }
      }
    }
    // Raised roads, cut into straight pieces: the height of the road at each end, and how
    // far that is above the ground.
    for (const viaduct of data.viaducts || []) {
      const reach = viaduct.w / 2;
      for (let i = 0; i < viaduct.z.length - 1; i++) {
        const piece = {
          ax: viaduct.pts[i * 2],
          ay: viaduct.pts[i * 2 + 1],
          az: viaduct.z[i],
          ar: viaduct.r[i],
          bx: viaduct.pts[i * 2 + 2],
          by: viaduct.pts[i * 2 + 3],
          bz: viaduct.z[i + 1],
          br: viaduct.r[i + 1],
          reach,
        };
        for (let gx = Math.floor((Math.min(piece.ax, piece.bx) - reach) / GRID); gx <= Math.floor((Math.max(piece.ax, piece.bx) + reach) / GRID); gx++) {
          for (let gy = Math.floor((Math.min(piece.ay, piece.by) - reach) / GRID); gy <= Math.floor((Math.max(piece.ay, piece.by) + reach) / GRID); gy++) {
            into(viaductGrid, `${gx},${gy}`, piece);
          }
        }
      }
    }
    // Raised walkways and stairs, cut into straight pieces and sorted into the same kind of grid.
    for (const deck of SHOW_WALKWAYS ? data.decks || [] : []) {
      const hw = deck.w / 2;
      for (let i = 0; i < deck.z.length - 1; i++) {
        const piece = {
          ax: deck.pts[i * 2],
          ay: deck.pts[i * 2 + 1],
          az: deck.z[i],
          bx: deck.pts[i * 2 + 2],
          by: deck.pts[i * 2 + 3],
          bz: deck.z[i + 1],
          reach: hw + 0.4,
        };
        const pad = piece.reach;
        for (let gx = Math.floor((Math.min(piece.ax, piece.bx) - pad) / GRID); gx <= Math.floor((Math.max(piece.ax, piece.bx) + pad) / GRID); gx++) {
          for (let gy = Math.floor((Math.min(piece.ay, piece.by) - pad) / GRID); gy <= Math.floor((Math.max(piece.ay, piece.by) + pad) / GRID); gy++) {
            const key = `${gx},${gy}`;
            if (!deckGrid.has(key)) deckGrid.set(key, []);
            deckGrid.get(key).push(piece);
          }
        }
      }
    }

    // Sort buildings into grid squares, so each step only checks the few nearby.
    for (const b of data.buildings) {
      if ((b.base || 0) > 3) continue; // raised parts (skybridges, overhangs) can be walked under
      if (b.open) continue; // gates, pavilions and palace corridors can be walked through
      const outer = b.rings[0];
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < outer.length; i += 2) {
        minX = Math.min(minX, outer[i]);
        maxX = Math.max(maxX, outer[i]);
        minY = Math.min(minY, outer[i + 1]);
        maxY = Math.max(maxY, outer[i + 1]);
      }
      for (let gx = Math.floor(minX / GRID); gx <= Math.floor(maxX / GRID); gx++) {
        for (let gy = Math.floor(minY / GRID); gy <= Math.floor(maxY / GRID); gy++) {
          const key = `${gx},${gy}`;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push(b);
        }
      }
    }
  }

  removeTile(key) {
    this.tiles.delete(key);
  }

  groundAt(x, y) {
    for (const { bounds: b, heightAt } of this.tiles.values()) {
      if (x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY) return heightAt(x, y);
    }
    return 0;
  }

  insideBuilding(x, y) {
    const square = `${Math.floor(x / GRID)},${Math.floor(y / GRID)}`;
    for (const { grid } of this.tiles.values()) {
      for (const b of grid.get(square) || []) {
        if (!inRing(x, y, b.rings[0])) continue;
        // standing in a courtyard (a hole in the footprint) is fine
        let inHole = false;
        for (let h = 1; h < b.rings.length; h++) if (inRing(x, y, b.rings[h])) inHole = true;
        if (!inHole) return true;
      }
    }
    return false;
  }

  // Is this point on something paved: a road, a square, a bridge or walkway, a tunnel?
  paved(x, y) {
    if (this.tunnelUnder(x, y) || this.viaductUnder(x, y) || this.deckUnder(x, y) !== null) return true;
    // where the streets haven't loaded (a rival far off round the circuit), take it as road
    if (!this.loadedAt(x, y)) return true;
    const square = `${Math.floor(x / GRID)},${Math.floor(y / GRID)}`;
    for (const { roadGrid, plazas } of this.tiles.values()) {
      for (const p of roadGrid.get(square) || []) {
        const dx = p.bx - p.ax;
        const dy = p.by - p.ay;
        const t = Math.min(1, Math.max(0, ((x - p.ax) * dx + (y - p.ay) * dy) / (dx * dx + dy * dy || 1)));
        if (Math.hypot(x - (p.ax + dx * t), y - (p.ay + dy * t)) <= p.half) return true;
      }
      for (const { ring, box } of plazas) {
        if (x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3] && inRing(x, y, ring)) return true;
      }
    }
    return false;
  }

  // The street trees within `reach` meters of a point: [[x, y], ...]
  treesNear(x, y, reach) {
    const found = [];
    for (let gx = Math.floor((x - reach) / TREE_GRID); gx <= Math.floor((x + reach) / TREE_GRID); gx++) {
      for (let gy = Math.floor((y - reach) / TREE_GRID); gy <= Math.floor((y + reach) / TREE_GRID); gy++) {
        for (const { treeGrid } of this.tiles.values()) {
          for (const tree of treeGrid.get(`${gx},${gy}`) || []) if (Math.hypot(tree[0] - x, tree[1] - y) <= reach) found.push(tree);
        }
      }
    }
    return found;
  }

  // The highest walkway surface at a point that can be stepped onto from the
  // current height, or null if there is none. Walkways well above are overhead.
  deckUnder(x, y) {
    const square = `${Math.floor(x / GRID)},${Math.floor(y / GRID)}`;
    let best = null;
    for (const { deckGrid } of this.tiles.values()) {
      for (const p of deckGrid.get(square) || []) {
        const dx = p.bx - p.ax;
        const dy = p.by - p.ay;
        const t = Math.min(1, Math.max(0, ((x - p.ax) * dx + (y - p.ay) * dy) / (dx * dx + dy * dy || 1)));
        if (Math.hypot(x - (p.ax + dx * t), y - (p.ay + dy * t)) > p.reach) continue;
        const h = p.az + (p.bz - p.az) * t;
        if (h <= this.feet + STEP_UP && (best === null || h > best)) best = h;
      }
    }
    return best;
  }

  // The raised road at a point that can be driven or stepped onto from the current height,
  // as { h, rise } (rise = how far it is above the ground), or null. One well overhead is
  // just a roof; one well below (seen from a higher viaduct crossing it) doesn't count either.
  viaductUnder(x, y) {
    const square = `${Math.floor(x / GRID)},${Math.floor(y / GRID)}`;
    let best = null;
    for (const { viaductGrid } of this.tiles.values()) {
      for (const p of viaductGrid.get(square) || []) {
        const dx = p.bx - p.ax;
        const dy = p.by - p.ay;
        const t = Math.min(1, Math.max(0, ((x - p.ax) * dx + (y - p.ay) * dy) / (dx * dx + dy * dy || 1)));
        if (Math.hypot(x - (p.ax + dx * t), y - (p.ay + dy * t)) > p.reach) continue;
        const h = p.az + (p.bz - p.az) * t;
        if (h - this.feet > STEP_UP || this.feet - h > VIADUCT_DROP) continue;
        if (!best || Math.abs(h - this.feet) < Math.abs(best.h - this.feet)) best = { h, rise: p.ar + (p.br - p.ar) * t };
      }
    }
    return best;
  }

  // The raised road at a point whose surface is nearest a given height, if one is within
  // `within` meters of it: { h, rise }, or null. For putting someone down on a deck they
  // pointed at, whatever height they were at before.
  viaductNear(x, y, height, within) {
    const square = `${Math.floor(x / GRID)},${Math.floor(y / GRID)}`;
    let best = null;
    for (const { viaductGrid } of this.tiles.values()) {
      for (const p of viaductGrid.get(square) || []) {
        const dx = p.bx - p.ax;
        const dy = p.by - p.ay;
        const t = Math.min(1, Math.max(0, ((x - p.ax) * dx + (y - p.ay) * dy) / (dx * dx + dy * dy || 1)));
        if (Math.hypot(x - (p.ax + dx * t), y - (p.ay + dy * t)) > p.reach) continue;
        const h = p.az + (p.bz - p.az) * t;
        if (Math.abs(h - height) <= within && (!best || Math.abs(h - height) < Math.abs(best.h - height))) best = { h, rise: p.ar + (p.br - p.ar) * t };
      }
    }
    return best;
  }

  // Has the map loaded here? (Rivals race on round the circuit beyond what is loaded.)
  loadedAt(x, y) {
    for (const { bounds: b } of this.tiles.values()) if (x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY) return true;
    return false;
  }

  // The tunnel floor at a point that can be reached from the current height, as
  // { h, cover } (cover = how much hill is above it), or null. A tunnel far below
  // your feet, when you are on the hillside over it, doesn't count.
  tunnelUnder(x, y) {
    const square = `${Math.floor(x / GRID)},${Math.floor(y / GRID)}`;
    let best = null;
    for (const { tunnelGrid } of this.tiles.values()) {
      for (const p of tunnelGrid.get(square) || []) {
        const dx = p.bx - p.ax;
        const dy = p.by - p.ay;
        const t = Math.min(1, Math.max(0, ((x - p.ax) * dx + (y - p.ay) * dy) / (dx * dx + dy * dy || 1)));
        if (Math.hypot(x - (p.ax + dx * t), y - (p.ay + dy * t)) > p.reach) continue;
        const h = p.az + (p.bz - p.az) * t;
        if (Math.abs(h - this.feet) > TUNNEL_STEP) continue;
        if (!best || Math.abs(h - this.feet) < Math.abs(best.h - this.feet)) best = { h, cover: p.ac + (p.bc - p.ac) * t };
      }
    }
    return best;
  }

  // A spot is blocked if it is inside a building, unless a walkway carries you through.
  // Inside a tunnel the rules flip: buildings on the hill above don't matter, and
  // the only places you can go are along the tunnel.
  spotBlocked(x, y) {
    if (this.tunnelUnder(x, y)) return false;
    if (this.inTunnel) return true;
    // On a raised road the side walls keep you on it, and the buildings below don't matter.
    // (Where it comes down to the ground, under a low step up, you can get on and off.)
    if (this.viaductUnder(x, y)) return false;
    if (this.raised) return this.loadedAt(x, y);
    return this.insideBuilding(x, y) && this.deckUnder(x, y) === null;
  }

  blocked(x, y) {
    const r = BODY_RADIUS;
    return (
      this.spotBlocked(x, y) ||
      this.spotBlocked(x + r, y) ||
      this.spotBlocked(x - r, y) ||
      this.spotBlocked(x, y + r) ||
      this.spotBlocked(x, y - r)
    );
  }

  clamp(x, y) {
    const b = this.bounds;
    return [Math.min(b.maxX - 1, Math.max(b.minX + 1, x)), Math.min(b.maxY - 1, Math.max(b.minY + 1, y))];
  }

  // The nearest open spot to a point, searching outward in rings.
  openSpotNear(x, y) {
    [x, y] = this.clamp(x, y);
    if (!this.blocked(x, y)) return [x, y];
    for (let radius = 2; radius <= 120; radius += 2) {
      for (let step = 0; step < 16; step++) {
        const angle = (step / 16) * Math.PI * 2;
        const [cx, cy] = this.clamp(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius);
        if (!this.blocked(cx, cy)) return [cx, cy];
      }
    }
    return [x, y];
  }

  // Drop to street level near a world position, facing a world direction.
  // lockMouse: capture the mouse for looking around (not available on touch screens)
  // height: if the spot is up on a raised road, about how high (else you land on the ground under it)
  enter(worldX, worldZ, dirX, dirZ, lockMouse = true, height = null) {
    this.feet = 0;
    this.inTunnel = false;
    this.raised = false;
    const deck = height === null ? null : this.viaductNear(worldX, -worldZ, height, 4);
    if (deck) {
      this.feet = deck.h;
      this.raised = deck.rise > RAISED;
    }
    const [x, y] = this.openSpotNear(worldX, -worldZ);
    const under = deck && this.viaductUnder(x, y);
    this.feet = under ? under.h : this.groundAt(x, y);
    this.raised = !!under && under.rise > RAISED;
    const eye = this.feet + EYE_HEIGHT;
    this.camera.position.set(x, eye, -y);
    this.camera.lookAt(x + dirX, eye, -y + dirZ);
    this.keys.clear();
    this.active = true;
    if (lockMouse) this.look.lock();
  }

  // Turn the view: right and down are positive. Used by touch; the mouse goes through this.look.
  lookBy(yaw, pitch) {
    const angles = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
    angles.y -= yaw;
    angles.x = Math.min(1.5, Math.max(-1.5, angles.x - pitch));
    this.camera.quaternion.setFromEuler(angles);
  }

  exit() {
    this.active = false;
    this.stick.x = 0;
    this.stick.y = 0;
    this.keys.clear();
    if (this.look.isLocked) this.look.unlock();
  }

  update(dt) {
    if (!this.active) return;
    this.move(dt);
    // Follow the surface underfoot: the ground, or a walkway when those are switched on.
    // (Walkway heights don't account for sloping ground yet.)
    const x = this.camera.position.x;
    const y = -this.camera.position.z;
    const tunnel = this.tunnelUnder(x, y);
    if (tunnel) {
      this.feet = tunnel.h;
      this.inTunnel = tunnel.cover > 3;
    } else {
      this.inTunnel = false;
      const viaduct = this.viaductUnder(x, y);
      this.raised = !!viaduct && viaduct.rise > RAISED;
      this.feet = viaduct ? viaduct.h : (this.deckUnder(x, y) ?? this.groundAt(x, y));
    }
    const eye = this.feet + EYE_HEIGHT;
    this.camera.position.y += (eye - this.camera.position.y) * Math.min(1, dt * 12);
  }

  move(dt) {
    const k = this.keys;
    // keyboard and touch joystick add together
    const ahead = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0) + this.stick.y;
    const side = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0) + this.stick.x;
    const push = Math.min(1, Math.hypot(ahead, side)); // a joystick pushed halfway walks at half speed
    if (push < 0.05) return;

    const forward = this.camera.getWorldDirection(new THREE.Vector3());
    forward.y = 0;
    forward.normalize();
    const right = new THREE.Vector3(-forward.z, 0, forward.x);
    const move = forward.multiplyScalar(ahead).add(right.multiplyScalar(side)).normalize();
    const speed = k.has('ShiftLeft') || k.has('ShiftRight') || this.running ? RUN_SPEED : WALK_SPEED;
    const distance = Math.min(speed * push * dt, 2); // never jump through a wall after a long frame

    const x = this.camera.position.x;
    const y = -this.camera.position.z;
    const dx = move.x * distance;
    const dy = -move.z * distance;

    // Try the full step; if a wall is in the way, slide along it.
    let next = this.clamp(x + dx, y + dy);
    if (this.blocked(...next)) next = this.clamp(x + dx, y);
    if (this.blocked(...next)) next = this.clamp(x, y + dy);
    if (this.blocked(...next)) return;
    this.camera.position.x = next[0];
    this.camera.position.z = -next[1];
  }
}
