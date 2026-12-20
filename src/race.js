// A time trial: drive a marked circuit through checkpoints, against the clock.
//
// The circuit comes from a small file made by scripts/make-course.mjs: the route as
// one line along real streets, and checkpoints spaced along it (the first is the
// start and finish). Here that becomes a gate standing over the road at the next
// checkpoint, an arrow at the top of the screen pointing to it, the route drawn on
// the minimap, and a lap clock. Your best lap is remembered on this device and drives
// round with you as a ghost: a see-through car to chase, with the gap to it called
// out at each checkpoint.
//
// The same circuit can be raced against cars the computer drives (see rival.js):
// a set number of laps from a standing start, first across the line wins.
import * as THREE from 'three';
import { KIND } from './kinds.js';
import { Car, CarModel, MODELS } from './car.js';
import { Route, Progress, makeDriver, collide } from './rival.js';

const REACH = 11; // meters beyond the road's edge that still counts as through the gate
const GATE_HEIGHT = 8;
const AMBER = [1.0, 0.72, 0.2];
const FINISH = [1.0, 0.45, 0.75];
const SAMPLE = 0.1; // seconds between recorded positions of a lap
const RIVAL_PAINT = [[0.95, 0.25, 0.2], [0.2, 0.75, 0.95], [0.95, 0.8, 0.2], [0.35, 0.9, 0.4], [0.75, 0.4, 0.95], [0.95, 0.55, 0.15], [0.9, 0.9, 0.9]];
const PLACES = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'];
// The starting grid, front to back: [meters left of the middle of the road, meters behind the line].
// Rivals fill it from the front, quickest first; you take the next place.
const GRID = [[2.2, 0], [-2.2, 0], [2.2, 8], [-2.2, 8], [2.2, 16], [-2.2, 16], [2.2, 24], [-2.2, 24]];
// How each rival compares with the skill asked for: one better, one level, one worse.
const FORM = [0.1, 0.06, 0.02, -0.02, -0.06, -0.1, -0.15];

// m:ss.t
export function clockText(seconds) {
  const tenths = Math.floor(seconds * 10);
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`;
}

// A plain bright color, drawn into the same two images as everything else (see ascii.js).
function gateMaterial() {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: { uColor: { value: new THREE.Vector3(...AMBER) }, uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      varying float vUp;
      void main() {
        vUp = (modelMatrix * vec4(position, 1.0)).y;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uTime;
      varying float vUp;
      layout(location = 1) out highp vec4 outTint;
      void main() {
        // bands climbing the posts, so the gate catches the eye
        float bright = 0.6 + 0.4 * step(0.5, fract(vUp * 0.5 - uTime * 1.5));
        gl_FragColor = vec4(bright, ${KIND.WINDOW}.0 / 16.0, 1.0, 1.0);
        outTint = vec4(uColor, 1.0);
      }
    `,
  });
}

export class TimeTrial {
  // car, walker: see car.js and walk.js. minimap: draws the route (see minimap.js).
  // element: the box at the top of the screen. baseUrl: where the data files are.
  // sun, cell: shared settings of the city's material, for drawing the ghost car
  constructor({ car, walker, scene, minimap, element, baseUrl, sun, cell }) {
    Object.assign(this, { car, walker, minimap, element, baseUrl, scene, sun });
    this.rivals = []; // computer cars: { car, driver, progress, finished }
    this.racing = false; // against rivals, as opposed to against the clock
    this.active = false;
    this.course = null;
    this.arrow = element.querySelector('#race-arrow');
    this.nextText = element.querySelector('#race-next');
    this.timeText = element.querySelector('#race-time');
    this.noteText = element.querySelector('#race-note');

    this.material = gateMaterial();
    this.gate = new THREE.Group();
    const post = new THREE.BoxGeometry(0.7, 1, 0.7);
    this.posts = [new THREE.Mesh(post, this.material), new THREE.Mesh(post, this.material)];
    this.bar = new THREE.Mesh(new THREE.BoxGeometry(1, 0.9, 0.4), this.material);
    this.gate.add(...this.posts, this.bar);
    this.gate.visible = false;
    scene.add(this.gate);

    this.ghost = new CarModel(sun, { cell });
    scene.add(this.ghost.group);
  }

