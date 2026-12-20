// Builds the files the app reads, entirely from harvested data (no network):
//   public/data/index.json          what tiles exist, plus totals and credits
//   public/data/tiles/<i>_<j>.bin   one file per 1 km tile (format: src/tilecodec.js)
//
//   npm run tiles                               build everything harvested
//   npm run tiles -- --x 196-199 --y 548-551    build just the chunks covering an area
//   npm run tiles -- --force                    rebuild even if nothing changed
//   npm run tiles -- --osm                      use OSM buildings instead of V-World
//
// Work is done a chunk at a time, and a chunk is skipped when nothing it depends
// on has changed since it was last built: its harvested map data, the V-World
// file, the terrain images, and these scripts themselves. So after harvesting a
// new area only the new chunks are built, and after changing a rule everything is.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { encodeTile } from '../src/tilecodec.js';
import { TILE_SIZE, TITLE, OSM_DIR, OUT_DIR, SITES_PATH, GREEN_PATH, TUNNELS_PATH, BOUNDARIES_PATH, TREES_PATH, DEM_PATH, STATE_PATH, VWORLD_BASE } from './config.mjs';
import { treesIn } from './lib/trees.mjs';
import { readArgs } from './lib/args.mjs';
import { ORIGIN, chunkGridBounds, inBounds, pointInRing, setWorkArea, tilesOfChunk } from './lib/geo.mjs';
import { loadOsm, osmBuildings, osmBuildingHints, osmCarriageways, osmElevated, osmFile, osmHistoric, osmLandmarks, osmLayers } from './lib/osm.mjs';
import { vworldBuildings } from './lib/vworld.mjs';
import { loadTerrain, terrainTileRange, STEP, TERRAIN_DIR, ZOOM } from './lib/terrain.mjs';
import { districts, GU_NAMES, GU_ENGLISH } from './lib/districts.mjs';
import { REMOVED_BUILDINGS, STATUES } from './overrides.mjs';
import { statueParts, statuePlace } from './lib/statue.mjs';
import { siteAt } from './lib/sites.mjs';
import { greenIn } from './lib/green.mjs';
import { loadTunnels, tunnelsIn, realTunnelIds } from './lib/tunnels.mjs';
import { loadViaducts, viaductsIn, viaductIds } from './lib/viaducts.mjs';
import { guAt, haveBoundaries } from './lib/boundaries.mjs';
import { overviewOfTile, assembleOverview, CELLS as OVERVIEW_CELLS } from './lib/overview.mjs';

const WORK_MARGIN = 150; // meters of context read around each chunk
const r1 = (v) => Math.round(v * 10) / 10;
const args = readArgs();

const haveVworld = fs.existsSync(`${VWORLD_BASE}.shp`) && fs.existsSync(`${VWORLD_BASE}.dbf`);
const useVworld = haveVworld && !process.argv.includes('--osm');
if (!haveVworld && !process.argv.includes('--osm')) console.log(`No V-World file at ${VWORLD_BASE}.shp, using OSM buildings instead.`);

// ---------- what needs building ----------

const harvested = fs.existsSync(OSM_DIR)
  ? fs.readdirSync(OSM_DIR).filter((f) => /^\d+_\d+\.json$/.test(f)).map((f) => f.replace('.json', ''))
  : [];
if (!harvested.length) {
  console.error('Nothing harvested yet. Start with, e.g.:  npm run harvest -- --x 196-199 --y 548-551');
  process.exit(1);
}
const wanted = args.chunks ? args.chunks.map((c) => c.key) : harvested;
const missing = wanted.filter((key) => !harvested.includes(key));
if (missing.length) console.log(`Not harvested, skipping: ${missing.join(', ')}`);

const state = fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')) : { chunks: {} };
const tilesDir = new URL('tiles/', OUT_DIR);
fs.mkdirSync(tilesDir, { recursive: true });
const overviewDir = new URL('../data/overview/', import.meta.url); // one small file per tile, joined at the end
fs.mkdirSync(overviewDir, { recursive: true });

const stamp = (file) => {
  if (!fs.existsSync(file)) return 'missing';
  const s = fs.statSync(file);
  return `${s.size}:${Math.round(s.mtimeMs)}`;
};
// A fingerprint of every script that shapes the output: change a rule and everything rebuilds.
const scriptsDir = new URL('.', import.meta.url);
const rules = crypto.createHash('sha1');
for (const dir of [scriptsDir, new URL('lib/', scriptsDir)]) {
  // (scripts that only choose what to work on don't count)
  const skip = ['harvest.mjs', 'args.mjs', 'coverage.mjs', 'districts.mjs', 'make-course.mjs'];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.mjs') && !skip.includes(f)).sort()) rules.update(fs.readFileSync(new URL(f, dir)));
}
rules.update(fs.readFileSync(new URL('../src/tilecodec.js', import.meta.url))); // the tile file format
const rulesFingerprint = rules.digest('hex');

