import * as THREE from 'three';
import { buildTile } from './city.js';
import { decodeTile } from './tilecodec.js';

const MAX_LOADING = 3; // downloads at once
// A tile is dropped only once it is this much further away than the distance
// at which it would be loaded, so tiles near the edge don't flicker in and out.
const UNLOAD_FACTOR = 1.2;
const UNLOAD_MARGIN = 200; // meters
// Tiles this close are kept even when they are behind the camera: walking needs
// them for collisions, and turning round shouldn't have to wait for them.
const KEEP_NEAR = 700; // meters
// Tiles that drop out of view but are still within range stay loaded, so turning
// back to them is instant. Only when more than this many tiles are loaded are the
// ones that have been out of view longest let go.
const MAX_KEPT = 48;
const WORKERS = 2; // background threads preparing tiles
// Tiles this close to the edge of the view are loaded too, so a quick pan or turn
// finds them already there instead of showing bare ground while they load.
const PRELOAD = 600; // meters
const TALLEST = 700; // meters: tiles are tested against the view as boxes this high

// Hands tiles to background workers (tileworker.js), which download them and work out
// their triangles.
class Workers {
  jobs = new Map(); // job number -> the promise waiting for its answer
  next = 0;

  constructor(count) {
    this.workers = Array.from({ length: count }, () => {
      const worker = new Worker(new URL('./tileworker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => {
        const waiting = this.jobs.get(data.job);
        this.jobs.delete(data.job);
        if (data.error) waiting.reject(new Error(data.error));
        else waiting.resolve(data);
      };
      return worker;
    });
  }

  // -> { file, prepared }: the tile's file and its triangles
  prepare(url, firstId) {
    return new Promise((resolve, reject) => {
      const job = this.next++;
      this.jobs.set(job, { resolve, reject });
      this.workers[job % this.workers.length].postMessage({ job, url, firstId });
    });
  }
}

// Loads map tiles as the camera gets near them and unloads them when it moves away.
export class Tiles {
  // maxKept: how many tiles may stay loaded at once
  constructor({ index, baseUrl, renderer, scene, material, onLoad, onUnload, maxKept = MAX_KEPT }) {
    this.maxKept = maxKept;
    this.workers = new Workers(WORKERS);
    this.lastFinish = Promise.resolve(); // see load
    this.renderer = renderer;
    this.scene = scene;
    this.material = material;
    this.onLoad = onLoad;
    this.onUnload = onUnload;
    this.baseUrl = baseUrl;
    this.loading = 0;
    this.visible = true; // false while the zoomed-out overview is showing instead
    this.trees = false; // street trees are only drawn when walking

    // Every building gets a number that is unique across tiles, used for hover.
    let firstId = 0;
    this.tiles = index.tiles.map((info) => {
      const b = info.bounds;
      const tile = {
        key: info.key,
        bounds: b,
        // the tile as a box in world space (z is -north), for testing against the camera's view
        box: new THREE.Box3(new THREE.Vector3(b.minX, -50, -b.maxY), new THREE.Vector3(b.maxX, TALLEST, -b.minY)),
        // the same box grown sideways: touching the view with this one is enough to start loading
        wideBox: new THREE.Box3(new THREE.Vector3(b.minX - PRELOAD, -50, -b.maxY - PRELOAD), new THREE.Vector3(b.maxX + PRELOAD, TALLEST, -b.minY + PRELOAD)),
        firstId,
        count: info.buildings,
        state: 'idle',
        lastWanted: 0,
      };
      firstId += info.buildings;
      return tile;
    });
  }

  get ready() {
    return this.tiles.filter((t) => t.state === 'ready');
  }

  // Call every frame with the camera's position (world x, z), how far it can see, and
  // (optionally) its view frustum. A tile is wanted if it is within range and either in
  // view (or just off its edge) or very close. Wanted tiles load nearest first. Others are unloaded at once if
  // they are well out of range; otherwise only when too many tiles are loaded.
  update(x, z, range, frustum = null) {
    const y = -z; // map north
    const now = performance.now();
    const wanted = [];
    const spare = []; // loaded, in range, but not wanted right now
    for (const tile of this.tiles) {
      // distance from the camera to the nearest point of the tile's square
      const b = tile.bounds;
      const d = Math.hypot(Math.max(b.minX - x, 0, x - b.maxX), Math.max(b.minY - y, 0, y - b.maxY));
      const inView = !frustum || frustum.intersectsBox(tile.box);
      const nearView = inView || frustum.intersectsBox(tile.wideBox);
      const want = d < range && (nearView || d < KEEP_NEAR);
      if (want) tile.lastWanted = now;
      // tiles actually in view go first; those just off the edge wait their turn
      if (tile.state === 'idle' && want) wanted.push({ tile, d: inView ? d : d + range });
      else if (tile.state === 'ready' && !want) {
        if (d > range * UNLOAD_FACTOR + UNLOAD_MARGIN) this.unload(tile);
        else spare.push(tile);
      }
    }
    // over the limit: let go of the tiles that have been out of view longest
    // (or, after trim(), every tile this view has no use for)
    const over = this.trimming ? spare.length : this.ready.length - this.maxKept;
    this.trimming = false;
    if (over > 0) for (const tile of spare.sort((a, b) => a.lastWanted - b.lastWanted).slice(0, over)) this.unload(tile);
    wanted.sort((a, b) => a.d - b.d);
    for (const { tile } of wanted) {
      if (this.loading >= MAX_LOADING) break;
      this.load(tile);
    }
  }

