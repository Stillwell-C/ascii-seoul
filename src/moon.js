// The moon, where it really is over Seoul right now and in its real phase.
//
// Nothing is looked up: where the moon is and how much of it is lit follow from the
// date and time alone, with the short formulas astronomers use for almanacs (these
// are the ones from the SunCalc library, good to about a degree, which is far finer
// than text can show). What is not true to life is its size: the real moon is half a
// degree across, two or three characters. It is drawn many times larger so its
// phase can be seen, with a glow around it.
import * as THREE from 'three';
import { KIND } from './kinds.js';

const SEOUL = { lat: 37.5665, lon: 126.978 };
const DISC = 3.0; // degrees from the middle of the drawn moon to its edge (really 0.26)
const GLOW = 2.6; // the glow reaches this many times further
const COLOR = [1.0, 0.95, 0.8];

// ---------- where the moon is ----------

const RAD = Math.PI / 180;
const TILT = RAD * 23.4397; // of the earth's axis
const daysSince2000 = (date) => date / 86400000 - 0.5 + 2440588 - 2451545;
const rightAscension = (l, b) => Math.atan2(Math.sin(l) * Math.cos(TILT) - Math.tan(b) * Math.sin(TILT), Math.cos(l));
const declination = (l, b) => Math.asin(Math.sin(b) * Math.cos(TILT) + Math.cos(b) * Math.sin(TILT) * Math.sin(l));

function sunCoords(d) {
  const M = RAD * (357.5291 + 0.98560028 * d);
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const L = M + C + RAD * 102.9372 + Math.PI;
  return { dec: declination(L, 0), ra: rightAscension(L, 0) };
}

function moonCoords(d) {
  const L = RAD * (218.316 + 13.176396 * d);
  const M = RAD * (134.963 + 13.064993 * d);
  const F = RAD * (93.272 + 13.22935 * d);
  const l = L + RAD * 6.289 * Math.sin(M);
  const b = RAD * 5.128 * Math.sin(F);
  return { ra: rightAscension(l, b), dec: declination(l, b), dist: 385001 - 20905 * Math.cos(M) };
}

// The moon as seen from Seoul at a moment (a Date, or milliseconds):
//   azimuth   compass direction, radians clockwise from north
//   altitude  radians above the horizon (below it when negative)
//   phase     the angle sun-moon-earth: 0 at full moon, pi at new moon
//   fraction  how much of the disc is lit, 0..1
//   tilt      which way the lit edge faces, radians anticlockwise from straight up
export function moonOverSeoul(date) {
  const d = daysSince2000(Number(date));
  const lat = RAD * SEOUL.lat;
  const moon = moonCoords(d);
  const sun = sunCoords(d);
  const H = RAD * (280.16 + 360.9856235 * d) + RAD * SEOUL.lon - moon.ra; // how far the moon is past due south
  const altitude = Math.asin(Math.sin(lat) * Math.sin(moon.dec) + Math.cos(lat) * Math.cos(moon.dec) * Math.cos(H));
  const azimuth = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(lat) - Math.tan(moon.dec) * Math.cos(lat)) + Math.PI;
  const parallactic = Math.atan2(Math.sin(H), Math.tan(lat) * Math.cos(moon.dec) - Math.sin(moon.dec) * Math.cos(H));

  const SUN_DISTANCE = 149598000; // km
  const apart = Math.acos(Math.sin(sun.dec) * Math.sin(moon.dec) + Math.cos(sun.dec) * Math.cos(moon.dec) * Math.cos(sun.ra - moon.ra));
  const phase = Math.atan2(SUN_DISTANCE * Math.sin(apart), moon.dist - SUN_DISTANCE * Math.cos(apart));
  const limb = Math.atan2(
    Math.cos(sun.dec) * Math.sin(sun.ra - moon.ra),
    Math.sin(sun.dec) * Math.cos(moon.dec) - Math.cos(sun.dec) * Math.sin(moon.dec) * Math.cos(sun.ra - moon.ra),
  );
  return { azimuth, altitude, phase, fraction: (1 + Math.cos(phase)) / 2, tilt: limb - parallactic };
}

// ---------- drawing it ----------

export class Moon {
  constructor() {
    this.lastCheck = -Infinity;
    this.material = new THREE.ShaderMaterial({
      depthTest: false, // drawn first, behind everything: the city is simply drawn over it
      depthWrite: false,
      uniforms: {
        uPhase: { value: 0 },
        uTilt: { value: 0 },
        uLit: { value: 1 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vAt;
        void main() {
          vAt = position.xy * ${GLOW.toFixed(2)}; // 1.0 = the edge of the disc
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uPhase;
        uniform float uTilt;
        uniform float uLit;
        varying vec2 vAt;
        layout(location = 1) out highp vec4 outTint; // the second image: color (see ascii.js)

        float hash(vec2 p) {
          vec3 q = fract(vec3(p.xyx) * 0.1031);
          q += dot(q, q.yzx + 33.33);
          return fract((q.x + q.y) * q.z);
        }

        void main() {
          float r = length(vAt);
          float bright;
          if (r < 1.0) {
            // a ball lit from the side: which part faces the sun
            vec2 toSun = vec2(-sin(uTilt), cos(uTilt));
            float across = dot(vAt, toSun);
            float towardUs = sqrt(1.0 - r * r);
            float facing = across * sin(uPhase) + towardUs * cos(uPhase);
            if (facing > 0.0) {
              // the lit part: bright, with a few darker seas
              bright = 0.97 - 0.22 * step(0.62, hash(floor(vAt * 3.2) + 5.0));
            } else {
              bright = 0.04; // the part in shadow: all but black, darker than the glow round it
            }
          } else {
            // the glow: strongest at the edge, fading out, and in proportion to how much is lit
            float fade = 1.0 - (r - 1.0) / ${(GLOW - 1).toFixed(2)};
            if (fade <= 0.0) discard;
            bright = 0.6 * uLit * fade * fade; // none at all at new moon
            if (bright < 0.03) discard;
          }
          gl_FragColor = vec4(bright, ${KIND.MOON}.0 / 16.0, 1.0, 1.0);
          outTint = vec4(${COLOR.map((c) => c.toFixed(2)).join(', ')}, 1.0);
        }
      `,
    });
    // a square always turned to face you, big enough for the glow
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.mesh.renderOrder = -10;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  // Call every frame. shown: false hides it (the zoomed-out overview has no sky).
  update(camera, time, shown = true) {
    if (time - this.lastCheck > 20) {
      // the moon moves a quarter of a degree a minute: working it out now and then is plenty
      this.lastCheck = time;
      this.now = moonOverSeoul(Date.now());
      this.material.uniforms.uPhase.value = this.now.phase;
      this.material.uniforms.uTilt.value = this.now.tilt;
      this.material.uniforms.uLit.value = this.now.fraction;
    }
    const { azimuth, altitude } = this.now;
    // up (or still showing over the horizon), and not a new moon: that one can't be seen
    this.mesh.visible = shown && altitude > -DISC * RAD && this.now.fraction > 0.015;
    if (!this.mesh.visible) return;
    // Far away in its direction (world axes: x east, y up, z south), inside what the camera can see.
    const distance = camera.far * 0.9;
    this.mesh.position
      .set(Math.sin(azimuth) * Math.cos(altitude), Math.sin(altitude), -Math.cos(azimuth) * Math.cos(altitude))
      .multiplyScalar(distance)
      .add(camera.position);
    this.mesh.quaternion.copy(camera.quaternion);
    this.mesh.scale.setScalar(distance * Math.tan(DISC * GLOW * RAD));
  }
}