  // Loads a circuit. Returns where its start line is in the world and which way it faces.
  async load(id) {
    if (this.course?.id !== id) this.course = await (await fetch(`${this.baseUrl}data/courses/${id}.json`)).json();
    const start = this.course.checkpoints[0];
    return { x: start.x, z: -start.y, dirX: start.dx, dirZ: -start.dy };
  }

  // Where a place on the starting grid is: `across` meters to the left of the start
  // line's middle, `back` meters behind the line.
  grid([across, back]) {
    const start = this.course.checkpoints[0];
    return [start.x - start.dy * across - start.dx * back, -(start.y + start.dx * across - start.dy * back), start.dx, -start.dy];
  }

  // Your place on the grid: alone on the line in a time trial, at the back of the field in a race.
  myGrid() {
    return this.racing ? GRID[Math.min(this.rivals.length, GRID.length - 1)] : [0, 0];
  }

  // Puts the car on the start line and begins the countdown (once the streets there have loaded).
  // rivals: how many computer cars to race (0: a time trial, against the clock and your own ghost)
  // laps: how long a race is. skill: how good the rivals are, about 0.6 to 1.
  start({ rivals = 0, laps = 2, skill = 0.8 } = {}) {
    this.stop();
    this.racing = rivals > 0;
    this.laps = laps;
    this.route = this.route?.line === this.course.line ? this.route : Object.assign(new Route(this.course.line, this.course.room), { line: this.course.line });
    const start = this.course.checkpoints[0];
    const line = this.route.nearest(start.x, start.y);
    this.rivals = [];
    for (let i = 0; i < Math.min(rivals, GRID.length - 1); i++) {
      const everyone = () => [this.car, ...this.rivals.map((r) => r.car)];
      const made = { finished: null };
      made.driver = makeDriver(this.route, skill + FORM[i % FORM.length], () => everyone().filter((c) => c !== made.car), GRID[i][0] * 0.8); // each keeps to its side of the road
      made.car = new Car(null, this.walker, this.scene, this.sun, { driver: made.driver, paint: RIVAL_PAINT[i % RIVAL_PAINT.length], model: Math.floor(Math.random() * MODELS.length) });
      made.car.enter(...this.grid(GRID[i]));
      made.car.hold = true;
      made.progress = new Progress(this.route, made.car.x, made.car.y, line);
      this.rivals.push(made);
    }
    this.car.enter(...this.grid(this.myGrid()));
    this.progress = new Progress(this.route, this.car.x, this.car.y, line);
    this.result = '';
    this.car.hold = true;
    this.active = true;
    this.phase = 'loading'; // then 'countdown', then 'racing'
    this.countdown = 3.5;
    this.clock = 0; // seconds into this lap
    this.lap = 1;
    this.next = 1; // the checkpoint to reach
    this.last = null;
    this.best = this.racing ? null : Number(localStorage.getItem(`ascii-seoul.best.${this.course.id}`)) || null;
    // The best lap as driven: { path: [x, y, heading, height, ...] every SAMPLE seconds, splits: [time at each checkpoint] }
    this.bestLap = null;
    try {
      if (!this.racing) this.bestLap = JSON.parse(localStorage.getItem(`ascii-seoul.ghost.${this.course.id}`));
    } catch {}
    this.path = []; // this lap so far, the same way
    this.splits = [];
    this.note = '';
    this.noteUntil = 0;
    this.total = 0;
    this.element.hidden = false;
    this.minimap.course = this.course;
    this.aim();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.car.hold = false;
    this.element.hidden = true;
    this.gate.visible = false;
    this.ghost.group.visible = false;
    for (const rival of this.rivals) {
      this.scene.remove(rival.car.group);
      rival.car.material.dispose();
    }
    this.rivals = [];
    this.minimap.others = null;
    this.minimap.course = null;
    this.minimap.target = null;
  }

