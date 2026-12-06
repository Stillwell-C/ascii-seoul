// Reads the command line shared by the harvest and build scripts:
//   --x 192-203 --y 544-555   a range of tiles, in km on the national grid (inclusive)
//   --seoul                   every chunk that contains Seoul buildings (nothing outside the city)
//   --force                   redo work even if it looks up to date
import { chunksCovering } from './geo.mjs';
import { seoulChunks } from './coverage.mjs';

export function readArgs() {
  const argv = process.argv.slice(2);
  const range = (flag) => {
    const i = argv.indexOf(flag);
    if (i < 0) return null;
    const m = /^(\d+)(?:-(\d+))?$/.exec(argv[i + 1] || '');
    if (!m) throw new Error(`${flag} needs a number or a range like 192-203`);
    return [Number(m[1]), Number(m[2] ?? m[1])];
  };
  const x = range('--x');
  const y = range('--y');
  if ((x && !y) || (y && !x)) throw new Error('Give both --x and --y, or neither.');
  return {
    force: argv.includes('--force'),
    chunks: argv.includes('--seoul') ? seoulChunks() : x ? chunksCovering(x[0], x[1], y[0], y[1]) : null, // null = no area given
  };
}
