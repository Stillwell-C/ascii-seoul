# ASCII Seoul

An explorable 3D neighborhood of Seoul, drawn entirely in text characters. three.js + Vite.

```
npm install
npm run dev
```

## Controls

- drag: pan · right-drag: rotate · scroll: zoom · arrow keys: pan
- `[` `]`: text size · `c`: color scheme · `r`: see the picture behind the text
- hover a building for its name and height

## Data pipeline

Two steps, kept separate so that building never needs the network:

```
npm run harvest -- --x 192-203 --y 544-555    # download raw data for an area, once
npm run harvest -- --seoul                     # or the whole city (chunks with Seoul buildings only)
npm run tiles                                  # build tiles from everything harvested
```

**Harvest** (`scripts/harvest.mjs`) downloads OpenStreetMap and terrain for an area and keeps them in
`data/raw/`. The area is given in tile numbers (km on the Korean national grid) and rounded out to 4 km
chunks, one download each. Chunks already on disk are skipped, so a failed or interrupted harvest is just
run again. `--force` re-downloads, to pick up map edits. The V-World building file covers all of Seoul and
is kept in `data/raw/vworld/` (path in `scripts/config.mjs`, or `VWORLD_SHP=...`).

**Build** (`scripts/build-tiles.mjs`) turns harvested data into `public/data/tiles/<i>_<j>.bin` (one per
1 km tile) and `public/data/index.json`. It works a chunk at a time and skips any chunk whose inputs are
unchanged: its harvested map data, the V-World file, its terrain images, and the scripts themselves. So
harvesting a new area builds only the new chunks, and changing a rule rebuilds everything. `--force`
rebuilds regardless; `--x`/`--y` limit it to an area; `--osm` uses OSM buildings instead of V-World.
What was built from what is recorded in `data/build-state.json`.

How a tile is put together:

- Buildings come from V-World, with names and some heights borrowed from OSM. Landmarks OSM models in 3D,
  and palaces, gates, shrines and churches, come from OSM instead (`scripts/lib/osm.mjs`).
- Height is the measured height if recorded, else floors × 3.3 m, else a guess from footprint size.
- Roads, water, parks, tunnels and bridges come from OSM.
- Ground heights come from the terrain images (`scripts/lib/terrain.mjs`).

## The app

- `src/tiles.js` loads tiles near the camera and unloads distant ones.
- `src/city.js` builds each tile's meshes.
- `src/ascii.js` draws the city off-screen as data (brightness, surface type), then replaces each
  character-sized cell with a glyph. The character sets are the `RAMPS` table at the top of that file.
- `src/colors.js` holds the building color schemes.
- `src/walk.js` is the street-level mode.

### Raised walkways

The map marks bridges but gives no heights, so `scripts/lib/elevated.mjs` infers them: bridges that touch form
one deck (6 m, or 9 m where the map stacks it above other bridges, as with the Seun Arcade deck), stairs slope
between whatever they join, and short bridges over streams stay flat. The constants are at the top of that file.
In walk mode your height follows the surface under you, so stairs carry you up and you can pass beneath a deck.

## Terrain

The harvest downloads open elevation tiles (no account) and `scripts/lib/terrain.mjs` cleans them:
the source measures rooftops as well as ground, so narrow raised bumps are removed and the result smoothed.
Hills are right; dense tower clusters still read somewhat high. To use a true bare-ground source instead,
replace `loadTerrain` in that file: the rest of the pipeline only calls `heightAt(x, y)`.

Each tile stores a grid of ground heights and a ground height per building. In the app each tile's roads,
parks and water are painted once into a top-down picture that the terrain mesh wears (`bakeLand` in
`src/city.js`), so they follow the slopes.

Building data: 국토교통부 V-World. Map data © OpenStreetMap contributors, ODbL.
