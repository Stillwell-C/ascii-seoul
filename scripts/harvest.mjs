// Downloads raw data for an area and keeps it, so tiles can be built and rebuilt
// later without going back to the network.
//
//   npm run harvest -- --x 192-203 --y 544-555
//   npm run harvest -- --seoul          the whole city, and nothing outside it
//
// The area is rounded out to whole chunks. Each chunk is one OpenStreetMap request
// saved as data/raw/osm/<chunk>.json, plus the terrain images that cover it.
// Chunks already on disk are skipped, so an interrupted harvest can simply be run
// again; --force downloads them afresh (to pick up map edits).
import fs from 'node:fs';
import { OSM_DIR, SITES_PATH, GREEN_PATH, TUNNELS_PATH, BOUNDARIES_PATH } from './config.mjs';
import { readArgs } from './lib/args.mjs';
import { chunkGridBounds, setWorkArea, toLatLon } from './lib/geo.mjs';
import { ZOOM, TERRAIN_DIR, terrainTileRange } from './lib/terrain.mjs';

const { chunks, force } = readArgs();
if (!chunks) {
  console.error('Say which area to harvest, e.g.  npm run harvest -- --x 192-203 --y 544-555   or   --seoul');
  process.exit(1);
}

// Public Overpass servers are often busy, so several are tried in turn.
const SERVERS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const OVERLAP = 200; // meters fetched beyond each chunk's edge
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchOsm(chunk) {
  const g = chunkGridBounds(chunk.cx, chunk.cy, OVERLAP);
  const sw = toLatLon(g.minX, g.minY);
  const ne = toLatLon(g.maxX, g.maxY);
  const bbox = [sw.lat, sw.lon, ne.lat, ne.lon].map((v) => v.toFixed(5)).join(',');
  const query = `[out:json][timeout:180][maxsize:536870912][bbox:${bbox}];
(
  way["building"];
  relation["building"]["type"="multipolygon"];
  way["building:part"];
  way["highway"];
  way["natural"="water"];
  relation["natural"="water"];
  way["waterway"];
  way["leisure"="park"];
  way["landuse"~"grass|forest"];
  way["natural"="wood"];
);
out geom;`;
  for (let attempt = 0; attempt < 5; attempt++) {
    for (const server of SERVERS) {
      const host = new URL(server).host;
      try {
        const res = await fetch(server, {
          method: 'POST',
          headers: { 'User-Agent': 'ascii-seoul/0.1' },
          body: new URLSearchParams({ data: query }),
        });
        const text = await res.text();
        if (res.ok && text.trimStart().startsWith('{') && text.includes('"elements"')) return { text, host };
        console.log(`    ${host}: HTTP ${res.status}, trying next`);
      } catch (err) {
        console.log(`    ${host}: ${err.message}, trying next`);
      }
    }
    await sleep(20000 * (attempt + 1));
  }
  return null;
}

