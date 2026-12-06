// Settings for the data pipeline.
//
// The city is cut into square tiles on the Korean national grid (EPSG:5186).
// A tile is named by its south-west corner in kilometers: tile 198_551 covers
// grid x 198000–199000, y 551000–552000.
//
// Raw data is harvested and built in chunks of CHUNK_KM × CHUNK_KM tiles.
// A chunk is named the same way, by its south-west tile: chunk 196_548 holds
// tiles 196–199 × 548–551.
//
//   npm run harvest -- --x 192-203 --y 544-555    download raw data for an area (once)
//   npm run tiles                                  build tiles from everything harvested
import { fileURLToPath } from 'node:url';

export const TILE_SIZE = 1000; // meters
export const CHUNK_KM = 4;

export const TITLE = '서울';

// World coordinates in the app are meters east/north of this grid point (Euljiro).
export const ORIGIN_GRID = [199000, 551500];

// The V-World building file (GIS건물통합정보, all of Seoul), without the .shp/.dbf extension.
// Override with:  VWORLD_SHP=/path/to/AL_D010_11_xxxxxxxx npm run tiles
export const VWORLD_BASE =
  process.env.VWORLD_SHP || fileURLToPath(new URL('../data/raw/vworld/AL_D010_11_20261109', import.meta.url));

export const OSM_DIR = new URL('../data/raw/osm/', import.meta.url); // one file per chunk
export const SITES_PATH = new URL('../data/raw/sites.json', import.meta.url); // palace and temple grounds, whole city
export const GREEN_PATH = new URL('../data/raw/green.json', import.meta.url); // large woods and parks, whole city
export const TUNNELS_PATH = new URL('../data/raw/tunnels.json', import.meta.url); // road tunnels, whole city
export const TREES_PATH = new URL('../data/raw/trees.json', import.meta.url); // street trees, whole city (see import-trees.mjs)
// Ground heights for Seoul cut from the national 90 m elevation model (한반도90m_GRS80), as a text grid.
// Made with:  gdal_translate -of AAIGrid -projwin 174000 570000 222000 534000 한반도90m_GRS80.img seoul-90m.asc
export const DEM_PATH = new URL('../data/raw/dem/seoul-90m.asc', import.meta.url);
export const BOUNDARIES_PATH = new URL('../data/raw/boundaries.json', import.meta.url); // district (구) outlines
export const STATE_PATH = new URL('../data/build-state.json', import.meta.url); // what has been built from what
export const OUT_DIR = new URL('../public/data/', import.meta.url);
