// Ground elevation. The rest of the pipeline only uses loadTerrain().heightAt(x, y).
//
// There are two sources. If the national elevation model has been put in
// data/raw/dem/ (see DEM_PATH in config.mjs) it is used: a grid of ground heights
// every 90 m, on the same national grid as the map. Otherwise the open "Terrarium"
// terrain tiles are used (no account needed, fetched by the harvest). That data
// measures the top of whatever is there, so building roofs leak into the "ground"
// downtown; it is cleaned up here by removing anything narrow that sticks up, then
// smoothing, and the densest tower clusters still read somewhat high.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { GRID_BOUNDS, ORIGIN_GRID_XY, toLatLon } from './geo.mjs';
import { DEM_PATH } from '../config.mjs';

export const ZOOM = 14; // about 7.6 m per pixel at Seoul's latitude
export const TERRAIN_DIR = new URL('../../data/raw/terrain/', import.meta.url);
const MARGIN = 400; // meters of extra terrain around the map, so filtering has context at the edges
const BUMP_WIDTH = 150; // meters: raised things narrower than this are treated as buildings and removed
const SMOOTHING = 45; // meters
export const STEP = 20; // meters between ground-height samples in the output

// Position in the world-wide pixel grid of the terrain tiles at ZOOM.
function toPixel(lat, lon) {
  const n = 2 ** ZOOM * 256;
  const x = ((lon + 180) / 360) * n;
  const y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  return [x, y];
}

// The range of terrain tiles that covers the map plus margin.
export function terrainTileRange() {
  const sw = toLatLon(GRID_BOUNDS.minX - MARGIN, GRID_BOUNDS.minY - MARGIN);
  const ne = toLatLon(GRID_BOUNDS.maxX + MARGIN, GRID_BOUNDS.maxY + MARGIN);
  const [x0, y1] = toPixel(sw.lat, sw.lon);
  const [x1, y0] = toPixel(ne.lat, ne.lon);
  return { x0: Math.floor(x0 / 256), x1: Math.floor(x1 / 256), y0: Math.floor(y0 / 256), y1: Math.floor(y1 / 256) };
}

// Minimal PNG reader for these tiles (8-bit RGB, not interlaced).
function readPng(file) {
  const buf = fs.readFileSync(file);
  let pos = 8;
  let width = 0;
  let height = 0;
  const parts = [];
  while (pos < buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || body[9] !== 2 || body[12] !== 0) throw new Error(`${file}: unexpected PNG format`);
    } else if (type === 'IDAT') parts.push(body);
    pos += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(parts));
  const stride = width * 3;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const left = i >= 3 ? out[y * stride + i - 3] : 0;
      const up = y > 0 ? out[(y - 1) * stride + i] : 0;
      const upLeft = i >= 3 && y > 0 ? out[(y - 1) * stride + i - 3] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      out[y * stride + i] = (line[i] + predicted) & 255;
    }
  }
  return { width, height, rgb: out };
}

// Runs fn along every row, then along every column.
function separable(data, w, h, fn) {
  const out = new Float32Array(data.length);
  const line = new Float32Array(Math.max(w, h));
  const result = new Float32Array(Math.max(w, h));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) line[x] = data[y * w + x];
    fn(line, result, w);
    for (let x = 0; x < w; x++) out[y * w + x] = result[x];
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) line[y] = out[y * w + x];
    fn(line, result, h);
    for (let y = 0; y < h; y++) out[y * w + x] = result[y];
  }
  return out;
}

const windowed = (radius, pick) => (line, result, n) => {
  for (let i = 0; i < n; i++) {
    let v = line[i];
    for (let k = Math.max(0, i - radius); k <= Math.min(n - 1, i + radius); k++) v = pick(v, line[k]);
    result[i] = v;
  }
};

const blur = (sigma) => {
  const radius = Math.ceil(sigma * 3);
  const weights = [];
  for (let k = -radius; k <= radius; k++) weights.push(Math.exp(-(k * k) / (2 * sigma * sigma)));
  return (line, result, n) => {
    for (let i = 0; i < n; i++) {
      let sum = 0;
      let total = 0;
      for (let k = -radius; k <= radius; k++) {
        const j = Math.min(n - 1, Math.max(0, i + k));
        sum += line[j] * weights[k + radius];
        total += weights[k + radius];
      }
      result[i] = sum / total;
    }
  };
};

// ---------- the national elevation model ----------

let model; // undefined: not looked for yet; null: not there

