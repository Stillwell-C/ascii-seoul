// Reads buildings from the V-World "GIS건물통합정보" shapefile (AL_D010_*).
// The file covers all of Seoul (about 1.4 GB), so only records inside the configured tiles are read.
//
// A shapefile is three files: .shp (shapes), .shx (where each shape starts)
// and .dbf (a table with one row of attributes per shape).
import fs from 'node:fs';
import {
  fromGrid, GRID_BOUNDS, cleanRing, signedArea, orient, centroid, pointInRing, inBounds,
  flat, r1, FLOOR_M, estimateHeight,
} from './geo.mjs';

// Column names in this dataset are just A0..A28. The ones used here:
const COL = {
  address: 'A4', // 법정동명, e.g. "서울특별시 중구 을지로3가"
  use: 'A9', // 건축물용도명  (what the building is used for)
  structure: 'A11', // 건축물구조명
  approved: 'A13', // 사용승인일자  (date approved for use, YYYY-MM-DD)
  height: 'A16', // 높이 (m)
  name: 'A24', // 건물명
  floors: 'A26', // 지상층수  (floors above ground)
  basements: 'A27', // 지하층수
};

function openTable(path) {
  const fd = fs.openSync(path, 'r');
  const head = Buffer.alloc(32);
  fs.readSync(fd, head, 0, 32, 0);
  const headerLength = head.readUInt16LE(8);
  const recordLength = head.readUInt16LE(10);
  const fieldBytes = Buffer.alloc(headerLength - 33);
  fs.readSync(fd, fieldBytes, 0, fieldBytes.length, 32);
  const fields = {};
  let offset = 1; // each row starts with a 1-byte "deleted" flag
  for (let i = 0; i + 32 <= fieldBytes.length && fieldBytes[i] !== 0x0d; i += 32) {
    const name = fieldBytes.subarray(i, i + 11).toString('ascii').replace(/\0.*$/, '');
    const length = fieldBytes[i + 16];
    fields[name] = [offset, length];
    offset += length;
  }
  const korean = new TextDecoder('euc-kr');
  const row = Buffer.alloc(recordLength);
  return {
    // Returns the requested columns of one row as trimmed strings.
    read(index, columns) {
      fs.readSync(fd, row, 0, recordLength, headerLength + index * recordLength);
      const out = {};
      for (const [key, column] of Object.entries(columns)) {
        const [start, length] = fields[column];
        out[key] = korean.decode(row.subarray(start, start + length)).replace(/\0/g, '').trim();
      }
      return out;
    },
    close: () => fs.closeSync(fd),
  };
}

const HOME_FLOOR_M = 2.9; // housing has lower ceilings than offices and shops

// Whether a recorded height can be believed. The file has typos (a 10-floor building
// recorded as 351 m instead of 35.1), so a height is checked against the floor count:
// with 3 or more floors, each floor should come to between 2.2 and 7 m.
function plausible(height, floors) {
  if (!(height >= 2 && height < 700)) return false;
  if (floors >= 3) return height / floors >= 2.2 && height / floors <= 7;
  if (floors >= 1) return height <= 40; // one or two floors can be a tall hall, but not a tower
  return true;
}

// Splits one shape record into polygons: [{ outer, holes }].
// In shapefiles, clockwise rings are outlines and counter-clockwise rings are holes.
function polygonsOf(shp, start) {
  const numParts = shp.readInt32LE(start + 36);
  const numPoints = shp.readInt32LE(start + 40);
  const partsAt = start + 44;
  const pointsAt = partsAt + numParts * 4;
  const outers = [];
  const holes = [];
  for (let p = 0; p < numParts; p++) {
    const from = shp.readInt32LE(partsAt + p * 4);
    const to = p + 1 < numParts ? shp.readInt32LE(partsAt + (p + 1) * 4) : numPoints;
    const points = [];
    for (let i = from; i < to; i++) {
      points.push(fromGrid(shp.readDoubleLE(pointsAt + i * 16), shp.readDoubleLE(pointsAt + i * 16 + 8)));
    }
    const ring = cleanRing(points);
    if (ring.length < 3) continue;
    (signedArea(ring) < 0 || numParts === 1 ? outers : holes).push(ring);
  }
  const polys = outers.map((o) => ({ outer: orient(o, true), holes: [] }));
  for (const hole of holes) {
    const host = polys.find((p) => pointInRing(centroid(hole), p.outer));
    if (host) host.holes.push(orient(hole, false));
  }
  return polys;
}

