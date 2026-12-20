// The race menu: pick a circuit, how many computer cars, how good they are and how
// many laps, with a small map of the circuit chosen. Opened with k.

const OPPONENTS = [0, 1, 3, 5, 7];
const DIFFICULTY = [['easy', 0.75], ['normal', 0.9], ['hard', 1]]; // name, the rivals' skill
const LAPS = [1, 2, 3];
const SAVED = 'ascii-seoul.race';
const COLORS = { road: '#56616b', course: '#ff5fa8', start: '#ffd27a' };

export class RaceMenu {
  // element: the menu's box. onStart({ course, rivals, laps, skill }): called when a race is chosen.
  constructor(element, baseUrl, onStart) {
    this.element = element;
    this.baseUrl = baseUrl;
    this.onStart = onStart;
    this.courses = null; // [{ id, name, nameEn, length }], once fetched
    this.loaded = new Map(); // circuit id -> its file
    this.choice = { course: 'jongno', rivals: 7, difficulty: 'normal', laps: 2 };
    try {
      Object.assign(this.choice, JSON.parse(localStorage.getItem(SAVED)) || {});
    } catch {
      // nothing saved, or storage is off
    }

    element.innerHTML =
      '<div class="menu-title">race</div>' +
      '<div class="menu-body"><div class="menu-side"><div class="menu-courses"></div>' +
      '<div class="menu-row" data-row="rivals"><span>opponents</span></div>' +
      '<div class="menu-row" data-row="difficulty"><span>difficulty</span></div>' +
      '<div class="menu-row" data-row="laps"><span>laps</span></div></div>' +
      '<div class="menu-map"><canvas></canvas><div class="menu-streets"></div></div></div>' +
      '<div class="menu-foot"><button data-do="start">start</button><button data-do="close">cancel</button>' +
      '<span class="menu-hint"><kbd>↑</kbd><kbd>↓</kbd> circuit · <kbd>enter</kbd> start · <kbd>esc</kbd> cancel</span></div>';
    this.canvas = element.querySelector('canvas');
    const fill = (row, options) => {
      const box = element.querySelector(`[data-row="${row}"]`);
      for (const [label, value] of options) {
        const button = document.createElement('button');
        button.textContent = label;
        button.dataset.value = value;
        button.addEventListener('click', () => this.set(row, value));
        box.append(button);
      }
    };
    fill('rivals', OPPONENTS.map((n) => [n || 'none', n]));
    fill('difficulty', DIFFICULTY.map(([name]) => [name, name]));
    fill('laps', LAPS.map((n) => [n, n]));
    element.querySelector('[data-do="start"]').addEventListener('click', () => this.start());
    element.querySelector('[data-do="close"]').addEventListener('click', () => this.close());
  }

  get isOpen() {
    return !this.element.hidden;
  }

  async open() {
    this.element.hidden = false;
    if (!this.courses) {
      this.courses = await (await fetch(`${this.baseUrl}data/courses/index.json`)).json();
      const box = this.element.querySelector('.menu-courses');
      for (const course of this.courses) {
        const button = document.createElement('button');
        button.dataset.value = course.id;
        button.innerHTML = `<b>${course.nameEn}</b><span>${course.name} · ${(course.length / 1000).toFixed(1)} km</span>`;
        button.addEventListener('click', () => this.set('course', course.id));
        box.append(button);
      }
      if (!this.courses.some((c) => c.id === this.choice.course)) this.choice.course = this.courses[0].id;
    }
    this.show();
  }

  close() {
    this.element.hidden = true;
  }

  set(what, value) {
    this.choice[what] = what === 'rivals' || what === 'laps' ? Number(value) : value;
    try {
      localStorage.setItem(SAVED, JSON.stringify(this.choice));
    } catch {
      // storage is off: the choice just isn't remembered
    }
    this.show();
    this.element.querySelector('.menu-courses .on')?.scrollIntoView({ block: 'nearest' });
  }

