// A car the computer drives round a race circuit, and the bookkeeping for a race:
// how far round each car is, and cars bumping into each other.
//
// Before the race the driver works out a racing line: the route with its corners
// rounded off as far as the road's width allows. Then, for every few meters of it,
// how fast that spot can be taken: slower where the line bends, and slow early enough
// before a bend to have braked for it. It drives at the edge of what the tires hold,
// and a little over: into a sharp corner it flicks the handbrake to swing the tail
// round, then drives out on the throttle with the car sliding. `skill` scales how
// much of that it dares: 1 is flat out.
import { steerLimit, CAR } from './car.js';

const SPACING = 4; // meters between the points the route is resampled to
const CHORD = 14; // meters either side of a point used to measure how sharply the route bends there
const TOP_SPEED = 37; // m/s
const CUT = Number(globalThis.process?.env?.CUT) || 12; // meters the racing line may stray from the middle of the road
const MARGIN = Number(globalThis.process?.env?.MARGIN) || 3.5; // meters the racing line keeps from a building
const OVER = Number(globalThis.process?.env?.OVER) || 1.45; // corner speed, as a multiple of what the tires hold without sliding
const BRAKING = Number(globalThis.process?.env?.BRAKING) || 11.5; // m/s² it trusts the brakes for
const FLICK = Number(globalThis.process?.env?.FLICK ?? 0.3); // seconds of handbrake into a sharp corner
const NARROW = 8; // meters to a building, on either side, under which a stretch counts as narrow
const NARROW_OVER = Number(globalThis.process?.env?.NARROW_OVER) || 0.9; // the same, where buildings stand close
const TIGHT_OVER = Number(globalThis.process?.env?.TIGHT_OVER) || 0.95; // and through a right-angle turn, where running wide means the far wall
const SHARP = 0.7; // radians: a corner that turns more than this within a few car lengths gets the handbrake

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// A circuit as evenly spaced points, for following and for measuring progress.
export class Route {
  // line: [x, y, ...], closed (the last point is the first again)
  // room: for each resampled point, meters clear of buildings to its left and right (from
  // make-course.mjs), or nothing if that isn't known
  constructor(line, room = null) {
    const xs = [];
    const ys = [];
    let carry = 0;
    for (let i = 0; i < line.length - 2; i += 2) {
      const [ax, ay, bx, by] = [line[i], line[i + 1], line[i + 2], line[i + 3]];
      const length = Math.hypot(bx - ax, by - ay);
      for (let d = carry; d < length; d += SPACING) {
        xs.push(ax + ((bx - ax) * d) / length);
        ys.push(ay + ((by - ay) * d) / length);
      }
      carry = (carry - length) % SPACING;
      if (carry < 0) carry += SPACING;
    }
    this.x = xs;
    this.y = ys;
    this.count = xs.length;
    // The racing line: each point pulled toward the middle of its neighbors, over and over,
    // which rounds the corners off. A point only moves across the road, and no further
    // than the buildings allow (less a car's width and a margin), or CUT at most.
    const rx = xs.slice();
    const ry = ys.slice();
    const known = room && room.length === xs.length * 2;
    this.across = xs.map(() => 0); // how far left of the middle of the road the racing line runs at each point
    for (let pass = 0; pass < 500; pass++) {
      for (let i = 0; i < rx.length; i++) {
        const [a, b] = [this.wrap(i - 1), this.wrap(i + 1)];
        const [tx, ty] = [xs[b] - xs[a], ys[b] - ys[a]];
        const span = Math.hypot(tx, ty) || 1;
        const [nx, ny] = [-ty / span, tx / span]; // across the road, to the left
        const pullX = rx[i] + 0.5 * ((rx[a] + rx[b]) / 2 - rx[i]);
        const pullY = ry[i] + 0.5 * ((ry[a] + ry[b]) / 2 - ry[i]);
        // (where a building is closer than the margin, the limit on that side goes past the
        // middle: the line is made to keep over to the other side)
        const toLeft = known ? Math.min(CUT, room[i * 2] - MARGIN) : CUT * 0.6;
        const toRight = known ? Math.min(CUT, room[i * 2 + 1] - MARGIN) : CUT * 0.6;
        const across = toLeft < -toRight ? (toLeft - toRight) / 2 : clamp((pullX - xs[i]) * nx + (pullY - ys[i]) * ny, -toRight, toLeft);
        this.across[i] = across;
        rx[i] = xs[i] + nx * across;
        ry[i] = ys[i] + ny * across;
      }
    }
    this.rx = rx;
    this.ry = ry;
    this.room = known ? room : null;
    // Where buildings stand close on either side (here or just ahead), there is no room to
    // slide: those stretches are driven tidily.
    this.narrow = xs.map((_, i) => {
      if (!known) return false;
      for (let k = -3; k <= 9; k++) {
        const j = this.wrap(i + k);
        if (Math.min(room[j * 2], room[j * 2 + 1]) < NARROW) return true;
      }
      return false;
    });
    this.length = this.count * SPACING; // near enough
  }