// Reads the text grid: six lines saying where it is, then rows of heights from the north down.
function loadModel() {
  if (model !== undefined) return model;
  model = null;
  if (!fs.existsSync(DEM_PATH)) return model;
  const lines = fs.readFileSync(DEM_PATH, 'utf8').split('\n');
  const head = {};
  for (const line of lines.slice(0, 6)) {
    const [name, value] = line.trim().split(/\s+/);
    head[name.toLowerCase()] = Number(value);
  }
  const { ncols: cols, nrows: rows, xllcorner: west, yllcorner: south, cellsize: cell, nodata_value: missing } = head;
  const heights = new Float32Array(cols * rows);
  for (let j = 0; j < rows; j++) {
    const values = lines[6 + j].trim().split(/\s+/);
    for (let i = 0; i < cols; i++) heights[j * cols + i] = Number(values[i]) === missing ? 0 : Number(values[i]); // no data: the sea
  }
  const at = (i, j) => heights[Math.min(rows - 1, Math.max(0, j)) * cols + Math.min(cols - 1, Math.max(0, i))];
  // a smooth curve through four evenly spaced values, for a point t of the way from b to c
  const curve = (a, b, c, d, t) => b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  const [ox, oy] = ORIGIN_GRID_XY;
  // Each height belongs to the middle of its 90 m square. Between them the ground is
  // drawn as a smooth surface rather than flat facets, which would show as creases.
  const heightAt = (x, y) => {
    const gx = (x + ox - west) / cell - 0.5;
    const gy = rows - 0.5 - (y + oy - south) / cell; // rows run from the north down
    const i = Math.floor(gx);
    const j = Math.floor(gy);
    const across = (row) => curve(at(i - 1, row), at(i, row), at(i + 1, row), at(i + 2, row), gx - i);
    return curve(across(j - 1), across(j), across(j + 1), across(j + 2), gy - j);
  };
  // the area it covers, on the national grid
  model = { heightAt, minX: west, maxX: west + cols * cell, minY: south, maxY: south + rows * cell };
  return model;
}

// Loads the terrain for the current work area and returns { heightAt(x, y) }, or null if
// there is none. heightAt takes local meters and returns meters above sea level.
export function loadTerrain() {
  const dem = loadModel();
  if (dem && GRID_BOUNDS.minX >= dem.minX && GRID_BOUNDS.maxX <= dem.maxX && GRID_BOUNDS.minY >= dem.minY && GRID_BOUNDS.maxY <= dem.maxY) {
    return { heightAt: dem.heightAt };
  }
  return loadFromImages();
}

// ---------- the open terrain tiles ----------

function loadFromImages() {
  const { x0, x1, y0, y1 } = terrainTileRange();
  const w = (x1 - x0 + 1) * 256;
  const h = (y1 - y0 + 1) * 256;
  let pixels = new Float32Array(w * h);
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const file = new URL(`${ZOOM}_${tx}_${ty}.png`, TERRAIN_DIR);
      if (!fs.existsSync(file)) return null;
      const png = readPng(file);
      for (let y = 0; y < 256; y++) {
        for (let x = 0; x < 256; x++) {
          const i = (y * 256 + x) * 3;
          // Terrarium encoding: meters = red × 256 + green + blue / 256 − 32768
          pixels[((ty - y0) * 256 + y) * w + (tx - x0) * 256 + x] = png.rgb[i] * 256 + png.rgb[i + 1] + png.rgb[i + 2] / 256 - 32768;
        }
      }
    }
  }

  // Remove building-sized bumps (shrink everything down, then grow it back), then smooth.
  const metersPerPixel = (40075016.7 * Math.cos((37.56 * Math.PI) / 180)) / (2 ** ZOOM * 256);
  const radius = Math.round(BUMP_WIDTH / metersPerPixel / 2);
  pixels = separable(pixels, w, h, windowed(radius, Math.min));
  pixels = separable(pixels, w, h, windowed(radius, Math.max));
  pixels = separable(pixels, w, h, blur(SMOOTHING / metersPerPixel));

  const pixelAt = (fx, fy) => {
    const px = Math.min(w - 2, Math.max(0, fx - 0.5));
    const py = Math.min(h - 2, Math.max(0, fy - 0.5));
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    const ax = px - ix;
    const ay = py - iy;
    const at = (x, y) => pixels[y * w + x];
    return (at(ix, iy) * (1 - ax) + at(ix + 1, iy) * ax) * (1 - ay) + (at(ix, iy + 1) * (1 - ax) + at(ix + 1, iy + 1) * ax) * ay;
  };

  // Resample onto the national grid, every STEP meters, covering the whole map.
  const cols = (GRID_BOUNDS.maxX - GRID_BOUNDS.minX) / STEP + 1;
  const rows = (GRID_BOUNDS.maxY - GRID_BOUNDS.minY) / STEP + 1;
  const grid = new Float32Array(cols * rows);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const { lat, lon } = toLatLon(GRID_BOUNDS.minX + i * STEP, GRID_BOUNDS.minY + j * STEP);
      const [fx, fy] = toPixel(lat, lon);
      grid[j * cols + i] = pixelAt(fx - x0 * 256, fy - y0 * 256);
    }
  }

  const [ox, oy] = ORIGIN_GRID_XY;
  const heightAt = (x, y) => {
    const gx = Math.min(cols - 1.001, Math.max(0, (x + ox - GRID_BOUNDS.minX) / STEP));
    const gy = Math.min(rows - 1.001, Math.max(0, (y + oy - GRID_BOUNDS.minY) / STEP));
    const i = Math.floor(gx);
    const j = Math.floor(gy);
    const ax = gx - i;
    const ay = gy - j;
    const at = (a, b) => grid[b * cols + a];
    return (at(i, j) * (1 - ax) + at(i + 1, j) * ax) * (1 - ay) + (at(i, j + 1) * (1 - ax) + at(i + 1, j + 1) * ax) * ay;
  };
  return { heightAt };
}