  start() {
    if (!this.courses) return;
    this.close();
    const { course, rivals, difficulty, laps } = this.choice;
    this.onStart({ course, rivals, laps, skill: (DIFFICULTY.find(([name]) => name === difficulty) || DIFFICULTY[1])[1] });
  }

  // Keys while the menu is open. Returns true if the key was the menu's.
  key(e) {
    if (e.key === 'Enter') this.start();
    else if (e.key === 'Escape' || e.key === 'k') this.close();
    else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && this.courses) {
      const at = this.courses.findIndex((c) => c.id === this.choice.course);
      const count = this.courses.length;
      this.set('course', this.courses[(at + (e.key === 'ArrowDown' ? 1 : count - 1)) % count].id);
    } else return false;
    e.preventDefault();
    return true;
  }

  // Marks what is chosen, and draws the chosen circuit.
  async show() {
    const { choice, element } = this;
    for (const [selector, value] of [['.menu-courses', choice.course], ['[data-row="rivals"]', choice.rivals], ['[data-row="difficulty"]', choice.difficulty], ['[data-row="laps"]', choice.laps]]) {
      for (const button of element.querySelectorAll(`${selector} button`)) button.classList.toggle('on', button.dataset.value === String(value));
    }
    // with nobody to race it is a time trial: no set number of laps
    element.querySelector('[data-row="laps"]').classList.toggle('off', choice.rivals === 0);
    element.querySelector('[data-row="difficulty"]').classList.toggle('off', choice.rivals === 0);
    element.querySelector('[data-do="start"]').textContent = choice.rivals ? 'start race' : 'start time trial';

    const id = choice.course;
    if (!this.loaded.has(id)) this.loaded.set(id, await (await fetch(`${this.baseUrl}data/courses/${id}.json`)).json());
    if (this.choice.course !== id) return; // moved on while that was loading
    this.draw(this.loaded.get(id));
  }

  // The small map: the main roads round the circuit, the circuit, and the start line
  // with an arrow for which way round it goes. North is up.
  draw(course) {
    this.element.querySelector('.menu-streets').textContent = course.streets.join(' → ');
    const canvas = this.canvas;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = canvas.clientWidth || 260;
    canvas.width = canvas.height = size * dpr;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < course.line.length; i += 2) {
      box[0] = Math.min(box[0], course.line[i]);
      box[1] = Math.min(box[1], course.line[i + 1]);
      box[2] = Math.max(box[2], course.line[i]);
      box[3] = Math.max(box[3], course.line[i + 1]);
    }
    const span = Math.max(box[2] - box[0], box[3] - box[1]) * 1.35;
    const scale = canvas.width / span;
    const [midX, midY] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    const px = (x) => canvas.width / 2 + (x - midX) * scale;
    const py = (y) => canvas.height / 2 - (y - midY) * scale;
    const path = (flat) => {
      ctx.beginPath();
      for (let i = 0; i < flat.length; i += 2) ctx[i ? 'lineTo' : 'moveTo'](px(flat[i]), py(flat[i + 1]));
    };
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.strokeStyle = COLORS.road;
    ctx.lineWidth = dpr;
    for (const road of course.map || []) {
      path(road);
      ctx.stroke();
    }
    ctx.strokeStyle = COLORS.course;
    ctx.lineWidth = 3 * dpr;
    path(course.line);
    ctx.stroke();

    const start = course.checkpoints[0];
    ctx.save();
    ctx.translate(px(start.x), py(start.y));
    ctx.rotate(Math.atan2(start.dx, start.dy)); // 0 = north, clockwise
    const a = 7 * dpr;
    ctx.beginPath();
    ctx.moveTo(0, -a * 1.5);
    ctx.lineTo(a, a);
    ctx.lineTo(0, a * 0.45);
    ctx.lineTo(-a, a);
    ctx.closePath();
    ctx.fillStyle = COLORS.start;
    ctx.fill();
    ctx.restore();
  }
}