  wrap(i) {
    return ((i % this.count) + this.count) % this.count;
  }

  // The route point nearest a map position. near: the index it was last time, to search
  // only around there (so crossing or doubling-back parts of the route can't confuse it).
  nearest(x, y, near = null) {
    let best = Infinity;
    let at = 0;
    const [from, to] = near === null ? [0, this.count - 1] : [near - 6, near + 25];
    for (let k = from; k <= to; k++) {
      const i = this.wrap(k);
      const d = (this.x[i] - x) ** 2 + (this.y[i] - y) ** 2;
      if (d < best) {
        best = d;
        at = i;
      }
    }
    return at;
  }

  // How much the racing line turns over the next `meters` from a point, in radians.
  bend(i, meters) {
    const n = Math.round(meters / SPACING);
    const [a, b, c] = [this.wrap(i), this.wrap(i + 1), this.wrap(i + n)];
    const d = this.wrap(c + 1);
    return Math.abs(wrapAngle(Math.atan2(this.ry[d] - this.ry[c], this.rx[d] - this.rx[c]) - Math.atan2(this.ry[b] - this.ry[a], this.rx[b] - this.rx[a])));
  }

  // How fast each point of the racing line can be taken, for a driver of some skill.
  speeds(skill) {
    const n = this.count;
    const reach = Math.round(CHORD / SPACING);
    const limit = new Array(n);
    for (let i = 0; i < n; i++) {
      // the circle through this point and the ones CHORD before and after it
      const [a, b] = [this.wrap(i - reach), this.wrap(i + reach)];
      const [ux, uy, vx, vy] = [this.rx[i] - this.rx[a], this.ry[i] - this.ry[a], this.rx[b] - this.rx[i], this.ry[b] - this.ry[i]];
      const bend = Math.abs(wrapAngle(Math.atan2(vy, vx) - Math.atan2(uy, ux)));
      const radius = bend < 0.01 ? 1e6 : Math.hypot(this.rx[b] - this.rx[a], this.ry[b] - this.ry[a]) / (2 * Math.sin(bend));
      // Over the tires' limit by a margin: the car is meant to be sliding through.
      // (a weaker driver also lifts a little early on the straights)
      limit[i] = Math.min(TOP_SPEED * (0.86 + 0.14 * skill), Math.sqrt((this.narrow[i] ? NARROW_OVER : OVER + (TIGHT_OVER - OVER) * clamp((this.bend(i - 4, 32) - 0.5) / 0.5, 0, 1)) * skill * CAR.grip * CAR.gravity * Math.abs(radius)));
    }
    // going backwards round the circuit (twice, to carry over the start line): never faster
    // than can be braked down from in time for what comes next
    const braking = BRAKING * skill;
    for (let k = 2 * n; k >= 0; k--) {
      const i = this.wrap(k);
      limit[i] = Math.min(limit[i], Math.sqrt(limit[this.wrap(i + 1)] ** 2 + 2 * braking * SPACING));
    }
    return limit;
  }
}