// hints: named/measured buildings from OSM (see osmBuildingHints), used to fill in
// names, and heights where this file has only a floor count or nothing.
export function vworldBuildings(base, hints = []) {
  const shp = fs.readFileSync(`${base}.shp`);
  const shx = fs.readFileSync(`${base}.shx`);
  const table = openTable(`${base}.dbf`);
  const count = (shx.length - 100) / 8;

  const buildings = [];
  const stats = { height: 0, levels: 0, estimate: 0 };
  const G = GRID_BOUNDS;

  for (let i = 0; i < count; i++) {
    const start = shx.readInt32BE(100 + i * 8) * 2 + 8; // skip the 8-byte record header
    if (shp.readInt32LE(start) !== 5) continue; // 5 = polygon
    // Quick reject using the shape's bounding box, before reading any points.
    const cx = (shp.readDoubleLE(start + 4) + shp.readDoubleLE(start + 20)) / 2;
    const cy = (shp.readDoubleLE(start + 12) + shp.readDoubleLE(start + 28)) / 2;
    if (cx < G.minX || cx > G.maxX || cy < G.minY || cy > G.maxY) continue;

    const polys = polygonsOf(shp, start);
    if (!polys.length) continue;
    const row = table.read(i, COL);
    const height = parseFloat(row.height);
    const floors = parseInt(row.floors, 10);
    const year = parseInt(row.approved.slice(0, 4), 10);

    polys.forEach((poly, part) => {
      if (!inBounds(centroid(poly.outer))) return;
      const area = Math.abs(signedArea(poly.outer));
      if (area < 4) return;
      const out = { id: i * 10 + part, h: 0, src: 'estimate', rings: [flat(poly.outer), ...poly.holes.map(flat)] };
      if (plausible(height, floors)) [out.h, out.src] = [height, 'height'];
      else if (floors > 0) [out.h, out.src] = [floors * (/주택/.test(row.use) ? HOME_FLOOR_M : FLOOR_M), 'levels'];
      else out.h = estimateHeight(area, i);
      if (floors > 0) out.floors = floors;
      const basements = parseInt(row.basements, 10);
      if (basements > 0) out.basements = basements;
      if (row.use) out.use = row.use;
      if (row.structure) out.structure = row.structure;
      if (year > 1800 && year < 2100) out.year = year;
      if (row.name.length > 1) out.name = row.name;
      out._outer = poly.outer; // kept only for matching below
      out._area = area;
      out._c = centroid(poly.outer); // decides which tile the building goes in
      out._gu = row.address.split(' ')[1] || ''; // the district, for the "you are in" label
      const xs = poly.outer.map((p) => p[0]);
      const ys = poly.outer.map((p) => p[1]);
      out._box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      buildings.push(out);
    });
  }
  table.close();

  // Borrow names and landmark heights from OSM, matched by location.
  let named = 0;
  let heightsBorrowed = 0;
  for (const hint of hints) {
    const [hx, hy] = hint.at;
    const b = buildings.find(
      (x) => !x._hinted && hx >= x._box[0] && hx <= x._box[2] && hy >= x._box[1] && hy <= x._box[3] && pointInRing(hint.at, x._outer),
    );
    if (!b) continue;
    // Only trust the match if the two footprints are a similar size; this skips
    // things like a cafe mapped inside a tower lending the tower its name.
    const ratio = hint.area / b._area;
    if (ratio < 0.4 || ratio > 2.5) continue;
    b._hinted = true;
    if (hint.tower && !(b.floors >= 3)) b.use = 'landmark tower'; // not when the footprint is really an occupied building
    if (hint.name) {
      b.name = hint.name;
      if (hint.nameEn) b.nameEn = hint.nameEn;
      named++;
    }
    if (hint.height > 0 && b.src !== 'height') {
      [b.h, b.src] = [hint.height, 'height'];
      if (hint.roof) b.roof = hint.roof;
      heightsBorrowed++;
    }
  }

  for (const b of buildings) {
    delete b._outer;
    delete b._area;
    delete b._box;
    delete b._hinted;
    b.h = r1(b.h);
    stats[b.src]++;
  }
  return { buildings, stats, named, heightsBorrowed };
}
