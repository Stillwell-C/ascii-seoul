// Reads the city's street-tree spreadsheet (서울시 가로수 위치정보, one row per tree:
// district, street, species, addresses, longitude, latitude) and saves what the map
// needs from it as data/raw/trees.json: each tree's position and species.
//
//   npm run trees                      the .xlsx in data/raw/trees/
//   npm run trees -- path/to/file.xlsx
//
// An .xlsx file is a zip of XML files, read here directly so no extra package is needed.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { TREES_PATH } from './config.mjs';
import { toLocal, r1 } from './lib/geo.mjs';

// rows that aren't trees: a planting pit with nothing in it, a sun shade for hot days
const NOT_A_TREE = /^공분$|그늘막/;

const dir = fileURLToPath(new URL('../data/raw/trees/', import.meta.url));
const file = process.argv[2] || fs.readdirSync(dir).filter((f) => f.endsWith('.xlsx')).map((f) => path.join(dir, f))[0];
if (!file) throw new Error(`No .xlsx file given and none in ${dir}`);

// ---------- the zip ----------

const zip = fs.readFileSync(file);
// the list of files sits at the end of a zip; find where it starts
let end = zip.length - 22;
while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
if (end < 0) throw new Error(`${file} is not a zip (.xlsx) file`);
const entries = new Map();
let at = zip.readUInt32LE(end + 16);
for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
  const nameLength = zip.readUInt16LE(at + 28);
  entries.set(zip.toString('utf8', at + 46, at + 46 + nameLength), {
    method: zip.readUInt16LE(at + 10),
    size: zip.readUInt32LE(at + 20),
    offset: zip.readUInt32LE(at + 42),
  });
  at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
}
const read = (name) => {
  const { method, size, offset } = entries.get(name);
  const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
  const bytes = zip.subarray(start, start + size);
  return (method === 8 ? zlib.inflateRawSync(bytes) : bytes).toString('utf8');
};

// ---------- the spreadsheet ----------

const text = (xml) =>
  xml
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
const textIn = (xml) => [...xml.replace(/<rPh[\s\S]*?<\/rPh>/g, '').matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => text(m[1])).join('');

// Text cells hold a number: a position in this shared list of every distinct text.
const strings = [...read('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textIn(m[1]));

const counts = new Map(); // species -> how many
const found = []; // [x, y, species name]
let pits = 0;
let unusable = 0;
const sheets = [...entries.keys()].filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name));
for (const sheet of sheets) {
  for (const [, row] of read(sheet).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells = {};
    for (const [, column, attrs, inside] of row.matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      if (!inside) continue;
      const value = inside.match(/<v>([^<]*)<\/v>/)?.[1];
      if (/t="s"/.test(attrs)) cells[column] = strings[Number(value)];
      else if (/t="inlineStr"/.test(attrs)) cells[column] = textIn(inside);
      else if (value !== undefined) cells[column] = text(value);
    }
    // columns: A district, B street, C species, D/E addresses, F longitude, G latitude
    const species = (cells.C || '').trim();
    const lon = Number(cells.F);
    const lat = Number(cells.G);
    if (!species || species === '수종') continue; // titles and the header row
    if (NOT_A_TREE.test(species)) {
      pits++;
      continue;
    }
    if (!cells.F || !cells.G || !(lon > 124 && lon < 132 && lat > 33 && lat < 39)) {
      unusable++;
      continue;
    }
    const [x, y] = toLocal(lat, lon);
    found.push([r1(x), r1(y), species]);
    counts.set(species, (counts.get(species) || 0) + 1);
  }
}

// species, commonest first; each tree then just holds its species' position in this list
const species = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
const numberOf = new Map(species.map((name, i) => [name, i]));
fs.writeFileSync(
  TREES_PATH,
  JSON.stringify({
    source: path.basename(file),
    species,
    trees: found.flatMap(([x, y, name]) => [x, y, numberOf.get(name)]), // x, y (meters from the map's origin), species
  }),
);

console.log(`${found.length.toLocaleString()} trees of ${species.length} species from ${sheets.length} sheets of ${path.basename(file)}`);
console.log(`  left out: ${pits.toLocaleString()} empty planting pits and other non-trees, ${unusable} rows without a usable position`);
console.log(`  commonest: ${species.slice(0, 8).map((name) => `${name} ${counts.get(name).toLocaleString()}`).join(', ')}`);
console.log(`Saved ${fileURLToPath(TREES_PATH)}. Run "npm run tiles" to put them on the map.`);