// Keeps count of how far round a car has gone: laps and meters.
export class Progress {
  // line: the route point the start line is at. A car starting behind the line starts
  // a little short of zero, so a lap is only counted when it crosses the line.
  constructor(route, x, y, line = null) {
    this.route = route;
    this.at = route.nearest(x, y);
    let behind = line === null ? 0 : this.at - line;
    if (behind > route.count / 2) behind -= route.count;
    if (behind < -route.count / 2) behind += route.count;
    this.steps = behind; // route points past the start line (goes down if the car goes backwards)
  }

  update(x, y) {
    const now = this.route.nearest(x, y, this.at);
    let moved = now - this.at;
    if (moved > this.route.count / 2) moved -= this.route.count;
    if (moved < -this.route.count / 2) moved += this.route.count;
    this.steps += moved;
    this.at = now;
  }

  get meters() {
    return this.steps * SPACING;
  }
  get laps() {
    return Math.floor(this.steps / this.route.count);
  }
}

// Makes the driver function for a computer car (see Car in car.js).
// others(): the other cars on the road, to avoid running into the back of.
// lane: how far to the left of the route it likes to run, in meters (so cars starting
// side by side don't all dive for the same line).
export function makeDriver(route, skill, others, lane = 0) {
  const limit = route.speeds(skill);
  let at = null;
  let side = lane; // meters to the left of the route it is currently aiming
  let stuck = 0; // seconds spent going nowhere
  let laneFor = 9; // seconds left of keeping to its starting lane
  let flick = 0; // seconds of handbrake still to go
  let flicked = false; // this corner has had its flick

  const driver = (car, dt) => {
    at = route.nearest(car.x, car.y, at);
    const speed = Math.hypot(car.vx, car.vy);

    // a car close ahead and going slower: pull out to one side of it, and don't ram it
    // its own side of the road off the line, fading out over the first few seconds
    if (!car.hold) laneFor = Math.max(0, laneFor - dt);
    let wantSide = lane * Math.min(1, laneFor / 3);
    let caution = 1;
    for (const other of others()) {
      const [dx, dy] = [other.x - car.x, other.y - car.y];
      const ahead = dx * Math.cos(car.heading) + dy * Math.sin(car.heading);
      const left = -dx * Math.sin(car.heading) + dy * Math.cos(car.heading);
      if (ahead < 1 || ahead > 6 + speed * 0.9 || Math.abs(left) > 2.4) continue;
      if (Math.hypot(other.vx, other.vy) > speed - 1) continue;
      wantSide = left > 0 ? -3.2 : 3.2; // pass on the side it isn't
      if (ahead < 7) caution = 0.5;
    }
    // A building close beside the route just ahead: keep over to the other side.
    // (The route is the middle of the road as mapped, and now and then a building crowds it.)
    for (const k of [2, 4, 6, 8]) {
      const [p, q] = [route.wrap(at + k), route.wrap(at + k + 1)];
      const [tx, ty] = [route.rx[q] - route.rx[p], route.ry[q] - route.ry[p]];
      const span = Math.hypot(tx, ty) || 1;
      const wall = (across) => {
        const [wx, wy] = [route.rx[p] - (ty / span) * across, route.ry[p] + (tx / span) * across];
        return car.walker.spotBlocked(wx, wy) || (car.walker.trees && car.walker.treesNear(wx, wy, 1.2).length > 0);
      };
      const [onLeft, onRight] = [wall(wantSide + 2.2), wall(wantSide - 2.2)];
      if (onLeft && !onRight) wantSide -= 2;
      else if (onRight && !onLeft) wantSide += 2;
      if (onLeft || onRight) break;
    }
    side += clamp(wantSide - side, -4 * dt, 4 * dt);

    // steer at a point ahead on the route
    const look = 6 + speed * 0.45;
    const i = route.wrap(at + Math.round(look / SPACING));
    const j = route.wrap(i + 1);
    const [tx, ty] = [route.rx[j] - route.rx[i], route.ry[j] - route.ry[i]];
    const span = Math.hypot(tx, ty) || 1;
    const aimX = route.rx[i] - (ty / span) * side;
    const aimY = route.ry[i] + (tx / span) * side;
    const off = wrapAngle(Math.atan2(aimY - car.y, aimX - car.x) - car.heading);
    const turn = Math.atan((2 * CAR.wheelbase * Math.sin(off)) / Math.hypot(aimX - car.x, aimY - car.y));
    const wheel = clamp(turn / steerLimit(speed), -1, 1);

    // hold the speed this stretch can take
    const want = limit[route.wrap(at + 1)] * caution;
    let pedal;
    if (car.forwardSpeed < want - 1) pedal = 1;
    else if (car.forwardSpeed > want + 4) pedal = -1;
    else if (car.forwardSpeed > want + 1) pedal = -0.4;
    else pedal = 0.35;
    // pointing well away from the route (after a knock, or a slide gone too far): ease off while it sorts itself out
    if (Math.abs(off) > 1.1 && speed > 8) pedal = -0.5;

    // Into a sharp corner: a flick of the handbrake with the wheel turned swings the tail round.
    // One flick a corner, just as the car starts to turn in.
    const sharp = route.bend(at, 22) > SHARP;
    if (!sharp) flicked = false;
    if (sharp && !flicked && speed > 11 && Math.abs(wheel) > 0.5 && !route.narrow[at]) {
      flicked = true;
      flick = FLICK * skill;
    }
    let handbrake = 0;
    if (flick > 0) {
      flick -= dt;
      handbrake = 1;
      pedal = Math.max(pedal, 0); // off the brakes while the tail comes round
    }

    stuck = speed < 1 && !car.hold ? stuck + dt : 0;
    return { pedal, wheel, handbrake };
  };

  // Jammed against something for a few seconds: this says where to put the car back on the route.
  // Jammed for a few seconds: where to put the car back. The nearest clear spot on the
  // racing line, from here on.
  driver.rescue = (car) => {
    if (stuck < 3) return null;
    stuck = 0;
    side = 0;
    for (let k = 0; k < 20; k++) {
      const [i, j] = [route.wrap(at + k), route.wrap(at + k + 1)];
      const heading = Math.atan2(route.ry[j] - route.ry[i], route.rx[j] - route.rx[i]);
      if (k === 19 || !car.blocked(route.rx[i], route.ry[i], heading)) return { x: route.rx[i], y: route.ry[i], heading };
    }
    return null;
  };
  return driver;
}

