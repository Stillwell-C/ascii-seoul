// Works out which chunks make up Seoul, from where the V-World file has buildings.
import fs from 'node:fs';
import { CHUNK_KM, TILE_SIZE, VWORLD_BASE } from '../config.mjs';

// A few records in the file have nonsense coordinates hundreds of km away.
// Anything outside this generous box around the city is ignored (grid km).
const SANE = { minX: 170, maxX: 225, minY: 530, maxY: 575 };

export function seoulChunks() {
  if (!fs.existsSync(`${VWORLD_BASE}.shp`)) throw new Error(`--seoul needs the V-World file at ${VWORLD_BASE}.shp`);
  const shp = fs.readFileSync(`${VWORLD_BASE}.shp`);
  const shx = fs.readFileSync(`${VWORLD_BASE}.shx`);
  const count = (shx.length - 100) / 8;
  const size = CHUNK_KM * TILE_SIZE;
  const found = new Map();
  for (let i = 0; i < count; i++) {
    const start = shx.readInt32BE(100 + i * 8) * 2 + 8;
    if (shp.readInt32LE(start) !== 5) continue;
    // middle of the shape's bounding box
    const x = (shp.readDoubleLE(start + 4) + shp.readDoubleLE(start + 20)) / 2;
    const y = (shp.readDoubleLE(start + 12) + shp.readDoubleLE(start + 28)) / 2;
    if (x < SANE.minX * 1000 || x >= SANE.maxX * 1000 || y < SANE.minY * 1000 || y >= SANE.maxY * 1000) continue;
    const cx = Math.floor(x / size) * CHUNK_KM;
    const cy = Math.floor(y / size) * CHUNK_KM;
    const key = `${cx}_${cy}`;
    if (!found.has(key)) found.set(key, { cx, cy, key, buildings: 0 });
    found.get(key).buildings++;
  }
  // busiest first, so an interrupted harvest has done the parts that matter most
  return [...found.values()].sort((a, b) => b.buildings - a.buildings);
}
