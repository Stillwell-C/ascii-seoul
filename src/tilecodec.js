// The compact file format for map tiles, shared by the build script (which writes
// tiles) and the app (which reads them).
//
// A tile is an ordinary object: { key, bounds, terrain, buildings: [...], roads: [...] }.
// As JSON, most of its bytes are numbers written out as text ("6959.7,3502.4,...") and
// the same field names repeated for every building. This format keeps the object's
// shape but moves the bulk into a stream of small whole numbers:
//
//   [4 bytes: header length] [header: JSON text] [stream: bytes]
//
// - A list of numbers (an outline, the terrain grid) becomes the string "~" in the
//   header. In the stream it is stored as whole numbers (meters x 10, say), each one
//   as the difference from an earlier one, so most take a single byte.
// - A list of similar objects (buildings, roads) is stored a field at a time: all the
//   heights, then all the years... Text fields with few distinct values (use,
//   structure) become a list of the values plus one small number per object.
//
// Decoding gives back exactly what was encoded: same numbers, same fields.

const MARK = '~'; // stands in the header for a number list held in the stream
const TABLE = '~t'; // marks a list of objects stored a field at a time
const SCALES = [1, 10, 100, 1000];
const STRIDES = [1, 2, 3]; // plain values, x/y pairs, x/y/z triples
const MIN_LIST = 4; // shorter number lists stay in the header
const MIN_ROWS = 4; // shorter object lists stay in the header

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNumberList = (v) => Array.isArray(v) && v.every((n) => typeof n === 'number' && Number.isFinite(n));

// The smallest scale at which every number is whole and survives the round trip, or 0.
function scaleFor(lists) {
  search: for (const scale of SCALES) {
    for (const list of lists) {
      for (const v of list) {
        const whole = Math.round(v * scale);
        if (whole / scale !== v || Math.abs(whole) > 2 ** 50 || Object.is(v, -0)) continue search;
      }
    }
    return scale;
  }
  return 0;
}

// ---------- writing ----------

class Writer {
  bytes = [];

  // a whole number >= 0, seven bits per byte
  uint(v) {
    while (v > 127) {
      this.bytes.push((v % 128) + 128);
      v = Math.floor(v / 128);
    }
    this.bytes.push(v);
  }

  // any whole number: small ones of either sign stay small
  int(v) {
    this.uint(v < 0 ? -2 * v - 1 : 2 * v);
  }

  // Number lists, each as its length then differences `stride` apart. The differences
  // carry on from one list to the next, since neighbors in a file are often neighbors
  // on the map.
  lists(lists, scale, stride) {
    const prev = new Array(stride).fill(0);
    for (const list of lists) {
      this.uint(list.length);
      list.forEach((v, i) => {
        const whole = Math.round(v * scale);
        this.int(whole - prev[i % stride]);
        prev[i % stride] = whole;
      });
    }
  }

  // Which rows of a table have a value: one bit each.
  presence(values) {
    for (let i = 0; i < values.length; i += 8) {
      let byte = 0;
      for (let k = 0; k < 8 && i + k < values.length; k++) if (values[i + k] !== undefined) byte |= 1 << k;
      this.bytes.push(byte);
    }
  }
}

function bestStride(lists, scale) {
  let best = 1;
  let bestSize = Infinity;
  for (const stride of STRIDES) {
    const trial = new Writer();
    trial.lists(lists, scale, stride);
    if (trial.bytes.length < bestSize) [best, bestSize] = [stride, trial.bytes.length];
  }
  return best;
}

function encodeValue(v, out) {
  if (v === MARK) throw new Error(`tile data may not contain the string "${MARK}"`);
  if (Array.isArray(v)) {
    if (v.length >= MIN_LIST && isNumberList(v)) {
      const scale = scaleFor([v]);
      if (scale) {
        const stride = bestStride([v], scale);
        out.uint(SCALES.indexOf(scale));
        out.uint(stride);
        out.lists([v], scale, stride);
        return MARK;
      }
    }
    if (v.length >= MIN_ROWS && v.every(isPlainObject)) return encodeTable(v, out);
    return v.map((item) => encodeValue(item, out));
  }
  if (isPlainObject(v)) {
    if (TABLE in v) throw new Error(`tile data may not contain the field "${TABLE}"`);
    return Object.fromEntries(Object.entries(v).map(([k, item]) => [k, encodeValue(item, out)]));
  }
  return v;
}