// Everything a chunk's tiles are made from, boiled down to one string.
function inputsOf(cx, cy, key) {
  setWorkArea(chunkGridBounds(cx, cy, WORK_MARGIN));
  const { x0, x1, y0, y1 } = terrainTileRange();
  const terrain = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) terrain.push(stamp(new URL(`${ZOOM}_${x}_${y}.png`, TERRAIN_DIR)));
  return crypto
    .createHash('sha1')
    .update([rulesFingerprint, stamp(osmFile(key)), stamp(SITES_PATH), stamp(GREEN_PATH), stamp(TUNNELS_PATH), stamp(BOUNDARIES_PATH), stamp(TREES_PATH), stamp(DEM_PATH), useVworld ? stamp(`${VWORLD_BASE}.shp`) : 'osm-buildings', ...terrain].join('|'))
    .digest('hex');
}

// ---------- building one chunk ----------

function buildChunk(cx, cy, key) {
  setWorkArea(chunkGridBounds(cx, cy, WORK_MARGIN));
  const { elements, dataDate } = loadOsm(key);

  let buildings;
  if (useVworld) {
    buildings = vworldBuildings(VWORLD_BASE, osmBuildingHints(elements)).buildings;

    // Landmarks that OSM models in 3D (N Seoul Tower, Jongno Tower, palace halls...)
    // replace whatever plain footprints V-World has on the same spot.
    const landmarks = osmLandmarks(elements);
    for (const landmark of landmarks) {
      buildings = buildings.filter((b) => !pointInRing(b._c, landmark.outer));
      for (const part of landmark.buildings) part._modelled = true; // already shaped by hand in OSM: leave as is
      buildings.push(...landmark.buildings);
    }

    // Palaces, gates, shrines and churches also come from OSM (outline, name, roof).
    // If V-World measured the building on that spot, its height is kept.
    const pairs = (ring) => {
      const out = [];
      for (let k = 0; k < ring.length; k += 2) out.push([ring[k], ring[k + 1]]);
      return out;
    };
    for (const { _outer, _tagged, ...historic } of osmHistoric(elements, landmarks.map((l) => l.outer))) {
      const replaced = buildings.filter(
        (b) => pointInRing(b._c, _outer) || (Math.hypot(b._c[0] - historic._c[0], b._c[1] - historic._c[1]) < 60 && pointInRing(historic._c, pairs(b.rings[0]))),
      );
      const measured = replaced.filter((b) => b.src !== 'estimate').sort((a, b) => b.h - a.h)[0];
      if (measured && !_tagged) {
        // Traditional halls are recorded as one floor, which undersells them badly:
        // the tiled roof alone is taller than a modern storey. Never go below the default.
        const traditional = historic.roof.shape === 'hipped';
        const h = traditional ? Math.max(measured.h, historic.h) : measured.h;
        historic.roof.h = r1((historic.roof.h / historic.h) * h); // roof keeps its share of the height
        [historic.h, historic.src] = [h, h === measured.h ? measured.src : 'estimate'];
        if (measured.floors) historic.floors = measured.floors;
        if (measured.year && !historic.year) historic.year = measured.year;
      }
      const gone = new Set(replaced);
      buildings = buildings.filter((b) => !gone.has(b));
      buildings.push(historic);
    }
  } else {
    buildings = osmBuildings(elements).buildings;
  }

  // Nothing standing in palace, shrine or temple grounds gets windows (site: 1 tells the
  // app). Beyond that, whatever the land register calls them, the buildings there are
  // traditional: a tiled roof and timber walls. The exceptions keep their shape and just
  // get plain walls: landmarks already modelled by hand in OSM, and buildings that are
  // measured (not guessed) to be modern in scale, such as a museum inside palace grounds.
  for (const b of buildings) {
    if (!siteAt(b._c)) continue;
    b.site = 1;
    if (/^historic/.test(b.use || '') || b._modelled) continue;
    if (b.src !== 'estimate' && ((b.floors || 0) >= 3 || b.h > 14)) continue;

    const ring = b.rings[0];
    let area = 0;
    let around = 0;
    for (let k = 0; k < ring.length; k += 2) {
      const m = (k + 2) % ring.length;
      area += ring[k] * ring[m + 1] - ring[m] * ring[k + 1];
      around += Math.hypot(ring[m] - ring[k], ring[m + 1] - ring[k + 1]);
    }
    area = Math.abs(area / 2);

    b.use = 'historic annex';
    // A guessed height assumes a modern building of that footprint, which is far too
    // tall for a hall; use hall proportions instead.
    if (b.src === 'estimate') b.h = area < 100 ? 4.5 : area < 400 ? 7 : 9;
    else b.h = Math.max(b.h, 4.5);
    if (!b.roof) b.roof = { shape: 'hipped', h: r1(b.h * 0.4) };
    // Long narrow ones are the covered corridors around courtyards: open to walk through.
    // (width of a rectangle with this area and perimeter)
    const width = (around - Math.sqrt(Math.max(0, around * around - 16 * area))) / 4;
    if (width < 5.5 && area / Math.max(width, 0.1) > 14) b.open = 1;
    // a building in these grounds whose name ends in 문 is a gate
    if (/문$/.test(b.name || '')) {
      b.use = 'historic gate';
      b.open = 1;
    }
  }

  buildings = buildings.filter((b) => !REMOVED_BUILDINGS.has(b.id)); // hand corrections

  // Nothing small stands in the middle of a road. The land register does record things
  // there (bus shelters on the central bus lanes, kiosks, guard huts, stray outlines) and
  // drawn as buildings they are blocks to drive into. A footprint goes when it lies in a
  // roadway entirely and is small or has no recorded use, or when it is small and its
  // middle is DEEP meters or more in from the road's edge. A house that merely pokes into a
  // lane drawn a little off its true line stays, and so does a large building a road runs
  // under or through. Palaces, gates and hand-modelled landmarks are never touched.
  const CELL = 50;
  const roadCells = new Map();
  for (const piece of osmCarriageways(elements)) {
    const reach = piece.half + 1;
    for (let gx = Math.floor((Math.min(piece.ax, piece.bx) - reach) / CELL); gx <= Math.floor((Math.max(piece.ax, piece.bx) + reach) / CELL); gx++) {
      for (let gy = Math.floor((Math.min(piece.ay, piece.by) - reach) / CELL); gy <= Math.floor((Math.max(piece.ay, piece.by) + reach) / CELL); gy++) {
        const k = `${gx},${gy}`;
        if (!roadCells.has(k)) roadCells.set(k, []);
        roadCells.get(k).push(piece);
      }
    }
  }
  // is the point in a roadway, at least `inset` meters in from its edge?
  const inRoadway = (x, y, inset) => {
    for (const p of roadCells.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) || []) {
      const dx = p.bx - p.ax;
      const dy = p.by - p.ay;
      const t = Math.min(1, Math.max(0, ((x - p.ax) * dx + (y - p.ay) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(x - (p.ax + dx * t), y - (p.ay + dy * t)) < p.half - inset) return true;
    }
    return false;
  };
  const SMALL = 120; // square meters
  const DEEP = 3;
  const before = buildings.length;
  buildings = buildings.filter((b) => {
    if (b.site || b._modelled || /^historic/.test(b.use || '') || !inRoadway(b._c[0], b._c[1], 1)) return true;
    const ring = b.rings[0];
    let area = 0;
    let within = true;
    for (let k = 0; k < ring.length; k += 2) {
      const m = (k + 2) % ring.length;
      area += ring[k] * ring[m + 1] - ring[m] * ring[k + 1];
      if (!inRoadway(ring[k], ring[k + 1], -1)) within = false;
    }
    area = Math.abs(area / 2);
    const gone = (within && (area < SMALL || !b.use)) || (area < SMALL && inRoadway(b._c[0], b._c[1], DEEP));
    if (gone && process.env.SHOW_REMOVED) console.log(`    in road: ${Math.round(area)} m², ${b.h} m, ${b.use || '-'}, ${b.name || '-'}, ${within ? 'within' : 'straddles'}, at ${b._c.map(Math.round)}`);
    return !gone;
  });
  inRoads += before - buildings.length;

  // hand-placed statues, replacing any stray footprint under their plinth
  STATUES.forEach((statue, n) => {
    const parts = statueParts(statue, 9000000000 + n * 100);
    const [sx, sy] = parts[0]._c;
    buildings = buildings.filter((b) => Math.hypot(b._c[0] - sx, b._c[1] - sy) > statue.pedestalWidth / 2 + 1);
    buildings.push(...parts); // only kept by the tile the statue stands in
  });

  const elevated = osmElevated(elements);
  const terrain = loadTerrain(); // null if the terrain images are missing: the chunk is built flat
  const groundAt = terrain ? terrain.heightAt : () => 0;

  const tiles = [];
  for (const tile of tilesOfChunk(cx, cy)) {
    const heights = { height: 0, levels: 0, estimate: 0 };
    const inTile = buildings.filter((b) => inBounds(b._c, tile.bounds));

    // Which district each 100 m square of the tile is in, from the addresses of the
    // buildings standing there. Squares with no buildings take the nearest answer.
    const CELLS = 10;
    const votes = Array.from({ length: CELLS * CELLS }, () => new Map());
    for (const b of inTile) {
      const g = GU_NAMES.indexOf(b._gu);
      if (g < 0) continue;
      const col = Math.min(CELLS - 1, Math.floor(((b._c[0] - tile.bounds.minX) / TILE_SIZE) * CELLS));
      const row = Math.min(CELLS - 1, Math.floor(((b._c[1] - tile.bounds.minY) / TILE_SIZE) * CELLS));
      const cell = votes[row * CELLS + col];
      cell.set(g, (cell.get(g) || 0) + 1);
    }
    let gu = votes.map((cell) => (cell.size ? [...cell.entries()].sort((a, b) => b[1] - a[1])[0][0] : -1));
    if (haveBoundaries()) {
      // better: the real district outlines, which also cover the river and the mountains
      gu = gu.map((_, i) =>
        guAt(tile.bounds.minX + ((i % CELLS) + 0.5) * (TILE_SIZE / CELLS), tile.bounds.minY + (Math.floor(i / CELLS) + 0.5) * (TILE_SIZE / CELLS)),
      );
    } else if (gu.some((g) => g >= 0)) {
      const known = gu.map((g, i) => (g >= 0 ? i : -1)).filter((i) => i >= 0);
      for (let i = 0; i < gu.length; i++) {
        if (gu[i] >= 0) continue;
        let best = -1;
        let bestD = Infinity;
        for (const k of known) {
          const d = Math.hypot((i % CELLS) - (k % CELLS), Math.floor(i / CELLS) - Math.floor(k / CELLS));
          if (d < bestD) [bestD, best] = [d, k];
        }
        gu[i] = gu[best];
      }
    }

    const mine = inTile
      .map(({ _c, _modelled, _gu, ...building }) => {
        heights[building.src]++;
        // g: the lowest ground under the building, so it never floats on a slope
        const outer = building.rings[0];
        let g = Infinity;
        for (let k = 0; k < outer.length; k += 2) g = Math.min(g, groundAt(outer[k], outer[k + 1]));
        return { ...building, g: r1(g) };
      });
    const layers = osmLayers(elements, tile.bounds, elevated, realTunnelIds(), viaductIds());
    layers.green.unshift(...greenIn(tile.bounds)); // the forested mountains, under the smaller parks

    // Ground heights on a square grid, south-west corner first, row by row going north.
    // Edge samples are shared with the neighboring tiles, so tiles meet without gaps.
    const n = TILE_SIZE / STEP + 1;
    const h = [];
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) h.push(r1(groundAt(tile.bounds.minX + col * STEP, tile.bounds.minY + row * STEP)));
    }
    // The register's own building number and basement count are left out: the app has no use for them.
    const lean = mine.map(({ id, basements, ...building }) => building);
    fs.writeFileSync(
      new URL(`${tile.key}.bin`, tilesDir),
      encodeTile({ key: tile.key, bounds: tile.bounds, gu, terrain: { n, step: STEP, h }, buildings: lean, ...layers, tunnels: tunnelsIn(tile.bounds), viaducts: viaductsIn(tile.bounds), trees: treesIn(tile.bounds) }),
    );
    tiles.push({ key: tile.key, bounds: tile.bounds, buildings: mine.length, heights });
    // this tile's part of the zoomed-out city map
    fs.writeFileSync(new URL(`${tile.key}.bin`, overviewDir), overviewOfTile(tile.bounds, mine, layers));
  }
  return { tiles, dataDate, flat: !terrain };
}

