// Driving: an angular 1980s wedge with slats over its rear window, followed by a
// camera a few meters behind.
//
// The handling is Marco Monster's "Car Physics for Games" model, by way of
// spacejack's JavaScript version (github.com/spacejack/carphysics2d, MIT license).
// The car is a point on the flat map with a heading and a velocity. Front and rear
// tires each push sideways against sliding, harder the more weight is on them, up
// to the limit of their grip; past that limit the car slides. Nothing here knows
// about wheels on suspension: the car's height and tilt simply follow the ground.
//
// The world is the one walking uses (see walk.js): buildings block, tunnels and
// walkways carry you. Map coordinates: x = east, y = north; the 3D world's z is -north.
import * as THREE from 'three';
import { KIND } from './kinds.js';
import { RAISED, TRUNK } from './walk.js';

// ---------- how it handles ----------

const MASS = 1200; // kg
const TO_FRONT_AXLE = 1.25; // meters from the middle of the car
const TO_REAR_AXLE = 1.25;
const WHEELBASE = TO_FRONT_AXLE + TO_REAR_AXLE;
const CG_HEIGHT = 0.55; // how high the car's weight sits: higher shifts more weight when braking
const WEIGHT_SHIFT = 0.2;
const GRAVITY = 9.81;
const ENGINE = 8500; // newtons at full throttle
const REVERSE = 4500;
const REVERSE_TOP = 7; // m/s: reverse gear runs out early
const ENGINE_BRAKING = 700; // newtons holding the car back with your foot off the throttle
const BRAKES = 13000;
const HANDBRAKE = 5000;
const AIR = 6.5; // air resistance: with ENGINE, sets the top speed (about 130 km/h)
const ROUGH = 330; // the same on rough ground beside the road: tops out near 65 km/h
const ROLLING = 10; // rolling resistance
// The most sideways force a tire gives, as a multiple of the weight on it. This is what
// decides how fast a corner can be taken before the car slides: lower slides sooner.
// The rear holds a little better than the front, which keeps slides catchable; it is
// the throttle that lets the tail go (POWER_SLIDE).
const GRIP = 1.3;
const GRIP_REAR = 1.45;
const POWER_SLIDE = 0.12; // share of rear grip given up at full throttle with the wheel hard over
const HANDBRAKE_GRIP = 0.55; // share of the rear tires' grip left with the handbrake on
const STIFFNESS_FRONT = 5.0; // how sharply sideways force builds as a tire starts to slip
const STIFFNESS_REAR = 6.5;
const MAX_STEER = 0.6; // radians, at a standstill
const STEER_SPEED = 2.2; // how fast the wheel turns, per second (it returns to center faster)
const STEP = 1 / 120; // seconds: the model is worked in small fixed steps

// The outline used for bumping into buildings: half length and half width.
const HALF_LENGTH = 2.05;
const HALF_WIDTH = 0.8;

// ---------- the camera ----------

const CAMERA_BACK = 6.5; // meters behind the car
const CAMERA_UP = 2.3;
const SLIDE_VIEW = 0.7; // how much of a slide the camera leaves showing (0: always square behind the car)
const FOV = 66; // widens a little with speed
const FOV_FAST = 80;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// How far the front wheels can be turned at a speed (m/s), in radians: less the faster you go.
export const steerLimit = (speed) => MAX_STEER * (1 - Math.min(speed, 38) / 46);
export const CAR = { wheelbase: WHEELBASE, grip: GRIP, gravity: GRAVITY };
const sign = (v) => (v < 0 ? -1 : 1);
const OUTLINE = [[1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 0], [0, 1], [0, -1], [0.5, 1], [0.5, -1], [-0.5, 1], [-0.5, -1]];
const UNSTICK_SPEED = 8; // meters a second at which a car wedged inside something is eased out

// ---------- what it looks like ----------

const BODY = [0.93, 0.92, 0.88]; // off-white
const DARK = [0.16, 0.17, 0.19]; // bumpers, tires
const GLASS = [0.2, 0.34, 0.5];
const TAIL = [1.0, 0.16, 0.12];
const AMBER = [1.0, 0.62, 0.15];