// A list of objects, one field (column) at a time. Each column's header entry says how
// its values are stored; `some` means not every row has the field.
function encodeTable(rows, out) {
  const names = [];
  for (const row of rows) for (const k of Object.keys(row)) if (row[k] !== undefined && !names.includes(k)) names.push(k);
  const cols = {};
  for (const name of names) {
    const values = rows.map((row) => row[name]);
    const present = values.filter((v) => v !== undefined);
    const some = present.length < values.length ? 1 : 0;
    const start = out.bytes.length;
    if (some) out.presence(values);

    if (present.every((v) => typeof v === 'number' && Number.isFinite(v)) && scaleFor([present])) {
      const scale = scaleFor([present]);
      for (const v of present) out.int(Math.round(v * scale));
      cols[name] = ['n', some, scale];
    } else if (present.every((v) => typeof v === 'string')) {
      const words = [...new Set(present)];
      const index = new Map(words.map((w, i) => [w, i]));
      for (const v of present) out.uint(index.get(v));
      cols[name] = ['s', some, words];
    } else if (present.every(isNumberList) && scaleFor(present)) {
      // one number list per row: a road's line
      const scale = scaleFor(present);
      const stride = bestStride(present, scale);
      out.lists(present, scale, stride);
      cols[name] = ['l', some, scale, stride];
    } else if (present.every((v) => Array.isArray(v) && v.every(isNumberList)) && scaleFor(present.flat())) {
      // several number lists per row: a building's outline and the holes in it
      const scale = scaleFor(present.flat());
      const stride = bestStride(present.flat(), scale);
      for (const v of present) out.uint(v.length);
      out.lists(present.flat(), scale, stride);
      cols[name] = ['r', some, scale, stride];
    } else {
      // anything else (a roof's { shape, h }) stays in the header, row by row
      out.bytes.length = start;
      cols[name] = ['j', 0, Object.fromEntries(values.flatMap((v, i) => (v === undefined ? [] : [[i, encodeValue(v, out)]])))];
    }
  }
  return { [TABLE]: rows.length, cols };
}

// tile object -> Uint8Array
export function encodeTile(tile) {
  const out = new Writer();
  const header = new TextEncoder().encode(JSON.stringify(encodeValue(tile, out)));
  const file = new Uint8Array(4 + header.length + out.bytes.length);
  new DataView(file.buffer).setUint32(0, header.length, true);
  file.set(header, 4);
  file.set(out.bytes, 4 + header.length);
  return file;
}

// ---------- reading ----------

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.at = 0;
  }

  uint() {
    let v = 0;
    let unit = 1;
    for (;;) {
      const byte = this.bytes[this.at++];
      if (byte < 128) return v + byte * unit;
      v += (byte - 128) * unit;
      unit *= 128;
    }
  }

  int() {
    const v = this.uint();
    return v % 2 ? -(v + 1) / 2 : v / 2;
  }

  lists(count, scale, stride) {
    const prev = new Array(stride).fill(0);
    const lists = [];
    for (let n = 0; n < count; n++) {
      const length = this.uint();
      const list = new Array(length);
      for (let i = 0; i < length; i++) {
        const whole = prev[i % stride] + this.int();
        prev[i % stride] = whole;
        list[i] = whole / scale;
      }
      lists.push(list);
    }
    return lists;
  }

  // the row numbers that have a value
  presence(rows, some) {
    const present = [];
    if (!some) {
      for (let i = 0; i < rows; i++) present.push(i);
      return present;
    }
    const start = this.at;
    this.at += Math.ceil(rows / 8);
    for (let i = 0; i < rows; i++) if (this.bytes[start + (i >> 3)] & (1 << (i & 7))) present.push(i);
    return present;
  }
}

function decodeValue(v, input) {
  if (v === MARK) {
    const scale = SCALES[input.uint()];
    const stride = input.uint();
    return input.lists(1, scale, stride)[0];
  }
  if (Array.isArray(v)) return v.map((item) => decodeValue(item, input));
  if (isPlainObject(v)) {
    if (TABLE in v) return decodeTable(v, input);
    for (const k of Object.keys(v)) v[k] = decodeValue(v[k], input);
  }
  return v;
}

function decodeTable(table, input) {
  const rows = Array.from({ length: table[TABLE] }, () => ({}));
  for (const [name, [kind, some, a, b]] of Object.entries(table.cols)) {
    if (kind === 'j') {
      for (const [i, v] of Object.entries(a)) rows[i][name] = decodeValue(v, input);
      continue;
    }
    const present = input.presence(rows.length, some);
    if (kind === 'n') for (const i of present) rows[i][name] = input.int() / a;
    else if (kind === 's') for (const i of present) rows[i][name] = a[input.uint()];
    else if (kind === 'l') input.lists(present.length, a, b).forEach((list, n) => (rows[present[n]][name] = list));
    else if (kind === 'r') {
      const counts = present.map(() => input.uint());
      const lists = input.lists(counts.reduce((sum, c) => sum + c, 0), a, b);
      let next = 0;
      present.forEach((i, n) => {
        rows[i][name] = lists.slice(next, next + counts[n]);
        next += counts[n];
      });
    } else throw new Error(`unknown column kind "${kind}" in tile`);
  }
  return rows;
}

// ArrayBuffer or Uint8Array -> tile object
export function decodeTile(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const headerLength = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headerLength)));
  const input = new Reader(bytes.subarray(4 + headerLength));
  const tile = decodeValue(header, input);
  if (input.at !== input.bytes.length) throw new Error('tile file is damaged: its length does not match its contents');
  return tile;
}