// ---------- run ----------

// Tunnels are worked out once for the whole city before any chunk is built.
console.log(`Tunnels: ${loadTunnels().length} pieces of real tunnel`);
console.log(`Viaducts: ${loadViaducts().length} pieces of raised road`);

let inRoads = 0; // structures left out for standing in a roadway
let built = 0;
let skipped = 0;
for (const key of wanted) {
  if (missing.includes(key)) continue;
  const [cx, cy] = key.split('_').map(Number);
  const inputs = inputsOf(cx, cy, key);
  const previous = state.chunks[key];
  const filesPresent = previous?.tiles.every(
    (t) => fs.existsSync(new URL(`${t.key}.bin`, tilesDir)) && fs.existsSync(new URL(`${t.key}.bin`, overviewDir)),
  );
  if (!args.force && previous?.inputs === inputs && filesPresent) {
    skipped++;
    continue;
  }
  const started = Date.now();
  const result = buildChunk(cx, cy, key);
  state.chunks[key] = { inputs, tiles: result.tiles, dataDate: result.dataDate };
  // saved after every chunk, so an interrupted build picks up where it stopped
  fs.writeFileSync(STATE_PATH, JSON.stringify(state));
  built++;
  const count = result.tiles.reduce((sum, t) => sum + t.buildings, 0);
  console.log(`  chunk ${key}: ${result.tiles.length} tiles, ${count} buildings${result.flat ? ', NO TERRAIN (flat)' : ''}, ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

// ---------- index of everything built so far ----------

const tiles = Object.values(state.chunks).flatMap((c) => c.tiles);
const current = new Set(tiles.map((t) => `${t.key}.bin`));
for (const file of fs.readdirSync(tilesDir)) if (!current.has(file)) fs.rmSync(new URL(file, tilesDir)); // leftovers

// the zoomed-out map of everything built
const overview = assembleOverview(
  tiles.map((t) => ({ bounds: t.bounds, cells: new Uint8Array(fs.readFileSync(new URL(`${t.key}.bin`, overviewDir))) })),
);
fs.writeFileSync(new URL('overview.bin', OUT_DIR), overview.data);

const heights = { height: 0, levels: 0, estimate: 0 };
let total = 0;
const bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
for (const t of tiles) {
  total += t.buildings;
  for (const k of Object.keys(heights)) heights[k] += t.heights[k];
  bounds.minX = Math.min(bounds.minX, t.bounds.minX);
  bounds.maxX = Math.max(bounds.maxX, t.bounds.maxX);
  bounds.minY = Math.min(bounds.minY, t.bounds.minY);
  bounds.maxY = Math.max(bounds.maxY, t.bounds.maxY);
}
fs.writeFileSync(
  new URL('index.json', OUT_DIR),
  JSON.stringify({
    title: TITLE,
    origin: ORIGIN,
    tileSize: TILE_SIZE,
    bounds,
    tiles: tiles.map(({ key, bounds: b, buildings }) => ({ key, bounds: b, buildings })),
    overview: { ...overview.info, cellsPerTile: OVERVIEW_CELLS }, // layout of overview.bin
    places: STATUES.map(statuePlace), // landmarks to jump to
    // district names; each tile's `gu` grid holds positions in this list
    gus: GU_NAMES.map((name) => ({ name, nameEn: GU_ENGLISH[name] })),
    // the 25 구, for jumping around the map (only those whose middle falls on a built tile)
    districts: districts().filter((d) => tiles.some((t) => d.x >= t.bounds.minX && d.x < t.bounds.maxX && d.y >= t.bounds.minY && d.y < t.bounds.maxY)),
    buildings: total,
    trees: tiles.reduce((sum, t) => sum + (treesIn(t.bounds)?.s.length || 0), 0), // street trees on the map
    heights,
    source: useVworld ? 'V-World GIS건물통합정보 + OpenStreetMap' : 'OpenStreetMap',
    attribution:
      (useVworld ? '건물: 국토교통부 V-World · roads: © OpenStreetMap contributors' : '© OpenStreetMap contributors (ODbL)') +
      (fs.existsSync(TREES_PATH) ? ' · 가로수: 서울특별시' : ''),
  }),
);

const pct = (v) => `${Math.round((v / total) * 100)}%`;
const size = tiles.reduce((sum, t) => sum + fs.statSync(new URL(`${t.key}.bin`, tilesDir)).size, 0);
console.log(`Built ${built} chunk(s), ${skipped} already up to date.`);
if (built) console.log(`  ${inRoads.toLocaleString()} structures standing in roadways left out`);
console.log(`Map: ${tiles.length} tiles, ${total.toLocaleString()} buildings, ${(size / 1048576).toFixed(1)} MB`);
console.log(`  real height ${pct(heights.height)}, from floors ${pct(heights.levels)}, estimated ${pct(heights.estimate)}`);