  // Unload, at the next update, every tile the view doesn't need. For moments when
  // the view jumps somewhere else and what was loaded around the old one is dead weight.
  trim() {
    this.trimming = true;
  }

  async load(tile) {
    tile.state = 'loading';
    this.loading++;
    try {
      // the slow part happens in the background...
      const url = new URL(`${this.baseUrl}data/tiles/${tile.key}.bin`, location.href).href;
      const { file, prepared } = await this.workers.prepare(url, tile.firstId);
      // ...and what is left is done here, one tile per frame, so that several tiles
      // arriving together don't add up to a visible pause
      const turn = this.lastFinish.then(() => new Promise(requestAnimationFrame));
      this.lastFinish = turn;
      await turn;
      tile.data = decodeTile(file);
      tile.city = buildTile(tile.data, prepared, this.renderer, this.material);
      tile.city.buildingMesh.userData.tile = tile;
      this.show(tile);
      this.scene.add(...tile.city.meshes);
      tile.state = 'ready';
      this.onLoad(tile);
    } catch (err) {
      console.error(`tile ${tile.key} failed to load`, err);
      tile.state = 'failed';
    } finally {
      this.loading--;
    }
  }

  // Show or hide every loaded tile (they stay loaded either way).
  setVisible(visible) {
    this.visible = visible;
    for (const tile of this.ready) this.show(tile);
  }

  // Show or hide the street trees.
  setTrees(trees) {
    this.trees = trees;
    for (const tile of this.ready) this.show(tile);
  }

  show(tile) {
    for (const mesh of tile.city.meshes) mesh.visible = this.visible;
    if (tile.city.treeMesh) tile.city.treeMesh.visible = this.visible && this.trees;
  }

  unload(tile) {
    this.onUnload(tile);
    this.scene.remove(...tile.city.meshes);
    tile.city.dispose(); // frees the memory on the graphics card
    tile.city = null;
    tile.data = null;
    tile.state = 'idle';
  }

  // Ground height at a world position (0 where no tile is loaded).
  groundAt(x, z) {
    const y = -z; // map north
    for (const t of this.tiles) {
      const b = t.bounds;
      if (t.state === 'ready' && x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY) return t.city.heightAt(x, y);
    }
    return 0;
  }

  // Position in the index's district list of the 구 at a world position, or -1 if unknown.
  guAt(x, z) {
    const y = -z;
    for (const t of this.tiles) {
      const b = t.bounds;
      if (t.state !== 'ready' || !t.data.gu || x < b.minX || x >= b.maxX || y < b.minY || y >= b.maxY) continue;
      const col = Math.min(9, Math.floor(((x - b.minX) / (b.maxX - b.minX)) * 10));
      const row = Math.min(9, Math.floor(((y - b.minY) / (b.maxY - b.minY)) * 10));
      return t.data.gu[row * 10 + col];
    }
    return -1;
  }

  // The named streets at a world position: every one whose surface the point is on
  // (give or take a step), widest first. Two or more means an intersection.
  streetsAt(x, z) {
    const y = -z;
    const tile = this.tiles.find((t) => t.state === 'ready' && x >= t.bounds.minX && x < t.bounds.maxX && y >= t.bounds.minY && y < t.bounds.maxY);
    if (!tile) return [];
    const found = new Map(); // name -> road
    for (const road of tile.data.roads) {
      if (!road.name || road.tunnel) continue; // a tunnel passing underneath is not where you are
      const reach = road.w / 2 + 1.5;
      const pts = road.pts;
      for (let i = 0; i < pts.length - 2; i += 2) {
        // distance from the point to this stretch of the road's center line
        const [ax, ay, dx, dy] = [pts[i], pts[i + 1], pts[i + 2] - pts[i], pts[i + 3] - pts[i + 1]];
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
        if (Math.hypot(x - ax - dx * t, y - ay - dy * t) > reach) continue;
        const known = found.get(road.name);
        if (!known || road.w > known.w) found.set(road.name, road);
        break;
      }
    }
    return [...found.values()].sort((a, b) => b.w - a.w || a.name.localeCompare(b.name));
  }

  get terrainMeshes() {
    return this.ready.map((t) => t.city.terrainMesh);
  }

  // The meshes to test when finding the building under the pointer.
  get buildingMeshes() {
    return this.ready.map((t) => t.city.buildingMesh);
  }

  // From a ray hit on a building mesh to that building's unique number (or -1).
  idOfHit(hit) {
    const tile = hit.object.userData.tile;
    const local = tile.city.buildingAt(hit.faceIndex);
    return local < 0 ? -1 : tile.firstId + local;
  }

  tileOf(id) {
    return this.tiles.find((t) => id >= t.firstId && id < t.firstId + t.count);
  }

  building(id) {
    const tile = this.tileOf(id);
    return tile?.data?.buildings[id - tile.firstId];
  }

  // Recolors every loaded building. colorOf(building, id) returns [r, g, b].
  paint(colorOf, only = this.ready) {
    for (const tile of only) tile.city.paint((building, i) => colorOf(building, tile.firstId + i));
  }
}