// Each model is the car seen from the side, nose to tail over the roof, as points of
// [how far back, height, half width]. All are the same size underneath (same wheels,
// same handling); only the bodywork differs.
//   slats: louvres over the rear window. wing: a rear wing, [how far back, height, half width].
export const MODELS = [
  {
    // Low sharp nose, flat hood, raked windshield, short roof, and a long sloping rear
    // window under slats, down to a stubby tail.
    name: 'fastback',
    noseLow: [-2.15, 0.24, 0.8],
    nose: [-2.15, 0.54, 0.82],
    scuttle: [-0.75, 0.8, 0.85], // where hood meets windshield
    roofFront: [-0.05, 1.2, 0.66],
    roofRear: [0.7, 1.2, 0.66],
    deck: [1.72, 0.88, 0.83], // the bottom of the rear window
    tailTop: [2.15, 0.84, 0.83],
    tailLow: [2.15, 0.3, 0.8],
    slats: true,
  },
  {
    // A wedge: the nose a blade near the ground, hood and windshield almost one line,
    // the cabin far forward, a slatted engine cover and a wing.
    name: 'wedge',
    noseLow: [-2.15, 0.2, 0.8],
    nose: [-2.15, 0.36, 0.84],
    scuttle: [-0.95, 0.66, 0.88],
    roofFront: [-0.05, 1.06, 0.6],
    roofRear: [0.5, 1.06, 0.6],
    deck: [1.6, 0.8, 0.88],
    tailTop: [2.15, 0.78, 0.88],
    tailLow: [2.15, 0.3, 0.84],
    slats: true,
    wing: [1.9, 1.12, 0.86],
  },
  {
    // A three-box coupe: long hood, upright cabin, and a flat trunk behind a steep rear window.
    name: 'coupe',
    noseLow: [-2.15, 0.26, 0.8],
    nose: [-2.15, 0.64, 0.82],
    scuttle: [-0.7, 0.84, 0.84],
    roofFront: [-0.2, 1.24, 0.68],
    roofRear: [0.75, 1.24, 0.68],
    deck: [1.25, 0.9, 0.83],
    tailTop: [2.15, 0.88, 0.83],
    tailLow: [2.15, 0.32, 0.8],
  },
  {
    // A boxy hatchback: short nose, tall roof carried almost to the tail, and a small roof spoiler.
    name: 'hatch',
    noseLow: [-2.05, 0.28, 0.8],
    nose: [-2.05, 0.68, 0.82],
    scuttle: [-0.95, 0.88, 0.84],
    roofFront: [-0.4, 1.32, 0.7],
    roofRear: [1.45, 1.3, 0.7],
    deck: [2.0, 0.9, 0.82],
    tailTop: [2.1, 0.86, 0.82],
    tailLow: [2.1, 0.32, 0.8],
    wing: [1.55, 1.34, 0.68],
  },
];
const WHEEL_RADIUS = 0.32;
const WHEEL_WIDTH = 0.24;
const WHEELS = { front: -1.3, rear: 1.25, out: 0.8 };

// Collects flat-shaded triangles. Each corner carries a color, how brightly it is
// drawn (lit: negative means "shade me by the sun", else a fixed brightness), and for
// the rear window how far down the glass it is (slat: -1 anywhere else).
class Shape {
  pos = [];
  nor = [];
  color = [];
  lit = [];
  slat = [];

  // a flat piece with corners in order; middle: a point inside the solid, to face away from
  face(corners, color, { lit = -1, slats = null, middle = [0, 0.6, 0] } = {}) {
    const [a, b, c] = corners.map((p) => new THREE.Vector3(...p));
    const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    if (normal.dot(a.clone().sub(new THREE.Vector3(...middle))) < 0) normal.negate();
    for (let i = 1; i < corners.length - 1; i++) {
      for (const k of [0, i, i + 1]) {
        this.pos.push(...corners[k]);
        this.nor.push(normal.x, normal.y, normal.z);
        this.color.push(...color);
        this.lit.push(lit);
        this.slat.push(slats ? slats[k] : -1);
      }
    }
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aColor', new THREE.Float32BufferAttribute(this.color, 3));
    g.setAttribute('aLit', new THREE.Float32BufferAttribute(this.lit, 1));
    g.setAttribute('aSlat', new THREE.Float32BufferAttribute(this.slat, 1));
    return g;
  }
}

