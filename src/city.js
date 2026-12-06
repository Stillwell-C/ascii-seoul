import * as THREE from 'three';
import { makeSceneMaterial } from './ascii.js';
import { KIND, SHOW_WALKWAYS, MAX_HEIGHT } from './kinds.js';

export { KIND, SHOW_WALKWAYS, MAX_HEIGHT };

// Puts a map tile on screen. The triangles themselves are worked out beforehand in a
// background worker (tilework.js); this file turns them into meshes, which only the
// page's own thread can do because it needs the graphics card.

const attribute = (array, size) => new THREE.BufferAttribute(array, size);

// Marks where the ground is cut away over a tunnel mouth: adds 1 to the blue channel
// of the land picture without disturbing what is already painted there.
const cutMaterial = new THREE.ShaderMaterial({
  side: THREE.DoubleSide,
  depthTest: false,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  transparent: true,
  vertexShader: /* glsl */ `
    void main() {
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    void main() {
      // Additive blending multiplies by alpha before adding, so alpha has to be 1
      // for the blue to arrive. (It was 0 at first, and no ground was ever cut.)
      gl_FragColor = vec4(0.0, 0.0, 1.0, 1.0);
    }
  `,
});

const LAND_SIZE = 1024; // pixels across a tile's land picture (about 1 m each)

// Draws a tile's flat things with nothing but "what is here" and a shade value.
const bakeMaterial = new THREE.ShaderMaterial({
  side: THREE.DoubleSide,
  depthTest: false,
  depthWrite: false,
  vertexShader: /* glsl */ `
    attribute float aKind;
    attribute float aShade;
    varying float vKind;
    varying float vShade;
    void main() {
      vKind = aKind;
      vShade = aShade;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    varying float vKind;
    varying float vShade;
    void main() {
      gl_FragColor = vec4(floor(vKind + 0.5) / 16.0, vShade, 0.0, 1.0);
    }
  `,
});

// Paints a tile's ground, parks, roads and water (flat) into a picture seen from straight
// above, then the cuts over tunnel mouths (cuts, if there are any). The terrain mesh
// then wears that picture, so everything follows the slopes.
// red = what the spot is (KIND), green = a shade (road importance),
// blue = 1 where the ground is cut away over a tunnel mouth.
function bakeLand(renderer, bounds, flat, cuts) {
  const { minX, maxX, minY, maxY } = bounds;
  const flatGeometry = new THREE.BufferGeometry();
  flatGeometry.setAttribute('position', attribute(flat.pos, 3));
  flatGeometry.setAttribute('aKind', attribute(flat.kind, 1));
  flatGeometry.setAttribute('aShade', attribute(flat.shade, 1));

  const mesh = new THREE.Mesh(flatGeometry, bakeMaterial);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);

  // a camera looking straight down at exactly this tile, north at the top
  const half = (maxX - minX) / 2;
  const camera = new THREE.OrthographicCamera(-half, half, half, -half, 1, 2000);
  camera.position.set((minX + maxX) / 2, 1000, -(minY + maxY) / 2);
  camera.up.set(0, 0, -1);
  camera.lookAt((minX + maxX) / 2, 0, -(minY + maxY) / 2);

  const target = new THREE.WebGLRenderTarget(LAND_SIZE, LAND_SIZE, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
  });
  const previous = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);

  // second pass: the cuts over tunnel mouths, added on top without clearing
  if (cuts) {
    const cutGeometry = new THREE.BufferGeometry();
    cutGeometry.setAttribute('position', attribute(cuts.pos, 3));
    const cutMesh = new THREE.Mesh(cutGeometry, cutMaterial);
    cutMesh.frustumCulled = false;
    const cutScene = new THREE.Scene();
    cutScene.add(cutMesh);
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(cutScene, camera);
    renderer.autoClear = autoClear;
    cutMesh.geometry.dispose();
  }

  renderer.setRenderTarget(previous);
  mesh.geometry.dispose();
  return target;
}

// The ground as a grid of heights (see terrain in the tile file).
function terrainGeometry(data) {
  const { n, step, h } = data.terrain;
  const { minX, minY } = data.bounds;
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      positions.push(minX + i * step, h[j * n + i], -(minY + j * step));
      uvs.push(i / (n - 1), j / (n - 1));
    }
  }
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