  // Stands the gate over the next checkpoint.
  aim() {
    const point = this.course.checkpoints[this.next];
    const half = point.w / 2 + 1.5;
    // across the road: to the left of the way you drive through
    const [ax, ay] = [-point.dy, point.dx];
    let top = -Infinity;
    this.posts.forEach((post, i) => {
      const side = i ? 1 : -1;
      const [x, y] = [point.x + ax * half * side, point.y + ay * half * side];
      const ground = this.walker.groundAt(x, y);
      top = Math.max(top, ground + GATE_HEIGHT);
      post.position.set(x, ground + GATE_HEIGHT / 2, -y);
      post.scale.y = GATE_HEIGHT;
    });
    this.bar.position.set(point.x, top, -point.y);
    this.bar.scale.x = half * 2 + 0.7;
    this.bar.rotation.y = Math.atan2(point.dx, -point.dy);
    this.material.uniforms.uColor.value.set(...(this.next === 0 ? FINISH : AMBER));
    this.gate.visible = true;
    this.minimap.target = point;
    this.aimedOnGround = this.loaded(point.x, point.y);
  }

  // Is the map loaded at a point? (Until it is, nothing there is solid and the ground reads as flat.)
  loaded(x, y) {
    for (const { bounds: b } of this.walker.tiles.values()) if (x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY) return true;
    return false;
  }

  say(text, seconds = 3.5) {
    this.note = text;
    this.noteUntil = this.total + seconds;
  }

  update(dt) {
    if (!this.active) return;
    const { car, course } = this;
    this.total += dt;
    this.material.uniforms.uTime.value = this.total;
    const point = course.checkpoints[this.next];
    // the gate was stood up before the ground there had loaded: stand it again
    if (!this.aimedOnGround && this.loaded(point.x, point.y)) this.aim();

    if (this.phase === 'loading') {
      this.say('loading the circuit…', 1);
      if (this.loaded(car.x, car.y)) {
        const start = course.checkpoints[0];
        car.enter(...this.grid(this.myGrid())); // again, now that the ground is there
        car.hold = true;
        this.rivals.forEach((rival, i) => {
          rival.car.enter(...this.grid(GRID[i]));
          rival.car.hold = true;
        });
        this.phase = 'countdown';
      }
    } else if (this.phase === 'countdown') {
      this.countdown -= dt;
      this.say(this.countdown > 0.5 ? String(Math.ceil(this.countdown - 0.5)) : 'GO', 1);
      if (this.countdown <= 0.5) {
        car.hold = false;
        for (const rival of this.rivals) rival.car.hold = false;
        this.phase = 'racing';
      }
    } else if (this.phase === 'finished') {
      this.drive(dt); // the others carry on round
    } else if (this.racing) {
      this.clock += dt;
      this.drive(dt);
      if (Math.hypot(car.x - point.x, car.y - point.y) < point.w / 2 + REACH) this.passRacing();
    } else {
      this.clock += dt;
      // keep a record of the lap, and move the ghost of the best one
      while (this.path.length / 4 <= this.clock / SAMPLE) this.path.push(Math.round(car.x * 10) / 10, Math.round(car.y * 10) / 10, Math.round(car.heading * 100) / 100, Math.round(car.height * 10) / 10);
      this.haunt();
      if (Math.hypot(car.x - point.x, car.y - point.y) < point.w / 2 + REACH) this.pass();
    }
    this.show();
  }

  // The computer cars' turn: they drive, bump, and are counted round.
  drive(dt) {
    for (const rival of this.rivals) {
      rival.car.update(dt);
      const back = rival.driver.rescue(rival.car); // jammed against a wall: back onto the route
      if (back) rival.car.enter(back.x, -back.y, Math.cos(back.heading), -Math.sin(back.heading), rival.car.height); // (staying up on a raised road)
    }
    collide([this.car, ...this.rivals.map((r) => r.car)]);
    this.progress.update(this.car.x, this.car.y);
    for (const rival of this.rivals) {
      rival.progress.update(rival.car.x, rival.car.y);
      if (rival.finished === null && rival.progress.laps >= this.laps) rival.finished = this.clock;
    }
    this.minimap.others = this.rivals.map((r) => r.car);
  }

  // Where you are running: 1 for first.
  place() {
    return 1 + this.rivals.filter((r) => r.finished !== null || r.progress.meters >= this.progress.meters).length;
  }