// Local axes: x = right, y = up, z = back (so the nose points along -z).
function bodyGeometry(model) {
  const { noseLow, nose, scuttle, roofFront, roofRear, deck, tailTop, tailLow } = model;
  const shape = new Shape();
  const at = ([z, y, w], side) => [side * w, y, z];
  // across the car, from one profile point to the next
  const across = (p, q, color, options) => shape.face([at(p, -1), at(p, 1), at(q, 1), at(q, -1)], color, options);
  const between = (p, q, t) => p.map((v, i) => v + (q[i] - v) * t);

  // nose: body color above, a dark bumper below, amber indicators at the corners
  const noseMid = between(noseLow, nose, 0.45);
  across(noseMid, nose, BODY);
  across(noseLow, noseMid, DARK, { lit: 0.3 });
  const [lampLow, lampHigh] = [between(noseLow, nose, 0.52)[1], between(noseLow, nose, 0.86)[1]];
  for (const side of [-1, 1]) {
    const z = nose[0] - 0.01;
    shape.face(
      [
        [side * 0.5, lampLow, z],
        [side * 0.78, lampLow, z],
        [side * 0.78, lampHigh, z],
        [side * 0.5, lampHigh, z],
      ],
      AMBER,
      { lit: 0.8 },
    );
  }
  across(nose, scuttle, BODY); // hood
  across(scuttle, roofFront, GLASS, { lit: 0.3 }); // windshield
  across(roofFront, roofRear, BODY);
  // the rear window: under slats, or plain glass
  if (model.slats) across(roofRear, deck, BODY, { slats: [0, 0, 1, 1] });
  else across(roofRear, deck, GLASS, { lit: 0.3 });
  across(deck, tailTop, BODY);
  // tail: a full-width light bar above a dark bumper
  const tailMid = between(tailLow, tailTop, 0.55);
  across(tailMid, tailTop, TAIL, { lit: -2 }); // -2: the brake lights (see the shader)
  across(tailLow, tailMid, DARK, { lit: 0.3 });
  across(tailLow, noseLow, DARK, { lit: 0.15 }); // underside

  for (const side of [-1, 1]) {
    // the flank, then the side glass leaning in to the roof
    shape.face([noseLow, nose, scuttle, deck, tailTop, tailLow].map((p) => at(p, side)), BODY);
    shape.face([scuttle, roofFront, roofRear, deck].map((p) => at(p, side)), GLASS, { lit: 0.3 });
  }

  if (model.wing) {
    // a flat blade across the car, on a dark post at each end
    const [z, y, w] = model.wing;
    const [chord, thick] = [0.34, 0.05];
    const middle = [0, y, z + chord / 2];
    const box = (x0, x1, y0, y1, z0, z1, color, options) => {
      const c = (x, yy, zz) => [x, yy, zz];
      const center = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
      for (const yy of [y0, y1]) shape.face([c(x0, yy, z0), c(x1, yy, z0), c(x1, yy, z1), c(x0, yy, z1)], color, { ...options, middle: center });
      for (const zz of [z0, z1]) shape.face([c(x0, y0, zz), c(x1, y0, zz), c(x1, y1, zz), c(x0, y1, zz)], color, { ...options, middle: center });
      for (const x of [x0, x1]) shape.face([c(x, y0, z0), c(x, y1, z0), c(x, y1, z1), c(x, y0, z1)], color, { ...options, middle: center });
    };
    box(-w, w, y, y + thick, z, z + chord, BODY, { middle });
    // posts down to the bodywork under the blade (none where the blade sits on the roof)
    const under = z + chord / 2 > deck[0] ? between(deck, tailTop, (z + chord / 2 - deck[0]) / (tailTop[0] - deck[0] || 1))[1] : y;
    if (y - under > 0.06) for (const side of [-1, 1]) box(side * (w - 0.16), side * (w - 0.1), under, y, z + 0.08, z + chord - 0.08, DARK, { lit: 0.3 });
  }
  return shape.geometry();
}