// Cars are solid to each other. Each is two discs, front and back; where discs of two
// cars overlap, the cars are pushed apart and trade the speed they were closing at.
const DISC = 0.92; // meters, radius
const DISC_AT = 1.05; // meters from the middle of the car to each disc
export function collide(cars) {
  for (let a = 0; a < cars.length; a++) {
    for (let b = a + 1; b < cars.length; b++) {
      const [p, q] = [cars[a], cars[b]];
      if (Math.abs(p.x - q.x) > 6 || Math.abs(p.y - q.y) > 6 || Math.abs(p.height - q.height) > 2.5) continue;
      for (const s of [-1, 1]) {
        for (const t of [-1, 1]) {
          const px = p.x + Math.cos(p.heading) * DISC_AT * s;
          const py = p.y + Math.sin(p.heading) * DISC_AT * s;
          const qx = q.x + Math.cos(q.heading) * DISC_AT * t;
          const qy = q.y + Math.sin(q.heading) * DISC_AT * t;
          const gap = Math.hypot(qx - px, qy - py);
          if (gap >= DISC * 2 || gap < 0.01) continue;
          const [nx, ny] = [(qx - px) / gap, (qy - py) / gap];
          const push = (DISC * 2 - gap) / 2;
          // apart, unless that would put a car into a wall
          if (!p.blocked(p.x - nx * push, p.y - ny * push, p.heading)) [p.x, p.y] = [p.x - nx * push, p.y - ny * push];
          if (!q.blocked(q.x + nx * push, q.y + ny * push, q.heading)) [q.x, q.y] = [q.x + nx * push, q.y + ny * push];
          const closing = (p.vx - q.vx) * nx + (p.vy - q.vy) * ny;
          if (closing > 0) {
            // equal cars: each takes the other's share of the closing speed, less a little lost in the knock
            const swap = closing * 0.55;
            p.vx -= nx * swap;
            p.vy -= ny * swap;
            q.vx += nx * swap;
            q.vy += ny * swap;
          }
        }
      }
    }
  }
}
