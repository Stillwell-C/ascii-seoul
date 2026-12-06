import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { SHOW_WALKWAYS } from './kinds.js';

const TUNNEL_STEP = 1.6; // how far a tunnel floor can be from your feet and still be stepped onto

const EYE_HEIGHT = 1.7; // meters
const WALK_SPEED = 7; // meters per second (a brisk jog; real walking pace feels too slow)
const RUN_SPEED = 22;
const BODY_RADIUS = 0.5;
const STEP_UP = 0.9; // the tallest rise you can walk up in one step; anything higher is overhead
const GRID = 40; // size in meters of the lookup squares used for collisions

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
    const tunnelGrid = new Map();
    this.tiles.set(data.key, { grid, deckGrid, tunnelGrid, bounds: data.bounds, heightAt });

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
  enter(worldX, worldZ, dirX, dirZ, lockMouse = true) {
    this.feet = 0;
    this.inTunnel = false;
    const [x, y] = this.openSpotNear(worldX, -worldZ);
    this.feet = this.groundAt(x, y);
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
      this.feet = this.deckUnder(x, y) ?? this.groundAt(x, y);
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