  // Through a checkpoint in a race.
  passRacing() {
    if (this.next === 0) {
      if (this.lap >= this.laps) {
        // across the line for the last time
        const beaten = this.rivals.filter((r) => r.finished !== null);
        const place = PLACES[beaten.length];
        const behind = beaten.length ? ` · ${(this.clock - Math.min(...beaten.map((r) => r.finished))).toFixed(1)} s behind` : '';
        this.result = `finished ${place}${behind} · ${clockText(this.clock)}`;
        this.phase = 'finished';
        this.gate.visible = false;
        this.minimap.target = null;
        return;
      }
      this.lap += 1;
      this.say(this.lap === this.laps ? 'last lap' : `lap ${this.lap} of ${this.laps}`, 3);
    }
    this.next = (this.next + 1) % this.course.checkpoints.length;
    this.aim();
  }

  // Puts the ghost where the best lap was at this moment of it.
  haunt() {
    const path = this.bestLap?.path;
    const at = this.clock / SAMPLE;
    const i = Math.floor(at);
    if (!path || (i + 1) * 4 >= path.length) {
      this.ghost.group.visible = false; // no best lap yet, or it has finished
      return;
    }
    const t = at - i;
    const [x0, y0, h0, z0, x1, y1, h1, z1] = path.slice(i * 4, i * 4 + 8);
    const turn = Math.atan2(Math.sin(h1 - h0), Math.cos(h1 - h0)); // the short way round
    this.ghost.put(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, z0 + (z1 - z0) * t, h0 + turn * t);
    this.ghost.group.visible = true;
  }

  // Through the checkpoint.
  pass() {
    const count = this.course.checkpoints.length;
    // how this lap stands against the best one, here
    this.splits.push(Math.round(this.clock * 100) / 100);
    const then = this.bestLap?.splits?.[this.splits.length - 1];
    const gap = then ? this.clock - then : null;
    const gapText = gap === null ? '' : `${gap < 0 ? '−' : '+'}${Math.abs(gap).toFixed(1)} s`;
    if (this.next === 0) {
      // the finish line: a lap done, and straight into the next
      const time = this.clock;
      const record = !this.best || time < this.best;
      if (record) {
        this.best = time;
        localStorage.setItem(`ascii-seoul.best.${this.course.id}`, time.toFixed(2));
        this.bestLap = { path: this.path, splits: this.splits };
        try {
          localStorage.setItem(`ascii-seoul.ghost.${this.course.id}`, JSON.stringify(this.bestLap));
        } catch {} // no room to keep it: the ghost lasts until the page is closed
      }
      this.say(`lap ${this.lap}: ${clockText(time)}${record ? ' · best yet' : gapText ? ` · ${gapText}` : ''}`, 6);
      this.path = [];
      this.splits = [];
      this.last = time;
      this.lap += 1;
      this.clock = 0;
    }
    else if (gapText) this.say(gapText, 2.5);
    this.next = (this.next + 1) % count;
    this.aim();
  }

  show() {
    const { car, course } = this;
    this.arrow.style.visibility = this.phase === 'finished' ? 'hidden' : '';
    if (this.phase === 'finished') {
      if (this.nextText.textContent !== this.result) this.nextText.textContent = this.result;
      this.timeText.textContent = 'k race menu';
      this.noteText.textContent = '';
      return;
    }
    const point = course.checkpoints[this.next];
    const [dx, dy] = [point.x - car.x, point.y - car.y];
    // which way the checkpoint lies from the way the car points: 0 ahead, positive to the left
    const off = Math.atan2(dy, dx) - car.heading;
    this.arrow.style.transform = `rotate(${(-off).toFixed(2)}rad)`;
    const count = course.checkpoints.length;
    const which = this.next === 0 ? 'finish line' : `checkpoint ${this.next}/${count - 1}`;
    const next = `${Math.round(Math.hypot(dx, dy) / 10) * 10} m · ${which}`;
    if (this.nextText.textContent !== next) this.nextText.textContent = next;
    const time = this.racing
      ? `lap ${this.lap}/${this.laps} · ${clockText(this.clock)} · ${PLACES[this.place() - 1]} of ${this.rivals.length + 1}`
      : `lap ${this.lap} · ${clockText(this.clock)}` + (this.best ? ` · best ${clockText(this.best)}` : '');
    if (this.timeText.textContent !== time) this.timeText.textContent = time;
    const note = this.total < this.noteUntil ? this.note : '';
    if (this.noteText.textContent !== note) this.noteText.textContent = note;
  }
}