async function fetchTerrain(chunk) {
  setWorkArea(chunkGridBounds(chunk.cx, chunk.cy, 150)); // the same margin the build uses
  const { x0, x1, y0, y1 } = terrainTileRange();
  let fetched = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const file = new URL(`${ZOOM}_${x}_${y}.png`, TERRAIN_DIR);
      if (fs.existsSync(file)) continue;
      const res = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${ZOOM}/${x}/${y}.png`);
      if (!res.ok) throw new Error(`terrain image ${x},${y}: HTTP ${res.status}`);
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      fetched++;
    }
  }
  return fetched;
}

// Two things are fetched for the whole area in one request each, because they are few
// but large, and often stored as multi-part shapes that the per-chunk download leaves out:
//   - the outlines of palace, shrine, tomb and temple grounds
//   - big woods and parks: the forested mountains
//   - road tunnels, which have to be followed from portal to portal across chunks
const SITES_QUERY = `
  way["historic"~"^(castle|palace|monastery|temple|shrine|tomb|fort)$"];
  relation["historic"~"^(castle|palace|monastery|temple|shrine|tomb|fort)$"];
  way["amenity"="place_of_worship"]["religion"="buddhist"];
  relation["amenity"="place_of_worship"]["religion"="buddhist"];
  way["amenity"="monastery"];
  relation["amenity"="monastery"];`;
const GREEN_QUERY = `
  relation["natural"~"^(wood|scrub)$"];
  relation["landuse"="forest"];
  relation["leisure"~"^(park|nature_reserve)$"];
  relation["boundary"="national_park"];
  way["leisure"="nature_reserve"];
  way["boundary"="national_park"];`;

const TUNNELS_QUERY = `
  way["highway"]["tunnel"]["tunnel"!="no"];`;

const BOUNDARIES_QUERY = `
  relation["boundary"="administrative"]["admin_level"~"^(4|5|6)$"];`;

async function fetchWholeArea(body) {
  const xs = chunks.flatMap((c) => [c.cx, c.cx + 4]);
  const ys = chunks.flatMap((c) => [c.cy, c.cy + 4]);
  const sw = toLatLon(Math.min(...xs) * 1000, Math.min(...ys) * 1000);
  const ne = toLatLon(Math.max(...xs) * 1000, Math.max(...ys) * 1000);
  const bbox = [sw.lat, sw.lon, ne.lat, ne.lon].map((v) => v.toFixed(5)).join(',');
  const query = `[out:json][timeout:300][maxsize:536870912][bbox:${bbox}];
(${body}
);
out geom;`;
  for (let attempt = 0; attempt < 5; attempt++) {
    for (const server of SERVERS) {
      try {
        const res = await fetch(server, { method: 'POST', headers: { 'User-Agent': 'ascii-seoul/0.1' }, body: new URLSearchParams({ data: query }) });
        const text = await res.text();
        if (res.ok && text.trimStart().startsWith('{') && text.includes('"elements"')) return text;
      } catch {
        // try the next server
      }
    }
    await sleep(15000 * (attempt + 1));
  }
  return null;
}

fs.mkdirSync(OSM_DIR, { recursive: true });
fs.mkdirSync(TERRAIN_DIR, { recursive: true });

for (const [label, file, body] of [
  ['Historic site outlines', SITES_PATH, SITES_QUERY],
  ['Woods and large parks', GREEN_PATH, GREEN_QUERY],
  ['Road tunnels', TUNNELS_PATH, TUNNELS_QUERY],
  ['District outlines', BOUNDARIES_PATH, BOUNDARIES_QUERY],
]) {
  if (fs.existsSync(file) && !force) continue;
  const text = await fetchWholeArea(body);
  if (text) {
    fs.writeFileSync(file, text);
    console.log(`${label}: ${JSON.parse(text).elements.length} saved (${(text.length / 1048576).toFixed(1)} MB)`);
  } else console.log(`${label}: FAILED, will retry on the next harvest`);
}
const failed = [];
for (const [n, chunk] of chunks.entries()) {
  const file = new URL(`${chunk.key}.json`, OSM_DIR);
  const label = `[${n + 1}/${chunks.length}] chunk ${chunk.key}`;
  const terrain = await fetchTerrain(chunk);
  if (fs.existsSync(file) && !force) {
    console.log(`${label}: already harvested${terrain ? `, ${terrain} terrain images added` : ''}`);
    continue;
  }
  console.log(`${label}: downloading…`);
  const result = await fetchOsm(chunk);
  if (!result) {
    console.log(`${label}: FAILED, every server refused. Run the same command again later.`);
    failed.push(chunk.key);
    continue;
  }
  fs.writeFileSync(file, result.text);
  const count = JSON.parse(result.text).elements.length;
  console.log(`${label}: ${count} map elements (${(result.text.length / 1048576).toFixed(1)} MB) from ${result.host}, ${terrain} terrain images`);
  await sleep(4000); // be polite to the free servers
}
console.log(failed.length ? `Done, but ${failed.length} chunk(s) failed: ${failed.join(', ')}` : 'Harvest complete.');
process.exit(failed.length ? 1 : 0);
