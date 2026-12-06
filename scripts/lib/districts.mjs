// Finds Seoul's 25 districts (구) from the V-World building file, which records
// each building's address. A district's position is the middle of its buildings.
import fs from 'node:fs';
import { VWORLD_BASE } from '../config.mjs';
import { fromGrid } from './geo.mjs';

const ENGLISH = {
  종로구: 'Jongno', 중구: 'Jung', 용산구: 'Yongsan', 성동구: 'Seongdong', 광진구: 'Gwangjin',
  동대문구: 'Dongdaemun', 중랑구: 'Jungnang', 성북구: 'Seongbuk', 강북구: 'Gangbuk', 도봉구: 'Dobong',
  노원구: 'Nowon', 은평구: 'Eunpyeong', 서대문구: 'Seodaemun', 마포구: 'Mapo', 양천구: 'Yangcheon',
  강서구: 'Gangseo', 구로구: 'Guro', 금천구: 'Geumcheon', 영등포구: 'Yeongdeungpo', 동작구: 'Dongjak',
  관악구: 'Gwanak', 서초구: 'Seocho', 강남구: 'Gangnam', 송파구: 'Songpa', 강동구: 'Gangdong',
};
// The 25 districts in Korean alphabetical order. Tiles refer to them by position in this list.
export const GU_NAMES = Object.keys(ENGLISH).sort((a, b) => a.localeCompare(b, 'ko'));
export const GU_ENGLISH = ENGLISH;

const CACHE = new URL('../../data/districts.json', import.meta.url);
const ADDRESS_COLUMN = 'A4'; // 법정동명, e.g. "서울특별시 중구 을지로3가"

// Returns [{ name, nameEn, x, y, buildings }] with x, y in local meters.
// Reading 700,000 addresses takes a few seconds, so the result is kept until the file changes.
export function districts() {
  if (!fs.existsSync(`${VWORLD_BASE}.dbf`)) return [];
  const stat = fs.statSync(`${VWORLD_BASE}.dbf`);
  const stamp = `${stat.size}:${Math.round(stat.mtimeMs)}`;
  if (fs.existsSync(CACHE)) {
    const cached = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
    if (cached.stamp === stamp) return cached.districts;
  }

  const shp = fs.readFileSync(`${VWORLD_BASE}.shp`);
  const shx = fs.readFileSync(`${VWORLD_BASE}.shx`);
  const count = (shx.length - 100) / 8;

  // find the address column in the table
  const fd = fs.openSync(`${VWORLD_BASE}.dbf`, 'r');
  const head = Buffer.alloc(32);
  fs.readSync(fd, head, 0, 32, 0);
  const headerLength = head.readUInt16LE(8);
  const recordLength = head.readUInt16LE(10);
  const fieldBytes = Buffer.alloc(headerLength - 33);
  fs.readSync(fd, fieldBytes, 0, fieldBytes.length, 32);
  let offset = 1;
  let column = null;
  for (let i = 0; i + 32 <= fieldBytes.length && fieldBytes[i] !== 0x0d; i += 32) {
    const name = fieldBytes.subarray(i, i + 11).toString('ascii').replace(/\0.*$/, '');
    if (name === ADDRESS_COLUMN) column = [offset, fieldBytes[i + 16]];
    offset += fieldBytes[i + 16];
  }

  const korean = new TextDecoder('euc-kr');
  const BATCH = 4096; // rows read at a time
  const buffer = Buffer.alloc(recordLength * BATCH);
  const sums = new Map();
  for (let first = 0; first < count; first += BATCH) {
    const rows = Math.min(BATCH, count - first);
    fs.readSync(fd, buffer, 0, rows * recordLength, headerLength + first * recordLength);
    for (let r = 0; r < rows; r++) {
      const start = shx.readInt32BE(100 + (first + r) * 8) * 2 + 8;
      if (shp.readInt32LE(start) !== 5) continue;
      const x = (shp.readDoubleLE(start + 4) + shp.readDoubleLE(start + 20)) / 2;
      const y = (shp.readDoubleLE(start + 12) + shp.readDoubleLE(start + 28)) / 2;
      if (x < 170000 || x > 225000 || y < 530000 || y > 575000) continue; // stray records
      const at = r * recordLength + column[0];
      const address = korean.decode(buffer.subarray(at, at + 40)); // the district is near the start
      const name = address.split(' ')[1];
      if (!ENGLISH[name]) continue;
      if (!sums.has(name)) sums.set(name, { x: 0, y: 0, n: 0 });
      const s = sums.get(name);
      s.x += x;
      s.y += y;
      s.n++;
    }
  }
  fs.closeSync(fd);

  const result = [...sums.entries()]
    .map(([name, s]) => {
      const [x, y] = fromGrid(s.x / s.n, s.y / s.n);
      return { name, nameEn: ENGLISH[name], x: Math.round(x), y: Math.round(y), buildings: s.n };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  fs.writeFileSync(CACHE, JSON.stringify({ stamp, districts: result }));
  return result;
}