// A mesh's worth of triangles (see Builder in tilework.js) as a three.js geometry.
function solidGeometry(arrays, sphere) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', attribute(arrays.pos, 3));
  geometry.setAttribute('normal', attribute(arrays.nor, 3));
  geometry.setAttribute('aKind', attribute(arrays.kind, 1));
  geometry.setAttribute('aId', attribute(arrays.id, 1));
  geometry.setAttribute('aShade', attribute(arrays.shade, 1));
  geometry.setAttribute('aBase', attribute(arrays.base, 1));
  geometry.setAttribute('aStyle', attribute(arrays.style, 1));
  geometry.setAttribute('aCenter', attribute(arrays.center, 2));
  geometry.setAttribute('aTint', attribute(arrays.tint, 3));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(...sphere.center), sphere.radius);
  return geometry;
}

// Builds one map tile: its ground (a terrain mesh wearing the land picture) and
// everything with height.
// prepared: the tile's triangles, from prepareTile in tilework.js.
export function buildTile(data, prepared, renderer, material) {
  // Tiles made before terrain existed have none; treat them as flat.
  if (!data.terrain) data.terrain = { n: 2, step: data.bounds.maxX - data.bounds.minX, h: [0, 0, 0, 0] };

  const land = bakeLand(renderer, data.bounds, prepared.flat, prepared.cuts);
  const terrainMaterial = makeSceneMaterial(material, land.texture);
  const terrainMesh = new THREE.Mesh(terrainGeometry(data), terrainMaterial);
  terrainMesh.renderOrder = 0;

  const { solid, firstTriangle } = prepared; // firstTriangle[i] is where building i starts
  // per-vertex color, filled in later for buildings (see paint below)
  const geometry = solidGeometry({ ...solid, tint: new Float32Array(solid.pos.length) }, prepared.sphere);
  const buildingMesh = new THREE.Mesh(geometry, material);
  buildingMesh.renderOrder = 1;

  // street trees, if the tile has any: only shown when walking (see tiles.js)
  const treeMesh = prepared.trees ? new THREE.Mesh(solidGeometry(prepared.trees, prepared.trees.sphere), material) : null;
  if (treeMesh) treeMesh.renderOrder = 1;

  // Which building (0-based within this tile) a triangle of buildingMesh belongs to.
  const buildingAt = (triangle) => {
    if (triangle >= firstTriangle[data.buildings.length]) return -1; // a walkway, not a building
    let lo = 0;
    let hi = data.buildings.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (firstTriangle[mid] <= triangle) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  // Recolors every building in the tile. colorOf(building, i) returns [r, g, b].
  const paint = (colorOf) => {
    const tint = buildingMesh.geometry.getAttribute('aTint');
    data.buildings.forEach((building, i) => {
      const [r, g, b] = colorOf(building, i);
      for (let v = firstTriangle[i] * 3; v < firstTriangle[i + 1] * 3; v++) tint.setXYZ(v, r, g, b);
    });
    tint.needsUpdate = true;
  };

  // Ground height at a map point (x east, y north) inside this tile.
  const { n, step, h } = data.terrain;
  const heightAt = (x, y) => {
    const gx = Math.min(n - 1.001, Math.max(0, (x - data.bounds.minX) / step));
    const gy = Math.min(n - 1.001, Math.max(0, (y - data.bounds.minY) / step));
    const i = Math.floor(gx);
    const j = Math.floor(gy);
    const ax = gx - i;
    const ay = gy - j;
    return (
      (h[j * n + i] * (1 - ax) + h[j * n + i + 1] * ax) * (1 - ay) +
      (h[(j + 1) * n + i] * (1 - ax) + h[(j + 1) * n + i + 1] * ax) * ay
    );
  };

  // Frees everything this tile holds on the graphics card.
  const dispose = () => {
    terrainMesh.geometry.dispose();
    terrainMaterial.dispose();
    land.dispose();
    buildingMesh.geometry.dispose();
    treeMesh?.geometry.dispose();
  };

  return { meshes: [terrainMesh, buildingMesh, ...(treeMesh ? [treeMesh] : [])], terrainMesh, buildingMesh, treeMesh, buildingAt, paint, heightAt, dispose };
}
