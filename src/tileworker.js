// Runs in the background: downloads a tile's file and works out its triangles, so
// the page keeps drawing smoothly while new parts of the map are prepared.
// tiles.js sends { job, url, firstId }; the answer is the file itself plus the
// triangles (see prepareTile), or { job, error }.
import { decodeTile } from './tilecodec.js';
import { prepareTile, buffersOf } from './tilework.js';

self.onmessage = async ({ data: { job, url, firstId } }) => {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const file = await response.arrayBuffer();
    const prepared = prepareTile(decodeTile(file), firstId);
    // handed over, not copied
    self.postMessage({ job, file, prepared }, [file, ...buffersOf(prepared)]);
  } catch (err) {
    self.postMessage({ job, error: String(err?.message || err) });
  }
};
