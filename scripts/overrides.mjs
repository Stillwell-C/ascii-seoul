// Hand corrections to the source data. Add to these lists when something in the
// map is plainly wrong and no general rule would catch it.

// Buildings to leave out, by the id shown in the tile data (for V-World buildings
// this is the record's position in the file × 10, so it is tied to that file version).
export const REMOVED_BUILDINGS = new Set([
  343540, // unlabelled 554 m² footprint across the Namsan tunnel 1 approach road by 서울특별시중부공원여가센터
  //         (the toll-gate canopy; with no height on record it was drawn as a 20 m block in the road)
]);

// Statues to add. The map data records these as a single point at best, so the
// figure itself is built by scripts/lib/statue.mjs. Positions and facings are as
// recorded in OSM; facing is a compass bearing. Sizes are the real ones, in meters.
const STONE = [0.93, 0.92, 0.86];
const BRONZE = [0.86, 0.66, 0.36];
const GOLD = [1.0, 0.84, 0.38];
export const STATUES = [
  {
    name: '봉은사 미륵대불',
    nameEn: 'Bongeunsa Maitreya Buddha',
    lat: 37.515501,
    lon: 127.056191,
    facing: 130,
    pose: 'standing',
    figure: 19.4,
    pedestal: 3.6,
    pedestalWidth: 11,
    top: 'hat',
    color: STONE,
  },
  {
    name: '이순신장군 동상',
    nameEn: 'Admiral Yi Sun-sin',
    lat: 37.570968,
    lon: 126.976951,
    facing: 180,
    pose: 'standing',
    figure: 6.5,
    pedestal: 10.5,
    pedestalWidth: 4.4,
    top: 'point',
    color: BRONZE,
  },
  {
    name: '세종대왕 동상',
    nameEn: 'King Sejong the Great',
    lat: 37.572885,
    lon: 126.976913,
    facing: 180,
    pose: 'seated',
    figure: 6.2,
    pedestal: 4.2,
    pedestalWidth: 7,
    top: 'point',
    color: GOLD,
  },
];
