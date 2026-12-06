import * as THREE from 'three';
import { KIND } from './kinds.js';

// The zoomed-out view of the whole city. Real tiles can't all be loaded at once,
// so the build step boils every tile down to a grid of small cells (see
// scripts/lib/overview.mjs) and this draws that grid as one flat sheet:
// buildings colored by district, water, green, main roads, a line along every
// district border and a brighter one around the city.

const WHAT = { NONE: 0, GROUND: 1, ROAD: 2, WATER: 3, GREEN: 4, BUILDINGS: 5 };

export async function loadOverview(baseUrl, info) {
  const bytes = new Uint8Array(await (await fetch(`${baseUrl}data/overview.bin`)).arrayBuffer());
  const texture = new THREE.DataTexture(bytes, info.cols, info.rows, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;

  const material = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: {
      tMap: { value: texture },
      uCells: { value: new THREE.Vector2(info.cols, info.rows) },
      uBorder: { value: 1 }, // half-width of the border lines, in cells
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tMap;
      uniform vec2 uCells;
      uniform float uBorder;
      varying vec2 vUv;
      layout(location = 1) out highp vec4 outTint;

      float districtAt(vec2 uv) {
        return floor(texture2D(tMap, uv).b * 255.0 + 0.5); // 0 = outside Seoul
      }

      // a distinct color for each district, spread round the color wheel
      vec3 districtColor(float d) {
        float hue = fract(d * 0.618034);
        return 0.6 + 0.4 * cos(6.2832 * (hue + vec3(0.0, 0.33, 0.67)));
      }

      void main() {
        vec4 cell = texture2D(tMap, vUv);
        float what = floor(cell.r * 255.0 + 0.5);
        if (what < 0.5) discard; // nothing has been built here
        float district = floor(cell.b * 255.0 + 0.5);

        // On a border if a different district lies just to one side.
        vec2 step = uBorder / uCells;
        float a = districtAt(vUv + vec2(step.x, 0.0));
        float b = districtAt(vUv - vec2(step.x, 0.0));
        float c = districtAt(vUv + vec2(0.0, step.y));
        float d = districtAt(vUv - vec2(0.0, step.y));
        bool border = a != district || b != district || c != district || d != district;
        bool cityEdge = border && min(min(a, b), min(min(c, d), district)) < 0.5;

        float kind = ${KIND.GROUND}.0;
        float bright = 0.1;
        vec3 tint = districtColor(district);
        if (what == ${WHAT.BUILDINGS}.0) {
          kind = ${KIND.ROOF}.0;
          bright = 0.3 + 0.6 * sqrt(min(1.0, cell.g * 255.0 / 120.0)); // taller = denser character
        } else if (what == ${WHAT.ROAD}.0) {
          kind = ${KIND.ROAD}.0;
          bright = 0.6;
        } else if (what == ${WHAT.WATER}.0) {
          kind = ${KIND.WATER}.0;
          bright = 0.6;
        } else if (what == ${WHAT.GREEN}.0) {
          kind = ${KIND.GREEN}.0;
          bright = 0.45;
        }
        if (district < 0.5) {
          // outside Seoul: there, but faded
          bright *= 0.45;
          tint = vec3(0.45, 0.5, 0.55);
        }
        if (border) {
          kind = ${KIND.HOVER}.0; // drawn white
          bright = cityEdge ? 0.97 : 0.62;
        }
        gl_FragColor = vec4(bright, kind / 16.0, 1.0, 1.0);
        outTint = vec4(tint, 1.0);
      }
    `,
  });

  // one flat sheet over everything that has been built (world z is -north)
  const geometry = new THREE.BufferGeometry();
  const { minX, maxX, minY, maxY } = info;
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([minX, 0, -minY, maxX, 0, -minY, maxX, 0, -maxY, minX, 0, -maxY], 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.visible = false;
  mesh.frustumCulled = false;

  return {
    mesh,
    cellSize: info.cell,
    setBorder(cells) {
      material.uniforms.uBorder.value = cells;
    },
    // Position in the district list of the 구 at a world position, or -1 outside Seoul.
    guAt(x, z) {
      const col = Math.floor((x - minX) / info.cell);
      const row = Math.floor((-z - minY) / info.cell);
      if (col < 0 || col >= info.cols || row < 0 || row >= info.rows) return -1;
      return bytes[(row * info.cols + col) * 4 + 2] - 1;
    },
  };
}