// One wheel, centered on its own middle: an eight-sided drum.
function wheelGeometry() {
  const shape = new Shape();
  const middle = [0, 0, 0];
  const rim = (i, x) => [x, Math.cos((i / 8) * Math.PI * 2) * WHEEL_RADIUS, Math.sin((i / 8) * Math.PI * 2) * WHEEL_RADIUS];
  const half = WHEEL_WIDTH / 2;
  for (let i = 0; i < 8; i++) {
    shape.face([rim(i, -half), rim(i + 1, -half), rim(i + 1, half), rim(i, half)], DARK, { lit: 0.3, middle });
  }
  for (const x of [-half, half]) {
    shape.face(Array.from({ length: 8 }, (_, i) => rim(i, x)), DARK, { lit: 0.22, middle });
    // a pale hub cap
    shape.face(Array.from({ length: 8 }, (_, i) => rim(i, x * 1.02).map((v, k) => (k ? v * 0.5 : v))), [0.7, 0.72, 0.75], { lit: 0.6, middle });
  }
  return shape.geometry();
}

// Draws the car into the same two images as everything else (see ascii.js): what
// kind of surface and how bright, and its color.
function carMaterial(sun, ghost = null, paint = BODY) {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    defines: ghost ? { GHOST: '' } : {},
    uniforms: { uSun: sun, uBrake: { value: 0 }, uPaint: { value: new THREE.Vector3(...paint) }, uCell: ghost ? ghost.cell : { value: new THREE.Vector2(4, 7) } },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute float aLit;
      attribute float aSlat;
      varying vec3 vColor;
      varying float vLit;
      varying float vSlat;
      varying vec3 vNormal;
      void main() {
        vColor = aColor;
        vLit = aLit;
        vSlat = aSlat;
        vNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSun;
      uniform float uBrake;
      uniform vec3 uPaint;
      uniform vec2 uCell;
      varying vec3 vColor;
      varying float vLit;
      varying float vSlat;
      varying vec3 vNormal;
      layout(location = 1) out highp vec4 outTint; // the second image: color

      void main() {
        vec3 color = vColor;
        float bright = vLit;
        if (vLit < -1.5) bright = 0.55 + 0.45 * uBrake; // tail lights, brighter when braking
        else if (vLit < 0.0) {
          // paint, in this car's color, shaded by the sun
          color = uPaint;
          bright = 0.62 + 0.37 * max(dot(normalize(vNormal), uSun), 0.0);
        }
        if (vSlat >= 0.0 && fract(vSlat * 4.0 + 0.1) > 0.55) {
          // between the slats: the dark of the window
          color = vec3(0.07, 0.09, 0.13);
          bright = 0.12;
        }
        // Drawn as "window", the one kind that takes any color as given and has solid
        // blocks at the bright end of its characters.
        #ifdef GHOST
          // a ghost: only every other character is drawn, in one pale color, so the street shows through
          vec2 cell = floor(gl_FragCoord.xy / uCell);
          if (mod(cell.x + cell.y, 2.0) < 0.5) discard;
          color = mix(vec3(0.35, 0.9, 1.0), color, 0.2);
          bright = 0.35 + 0.5 * bright;
        #endif
        gl_FragColor = vec4(bright, ${KIND.WINDOW}.0 / 16.0, 1.0, 1.0);
        outTint = vec4(color, 1.0);
      }
    `,
  });
}

// The car as something to look at: body and wheels, standing on its own origin.
// ghost: { cell } draws it as a see-through shape in one pale color, every other
// character left out (cell: the size of a character on screen, a shared uniform).
export class CarModel {
  // paint: the body color, [r, g, b]. model: which of MODELS, by number.
  constructor(sun, ghost = null, paint = BODY, model = 0) {
    this.material = carMaterial(sun, ghost, paint);
    this.group = new THREE.Group();
    this.body = new THREE.Mesh(bodyGeometry(MODELS[model % MODELS.length]), this.material);
    this.group.add(this.body);
    const wheel = wheelGeometry();
    this.frontWheels = [];
    for (const [z, front] of [[WHEELS.front, true], [WHEELS.rear, false]]) {
      for (const side of [-1, 1]) {
        const mesh = new THREE.Mesh(wheel, this.material);
        mesh.position.set(side * WHEELS.out, WHEEL_RADIUS, z);
        this.group.add(mesh);
        if (front) this.frontWheels.push(mesh);
      }
    }
    this.group.traverse((o) => (o.frustumCulled = false));
    this.group.visible = false;
  }

  // Stands the model at a map position and height, pointing along a heading (radians anticlockwise from east).
  put(x, y, height, heading) {
    this.group.position.set(x, height, -y);
    this.group.rotation.set(0, heading - Math.PI / 2, 0);
  }
}

// ---------- the car ----------

export class Car {
  // walker: for what is solid and how high the ground is (see walk.js)
  // sun: the scene material's uSun uniform, so the car is lit like the city
  // For a car the computer drives: camera is null, and driver(car, dt) returns what a
  // person's hands and feet would: { pedal: -1..1, wheel: -1..1 (positive left), handbrake: 0 or 1 }.
  constructor(camera, walker, scene, sun, { driver = null, paint = undefined, model = 0 } = {}) {
    this.driver = driver;
    this.inTunnel = false; // deep enough inside a tunnel that its walls hold the car in
    this.camera = camera;
    this.walker = walker;
    this.active = false;

    this.x = 0; // map position of the middle of the car
    this.y = 0;
    this.height = 0; // of the ground under it
    this.heading = 0; // radians anticlockwise from east
    this.vx = 0; // velocity on the map, m/s
    this.vy = 0;
    this.yawRate = 0;
    this.steer = 0; // -1..1, positive left
    this.forwardSpeed = 0; // m/s along the heading (negative in reverse)
    this.accel = { ahead: 0, left: 0 }; // for the body's lean
    this.leftover = 0; // time not yet worked through
    this.hold = false; // held still (waiting for a race to start)

    const made = new CarModel(sun, null, paint, model);
    this.material = made.material;
    this.group = made.group;
    this.body = made.body;
    this.frontWheels = made.frontWheels;
    scene.add(this.group);

    this.cameraHeading = 0;
    this.pose = new THREE.Quaternion();
    this.basis = new THREE.Matrix4();
  }

  // Where the car is in the 3D world.
  get worldX() {
    return this.x;
  }
  get worldZ() {
    return -this.y;
  }
  get kmh() {
    return Math.abs(this.forwardSpeed) * 3.6;
  }

  // Start driving from a spot in the world, facing a direction.
  // height: if the spot is up on a raised road, about how high (else the car is put on the ground under it)
  enter(worldX, worldZ, dirX, dirZ, height = null) {
    this.x = worldX;
    this.y = -worldZ;
    this.heading = Math.atan2(-dirZ, dirX);
    this.cameraHeading = this.heading;
    this.vx = this.vy = this.yawRate = this.steer = this.forwardSpeed = 0;
    this.leftover = 0;
    const deck = height === null ? null : this.walker.viaductNear(this.x, this.y, height, 8);
    this.walker.feet = deck ? deck.h : this.walker.groundAt(this.x, this.y);
    this.height = this.surface(this.x, this.y);
    this.active = true;
    this.group.visible = true;
    this.inTunnel = false;
    this.raised = !!deck && deck.rise > RAISED;
    this.place(1);
    if (this.camera) this.follow(1);
  }

  // Stop driving. The car stays parked where it is until hide().
  exit() {
    this.active = false;
    this.vx = this.vy = this.yawRate = 0;
    this.forwardSpeed = 0;
    this.material.uniforms.uBrake.value = 0;
  }

  hide() {
    this.group.visible = false;
  }

  // The height of whatever would be under the wheels at a map point: a tunnel floor,
  // a raised road, a walkway, or the ground.
  surface(x, y) {
    const tunnel = this.walker.tunnelUnder(x, y);
    if (tunnel) return tunnel.h;
    const viaduct = this.walker.viaductUnder(x, y);
    if (viaduct) return viaduct.h;
    return this.walker.deckUnder(x, y) ?? this.walker.groundAt(x, y);
  }

  // Would the car, here and pointing this way, be inside something solid?
  blocked(x, y, heading) {
    const cos = Math.cos(heading);
    const sin = Math.sin(heading);
    // a tree trunk anywhere within the car's outline
    if (this.walker.trees && !this.inTunnel && !this.raised) {
      for (const [tx, ty] of this.walker.treesNear(x, y, HALF_LENGTH + 1)) {
        const [dx, dy] = [tx - x, ty - y];
        if (Math.abs(cos * dx + sin * dy) < HALF_LENGTH + TRUNK && Math.abs(cos * dy - sin * dx) < HALF_WIDTH + TRUNK) return true;
      }
    }
    // points round the outline, close enough together that the corner of a building can't
    // slip in between two of them along the car's side
    for (const [ahead, left] of OUTLINE) {
      const a = ahead * HALF_LENGTH;
      const l = left * HALF_WIDTH;
      if (this.walker.spotBlocked(x + cos * a - sin * l, y + sin * a + cos * l)) return true;
    }
    return false;
  }

  // The nearest spot within `reach` meters where the car, pointing this way, is clear of
  // everything solid: [x, y], or null if there is none that close.
  clearSpot(x, y, heading, reach) {
    for (const r of [0.1, 0.2, 0.35, 0.6, 1, 1.5, 2.2, 3, 4, 5, 6]) {
      if (r > reach) break;
      for (let k = 0; k < 12; k++) {
        const [cx, cy] = [x + r * Math.cos((k * Math.PI) / 6), y + r * Math.sin((k * Math.PI) / 6)];
        if (!this.blocked(cx, cy, heading)) return [cx, cy];
      }
    }
    return null;
  }

  update(dt) {
    if (!this.active) return;
    // The world's rules depend on whose turn it is: how high this car is, and whether it is in a tunnel.
    this.walker.feet = this.height;
    this.walker.inTunnel = this.inTunnel;
    this.walker.raised = this.raised;
    let pedal;
    let wheel;
    let handbrake;
    if (this.driver) {
      ({ pedal, wheel, handbrake = 0 } = this.driver(this, dt));
    } else {
      const keys = this.walker.keys;
      const stick = this.walker.stick;
      pedal = clamp((keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) + stick.y, -1, 1);
      wheel = clamp((keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) - (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - stick.x, -1, 1);
      handbrake = keys.has('Space') ? 1 : 0;
    }

    // The steering wheel takes a moment to turn, and springs back quicker.
    const rate = (Math.abs(wheel) < Math.abs(this.steer) || wheel * this.steer < 0 ? 2.2 : 1) * STEER_SPEED;
    this.steer += clamp(wheel - this.steer, -rate * dt, rate * dt);

    this.leftover = this.hold ? 0 : Math.min(this.leftover + dt, 0.1); // after a long pause, don't try to catch up
    while (this.leftover >= STEP) {
      this.leftover -= STEP;
      this.step(STEP, pedal, handbrake);
    }

    // the surface under the car, for its height and for the rules inside tunnels
    this.walker.feet = this.height;
    const tunnel = this.walker.tunnelUnder(this.x, this.y);
    this.inTunnel = !!tunnel && tunnel.cover > 3;
    this.walker.inTunnel = this.inTunnel;
    const viaduct = tunnel ? null : this.walker.viaductUnder(this.x, this.y);
    this.raised = !!viaduct && viaduct.rise > RAISED;
    this.walker.raised = this.raised;

    const braking = handbrake || (pedal < -0.05 && this.forwardSpeed > 0.5) || (pedal > 0.05 && this.forwardSpeed < -0.5);
    this.material.uniforms.uBrake.value = braking ? 1 : 0;

    this.place(Math.min(1, dt * 12));
    if (this.camera) this.follow(Math.min(1, dt * 8));
  }

  // One small step of the handling model.
  step(dt, pedal, handbrake) {
    const cos = Math.cos(this.heading);
    const sin = Math.sin(this.heading);
    // velocity as the car feels it: ahead, and sideways to the left
    const ahead = cos * this.vx + sin * this.vy;
    const left = cos * this.vy - sin * this.vx;
    const speed = Math.hypot(this.vx, this.vy);

    // The pedal that points the way you are going is the throttle; the other is the brake.
    // From a stop, back means reverse.
    let drive = 0;
    let brake = 0;
    if (pedal > 0) {
      if (ahead < -0.5) brake = pedal;
      else drive = pedal * ENGINE;
    } else if (pedal < 0) {
      if (ahead > 0.5) brake = -pedal;
      else if (ahead > -REVERSE_TOP) drive = pedal * REVERSE;
    }

    // You can't turn the wheel as far at speed.
    const steerAngle = this.steer * MAX_STEER * (1 - Math.min(speed, 38) / 46);

    // Braking throws weight onto the front tires, accelerating onto the rear.
    const shift = (WEIGHT_SHIFT * this.accel.ahead * CG_HEIGHT) / WHEELBASE;
    const weightFront = MASS * ((TO_REAR_AXLE / WHEELBASE) * GRAVITY - shift);
    const weightRear = MASS * ((TO_FRONT_AXLE / WHEELBASE) * GRAVITY + shift);

    // How far each pair of tires is pointing from the way it is actually moving.
    const slipFront = Math.atan2(left + TO_FRONT_AXLE * this.yawRate, Math.abs(ahead)) - sign(ahead) * steerAngle;
    const slipRear = Math.atan2(left - TO_REAR_AXLE * this.yawRate, Math.abs(ahead));
    // Rear tires busy putting power down have less left for holding the car sideways. Counted
    // only as far as the wheel is turned, so straightening up gathers the slide in.
    const gripRear = GRIP_REAR * (1 - handbrake * (1 - HANDBRAKE_GRIP)) * (1 - POWER_SLIDE * Math.max(0, pedal) * Math.abs(this.steer));
    const sideFront = clamp(-STIFFNESS_FRONT * slipFront, -GRIP, GRIP) * weightFront;
    const sideRear = clamp(-STIFFNESS_REAR * slipRear, -gripRear, gripRear) * weightRear;

    const braking = Math.min(brake * BRAKES + handbrake * HANDBRAKE, BRAKES);
    const holding = drive ? 0 : ENGINE_BRAKING * clamp(ahead, -1, 1);
    // Off the paving the ground drags at the wheels.
    const rolling = this.walker.paved(this.x, this.y) ? ROLLING : ROUGH;
    const forceAhead = drive - braking * sign(ahead) - holding - rolling * ahead - AIR * ahead * Math.abs(ahead);
    const forceLeft = -ROLLING * left - AIR * left * Math.abs(left) + Math.cos(steerAngle) * sideFront + sideRear;
    this.accel.ahead = forceAhead / MASS;
    this.accel.left = forceLeft / MASS;

    this.vx += (cos * this.accel.ahead - sin * this.accel.left) * dt;
    this.vy += (sin * this.accel.ahead + cos * this.accel.left) * dt;

    let turning = (sideFront * TO_FRONT_AXLE - sideRear * TO_REAR_AXLE) / MASS; // the car's resistance to turning taken as its mass
    // At a crawl with no throttle the model jitters; just stop.
    if (Math.hypot(this.vx, this.vy) < 0.5 && !drive) {
      this.vx = this.vy = this.yawRate = turning = 0;
    }
    this.yawRate += turning * dt;

    // ---- move, unless something solid is in the way ----
    // Started inside something (shoved there by another car, or wedged into a corner): the
    // car is eased back out to the nearest clear spot, a little each step, and loses its
    // speed. Until it is out it may still move freely, so it can also be driven out.
    const stuck = this.blocked(this.x, this.y, this.heading);
    if (stuck) {
      const out = this.clearSpot(this.x, this.y, this.heading, 6);
      if (out) {
        const far = Math.hypot(out[0] - this.x, out[1] - this.y);
        const move = Math.min(1, (UNSTICK_SPEED * dt) / far);
        this.x += (out[0] - this.x) * move;
        this.y += (out[1] - this.y) * move;
      }
      this.vx *= 0.9;
      this.vy *= 0.9;
    }
    let heading = this.heading + this.yawRate * dt;
    if (!stuck && this.blocked(this.x, this.y, heading)) {
      // A corner would swing into a wall. Shuffle a hand's width off the wall if that makes
      // room to turn, so a car nosed into a building can still be steered as it backs out;
      // only if there is no room does the turn stop.
      const room = this.clearSpot(this.x, this.y, heading, 0.35);
      if (room) {
        [this.x, this.y] = room;
        this.yawRate *= 0.7;
      } else {
        heading = this.heading;
        this.yawRate = 0;
      }
    }
    this.heading = heading;

    let [x, y] = this.walker.clamp(this.x + this.vx * dt, this.y + this.vy * dt);
    if (!stuck && this.blocked(x, y, heading)) {
      // Hit something. Slide along it if one direction is clear, losing speed; else bounce back a little.
      const alongX = this.walker.clamp(this.x + this.vx * dt, this.y);
      const alongY = this.walker.clamp(this.x, this.y + this.vy * dt);
      if (!this.blocked(...alongX, heading)) {
        [x, y] = alongX;
        this.vy *= -0.15;
        this.vx *= 0.985;
      } else if (!this.blocked(...alongY, heading)) {
        [x, y] = alongY;
        this.vx *= -0.15;
        this.vy *= 0.985;
      } else {
        [x, y] = [this.x, this.y];
        this.vx *= -0.25;
        this.vy *= -0.25;
      }
      this.yawRate *= 0.6;
    }
    this.x = x;
    this.y = y;
    this.forwardSpeed = Math.cos(this.heading) * this.vx + Math.sin(this.heading) * this.vy;
  }

  // Puts the model on the ground: height, and tilted to the slope under its wheels.
  place(ease) {
    const cos = Math.cos(this.heading);
    const sin = Math.sin(this.heading);
    this.walker.feet = this.height;
    const at = (ahead, right) => this.surface(this.x + cos * ahead + sin * right, this.y + sin * ahead - cos * right);
    const front = at(TO_FRONT_AXLE, 0);
    const rear = at(-TO_REAR_AXLE, 0);
    const rightSide = at(0, WHEELS.out);
    const leftSide = at(0, -WHEELS.out);
    this.height += ((front + rear) / 2 - this.height) * ease;

    const forward = new THREE.Vector3(cos, clamp((front - rear) / WHEELBASE, -0.5, 0.5), -sin).normalize();
    const right = new THREE.Vector3(sin, clamp((rightSide - leftSide) / (2 * WHEELS.out), -0.4, 0.4), cos).normalize();
    const up = new THREE.Vector3().crossVectors(right, forward).normalize();
    right.crossVectors(forward, up);
    this.basis.makeBasis(right, up, forward.negate());
    this.pose.setFromRotationMatrix(this.basis);
    this.group.quaternion.slerp(this.pose, ease);
    this.group.position.set(this.x, this.height, -this.y);

    // the body leans on its springs: back under power, forward under brakes, outward in turns
    this.body.rotation.x += (clamp(this.accel.ahead * 0.006, -0.05, 0.05) - this.body.rotation.x) * ease * 0.5;
    this.body.rotation.z += (clamp(-this.accel.left * 0.006, -0.06, 0.06) - this.body.rotation.z) * ease * 0.5;
    const steerAngle = this.steer * MAX_STEER * (1 - Math.min(Math.hypot(this.vx, this.vy), 38) / 46);
    for (const wheel of this.frontWheels) wheel.rotation.y = steerAngle;
  }

  // The camera: behind the car, swinging round a little late in turns.
  follow(ease) {
    // The camera looks the way the car is going, more than the way it points: in a
    // slide you see the car turned across the road.
    let slide = 0;
    if (this.forwardSpeed > 4) {
      const going = Math.atan2(this.vy, this.vx) - this.heading;
      slide = clamp(Math.atan2(Math.sin(going), Math.cos(going)), -0.7, 0.7) * SLIDE_VIEW;
    }
    let turn = this.heading + slide - this.cameraHeading;
    turn = Math.atan2(Math.sin(turn), Math.cos(turn)); // the short way round
    this.cameraHeading += turn * ease * 0.6;
    const backX = -Math.cos(this.cameraHeading);
    const backY = -Math.sin(this.cameraHeading);

    // Come in closer rather than end up inside a building.
    let back = CAMERA_BACK;
    if (!this.walker.inTunnel && !this.raised) {
      for (let d = 1.5; d <= CAMERA_BACK; d += 0.5) {
        if (this.walker.insideBuilding(this.x + backX * d, this.y + backY * d)) {
          back = Math.max(1.5, d - 0.7);
          break;
        }
      }
    }
    const x = this.x + backX * back;
    const y = this.y + backY * back;
    let height = this.height + CAMERA_UP * (0.55 + 0.45 * (back / CAMERA_BACK));
    // not under the ground behind the car on a hill (inside a tunnel the hill is overhead)
    if (!this.walker.tunnelUnder(this.x, this.y)) height = Math.max(height, this.walker.groundAt(x, y) + 0.9);

    const camera = this.camera;
    camera.position.x += (x - camera.position.x) * ease;
    camera.position.y += (height - camera.position.y) * ease;
    camera.position.z += (-y - camera.position.z) * ease;
    // looking past the car along the camera's own line, so the car can sit at an angle in view
    camera.lookAt(this.x - backX * 3, this.height + 1.0, -(this.y - backY * 3));

    const fov = FOV + (FOV_FAST - FOV) * Math.min(1, Math.abs(this.forwardSpeed) / 36);
    if (Math.abs(fov - camera.fov) > 0.1) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }
}
