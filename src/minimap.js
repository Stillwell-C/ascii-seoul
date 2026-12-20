// A small map in the corner while walking: the roads, water and parks around you,
// north at the top, with an arrow for where you stand and which way you face.
// It is drawn from the tiles already loaded, a few times a second, on an ordinary
// 2D canvas, so it costs next to nothing.

const FULL_SIZE = 168; // pixels across (CSS pixels)
const RADIUS = 160; // meters from you to the edge of the map
// on phones: smaller, and round (the rounding is done in style.css)
const SMALL_SIZE = 104;
const SMALL_RADIUS = 120;
const INTERVAL = 0.12; // seconds between redraws

const COLORS = { ground: '#0a0e13', water: '#1f5f9c', green: '#17472a', minor: '#56616b', major: '#c4c9c2', you: '#ffd27a', course: '#ff5fa8', target: '#ffb733', other: '#ff5a4a' };

export class Minimap {
  constructor(canvas, tiles, small = false) {
    this.canvas = canvas;
    this.tiles = tiles;
    this.last = -1;
    this.course = null; // a race circuit to draw: { line: [x, y, ...] } (see race.js)
    this.target = null; // the next checkpoint: { x, y }
    this.others = null; // other cars in a race: [{ x, y }]
    const SIZE = small ? SMALL_SIZE : FULL_SIZE;
    this.radius = small ? SMALL_RADIUS : RADIUS;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = canvas.height = SIZE * dpr;
    canvas.style.width = canvas.style.height = `${SIZE}px`;
    this.ctx = canvas.getContext('2d');
    this.scale = (SIZE * dpr) / (this.radius * 2); // canvas pixels per meter
  }

  // x, z: where you are in the world; dirX, dirZ: the way you face; time in seconds
  update(x, z, dirX, dirZ, time) {
    if (time - this.last < INTERVAL) return;
    this.last = time;
    const { ctx, scale, radius: RADIUS } = this;
    const size = this.canvas.width;
    const y = -z; // map north
    // map meters -> canvas pixels, with you in the middle and north up
    const px = (mx) => size / 2 + (mx - x) * scale;
    const py = (my) => size / 2 - (my - y) * scale;
    const path = (flat, close) => {
      ctx.beginPath();
      for (let i = 0; i < flat.length; i += 2) ctx[i ? 'lineTo' : 'moveTo'](px(flat[i]), py(flat[i + 1]));
      if (close) ctx.closePath();
    };

    ctx.fillStyle = COLORS.ground;
    ctx.fillRect(0, 0, size, size);
    ctx.lineCap = ctx.lineJoin = 'round';

    // the tiles that reach into the map
    const near = this.tiles.ready.filter((t) => t.bounds.minX < x + RADIUS && t.bounds.maxX > x - RADIUS && t.bounds.minY < y + RADIUS && t.bounds.maxY > y - RADIUS);
    const each = (list, draw) => {
      for (const tile of near) for (const item of tile.data[list] || []) draw(item);
    };
    // only what comes near the map is worth drawing: tested by its first point and its length
    const inReach = (pts) => Math.abs(pts[0] - x) < RADIUS + 400 && Math.abs(pts[1] - y) < RADIUS + 400;

    ctx.fillStyle = COLORS.green;
    each('green', (ring) => { path(ring, true); ctx.fill(); });
    ctx.fillStyle = COLORS.water;
    each('waterPolys', (ring) => { path(ring, true); ctx.fill(); });
    ctx.fillStyle = COLORS.green;
    each('islands', (ring) => { path(ring, true); ctx.fill(); });
    ctx.strokeStyle = COLORS.water;
    each('waterLines', (line) => {
      ctx.lineWidth = Math.max(1, line.w * scale);
      path(line.pts);
      ctx.stroke();
    });

    // minor roads first, so the main roads lie on top (tiles keep them in that order)
    each('roads', (road) => {
      if (!inReach(road.pts)) return;
      ctx.strokeStyle = road.s >= 0.6 ? COLORS.major : COLORS.minor;
      ctx.globalAlpha = road.tunnel ? 0.35 : 1;
      ctx.lineWidth = Math.max(1, road.w * scale);
      path(road.pts);
      ctx.stroke();
    });
    ctx.globalAlpha = 1;

    // the race circuit, and a dot on the next checkpoint
    if (this.course) {
      ctx.strokeStyle = COLORS.course;
      ctx.lineWidth = Math.max(2, size * 0.02);
      ctx.globalAlpha = 0.9;
      path(this.course.line);
      ctx.stroke();
      ctx.globalAlpha = 1;
      if (this.target) {
        // kept on the map's edge when it is further off than the map shows
        const [dx, dy] = [this.target.x - x, this.target.y - y];
        const far = Math.max(1, Math.hypot(dx, dy) / (RADIUS * 0.92));
        ctx.beginPath();
        ctx.arc(px(x + dx / far), py(y + dy / far), size * 0.035, 0, Math.PI * 2);
        ctx.fillStyle = COLORS.target;
        ctx.fill();
        ctx.strokeStyle = COLORS.ground;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // the other cars in a race
    for (const other of this.others || []) {
      ctx.beginPath();
      ctx.arc(px(other.x), py(other.y), size * 0.028, 0, Math.PI * 2);
      ctx.fillStyle = COLORS.other;
      ctx.fill();
    }

    // you: an arrow pointing the way you face
    const turn = Math.atan2(dirX, -dirZ); // 0 = north, clockwise
    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.rotate(turn);
    const a = size * 0.045;
    ctx.beginPath();
    ctx.moveTo(0, -a * 1.5);
    ctx.lineTo(a, a);
    ctx.lineTo(0, a * 0.45);
    ctx.lineTo(-a, a);
    ctx.closePath();
    ctx.fillStyle = COLORS.you;
    ctx.fill();
    ctx.restore();

    // N at the top
    ctx.fillStyle = '#9fb4c4';
    ctx.font = `${Math.round(size * 0.07)}px monospace`;
    ctx.textAlign = 'center';
    ctx.fillText('N', size / 2, size * 0.1);
  }
}
