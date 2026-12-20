import * as THREE from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { Tiles } from './tiles.js';
import { AsciiPass, makeSceneMaterial } from './ascii.js';
import { SCHEMES, buildingColor } from './colors.js';
import { Walker } from './walk.js';
import { setupTouch } from './touch.js';
import { loadOverview } from './overview.js';
import './style.css';
import { TREE_KEY } from './trees.js';
import { RaceMenu } from './racemenu.js';
import { Minimap } from './minimap.js';
import { Moon } from './moon.js';
import { Car, MODELS } from './car.js';
import { TimeTrial } from './race.js';

const $ = (id) => document.getElementById(id);
const canvas = $('view');

// Phones and tablets get on-screen buttons, a joystick, and lighter settings.
// (Judged by the main pointing device, so a laptop with a touchscreen still counts as a desktop.)
const touch = window.matchMedia('(pointer: coarse)').matches;
document.body.classList.toggle('touch', touch);
// phones, and narrow windows: a smaller panel and a small round minimap (see style.css)
const compact = touch || window.innerWidth <= 640;
document.body.classList.toggle('compact', compact);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, touch ? 1.5 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x000000, 1); // all zeros = "nothing here" for the ASCII pass

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 5, 16000);
camera.position.set(520, 960, 1430);

const controls = new MapControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 40;
controls.maxDistance = 46000; // far enough to see the whole city; past DETAIL_LIMIT the overview takes over
controls.maxPolarAngle = 1.5; // stop just above the ground
controls.autoRotate = true; // slow orbit until the first interaction
controls.autoRotateSpeed = 0.35;
controls.listenToKeyEvents(window); // arrow keys pan

const ascii = new AsciiPass(renderer);

// ---------- load the city, one tile at a time ----------

// index.json lists the tiles; each tile's own file is fetched when the view gets near it.
const index = await (await fetch(`${import.meta.env.BASE_URL}data/index.json`)).json();

const material = makeSceneMaterial();

const walker = new Walker(camera, canvas, index.bounds);

const tiles = new Tiles({
  index,
  baseUrl: import.meta.env.BASE_URL,
  renderer,
  scene,
  material,
  maxKept: touch ? 20 : 48, // phones have less memory to hold tiles in
  onLoad(tile) {
    walker.addTile(tile.data, tile.city.heightAt);
    paintTiles([tile]);
    $('loading')?.remove();
    updateStats();
  },
  onUnload(tile) {
    walker.removeTile(tile.key);
    if (tiles.tileOf(hovered) === tile) setHovered(-1);
    updateStats();
  },
});

const minimap = new Minimap($('minimap'), tiles, compact);
// the moon, where it really is over Seoul right now, when it is up
const moon = new Moon();
scene.add(moon.mesh);
// Plain walls and plain windows, for comparison or for a screen too small for the
// full textures: add ?simple to the address.
material.uniforms.uSimple.value = location.search.includes('simple') ? 1 : 0;
// The neon look for walls, signs and windows. On by default; n still switches it off and on,
// but it is not listed in the on-screen help for now.
let neon = true;
material.uniforms.uRetro.value = 1;
const minimapFacing = new THREE.Vector3();

// the car, for driving the streets (v, when at street level)
// (your car is a different model each visit)
const car = new Car(camera, walker, scene, material.uniforms.uSun, { model: Number(new URLSearchParams(location.search).get('car') ?? Math.floor(Math.random() * MODELS.length)) }); // ?car=0…3 picks one
let driving = false;
// a timed lap of a marked circuit (l)
const raceMenu = new RaceMenu($('race-menu'), import.meta.env.BASE_URL, (chosen) => startRace(chosen));
const race = new TimeTrial({ car, walker, scene, minimap, element: $('race'), baseUrl: import.meta.env.BASE_URL, scene, sun: material.uniforms.uSun, cell: material.uniforms.uCellPx });

// How far the camera can see, in meters. Things fade out toward this distance,
// and tiles are loaded out to it. Zoomed out, you see further.
function viewRange() {
  const range = mode === 'walk' ? 2400 : Math.min(DETAIL_LIMIT, camera.position.distanceTo(controls.target)) * 1.35 + 800;
  return touch ? range * 0.7 : range; // phones hold fewer tiles in memory
}

$('title').textContent = `SEOUL / ${index.title}`;

let gridText = ''; // character grid size, set by updateGrid
function updateStats() {
  const h = index.heights;
  $('stats').textContent =
    `${index.buildings.toLocaleString()} buildings · ` +
    `${Math.round(((h.height + h.levels) / index.buildings) * 100)}% real heights · ` +
    (index.trees ? `${index.trees.toLocaleString()} street trees · ` : '') +
    `${tiles.ready.length}/${index.tiles.length} tiles` +
    (gridText ? ` · ${gridText}` : '');
}

// ---------- two modes: map (fly above) and walk (street level) ----------

const HELP = {
  map:
    '<kbd>drag</kbd> pan · <kbd>right-drag</kbd> rotate · <kbd>scroll</kbd> zoom (all the way out for the whole city)\n' +
    '<kbd>double-click</kbd> or <kbd>f</kbd> walk the streets · <kbd>v</kbd> drive · <kbd>k</kbd> race\n' +
    '<kbd>[</kbd> <kbd>]</kbd> text size · <kbd>c</kbd> colors · <kbd>i</kbd> info · <kbd>r</kbd> raw view',
  walk:
    '<kbd>mouse</kbd> look · <kbd>W A S D</kbd> move · <kbd>shift</kbd> run · <kbd>v</kbd> drive\n' +
    '<kbd>esc</kbd> or <kbd>f</kbd> back to the map · <kbd>t</kbd> textures on/off · <kbd>g</kbd> trees on/off · <kbd>m</kbd> minimap\n' +
    '<kbd>[</kbd> <kbd>]</kbd> text size · <kbd>c</kbd> colors · <kbd>i</kbd> info · <kbd>r</kbd> raw view',
  drive:
    '<kbd>W</kbd> go · <kbd>S</kbd> brake, reverse · <kbd>A D</kbd> steer · <kbd>space</kbd> handbrake\n' +
    '<kbd>k</kbd> race menu · <kbd>v</kbd> get out · <kbd>esc</kbd> or <kbd>f</kbd> back to the map · <kbd>t</kbd> textures · <kbd>g</kbd> trees · <kbd>m</kbd> minimap\n' +
    '<kbd>[</kbd> <kbd>]</kbd> text size · <kbd>c</kbd> colors · <kbd>i</kbd> info · <kbd>r</kbd> raw view',
};

let mode = 'map';
// Each mode keeps its own text size: chunky from above, fine at street level.
const fontSize = touch ? { map: 9, walk: 5 } : { map: 12, walk: 6 };
ascii.setFontSize(fontSize.map);
let facades = true; // wall textures and windows, shown on foot only (t toggles)
let trees = true; // street trees, shown on foot only (g toggles)
let minimapOn = true; // the small map in the corner, on foot only (m toggles)
let savedView = null;
$('help').innerHTML = HELP.map;

// Where a ray from the camera through a screen point meets the ground.
function groundPoint(screen) {
  raycaster.setFromCamera(screen, camera);
  raycaster.far = Infinity;
  const hit = raycaster.intersectObjects(tiles.terrainMeshes, false)[0];
  // A raised road in the way comes first: step down the line of sight to the ground, and
  // stop where it passes through a deck.
  const { origin, direction } = raycaster.ray;
  const far = hit ? hit.distance : 3000;
  const spot = new THREE.Vector3();
  for (let d = Math.max(0, far - 1500); d < far; d += 0.5) {
    spot.copy(origin).addScaledVector(direction, d);
    const deck = walker.viaductNear(spot.x, -spot.z, spot.y, 0.6);
    if (deck) return spot.setY(deck.h);
  }
  return hit ? hit.point : controls.target.clone();
}

function enterWalk(point) {
  if (mode === 'walk') return;
  if (overviewOn) {
    // from the overview, "go here" means zoom in to that spot first
    const spot = point === controls.target ? point : overviewPoint(pointer);
    flyTo(spot.x, spot.z);
    return;
  }
  mode = 'walk';
  showWalkExtras();
  savedView = { position: camera.position.clone(), target: controls.target.clone() };
  // keep facing the way the map camera was facing
  const facing = camera.getWorldDirection(new THREE.Vector3());
  controls.enabled = false;
  controls.autoRotate = false;
  camera.fov = 70;
  camera.near = 0.3;
  camera.far = 4000;
  camera.updateProjectionMatrix();
  walker.enter(point.x, point.z, facing.x, facing.z, !touch, point.y);
  ascii.setFontSize(fontSize.walk);
  ascii.material.uniforms.uFill.value = 0.4; // tint behind the text, so surfaces read as solid
  material.uniforms.uDetail.value = facades ? 1 : 0;
  updateGrid();
  $('help').innerHTML = HELP.walk;
  $('crosshair').hidden = false;
  updateButtons();
}

// Get in the car, which appears where you stand, pointing the way you are looking.
function startDriving() {
  if (mode !== 'walk' || driving) return;
  driving = true;
  const facing = camera.getWorldDirection(new THREE.Vector3());
  car.enter(camera.position.x, camera.position.z, facing.x, facing.z, walker.feet);
  setHovered(-1);
  $('help').innerHTML = HELP.drive;
  $('crosshair').hidden = true;
  $('speed').hidden = false;
  updateButtons();
}

// Get out, and stand beside the car. It stays parked there until you leave the street.
// leaving: going back to the map, so there is no need to be stood anywhere
function stopDriving(leaving = false) {
  if (!driving) return;
  race.stop();
  driving = false;
  car.exit();
  walker.inTunnel = false;
  walker.raised = false;
  camera.fov = 70;
  camera.updateProjectionMatrix();
  const ahead = { x: Math.cos(car.heading), z: -Math.sin(car.heading) };
  // on the driver's side (the left), looking the way the car points
  if (!leaving) walker.enter(car.worldX + ahead.z * 1.7, car.worldZ - ahead.x * 1.7, ahead.x, ahead.z, !touch && !walker.look.isLocked, car.height);
  $('speed').hidden = true;
  if (mode === 'walk') {
    $('help').innerHTML = HELP.walk;
    $('crosshair').hidden = false;
  }
  updateButtons();
}

// A time trial or a race: takes you to the circuit's start line, in the car.
// course: which circuit. rivals: how many computer cars to race (0: a time trial).
// laps: how long the race is. skill: how good the computer cars are, about 0.6 to 1.
async function startRace({ course, rivals, laps, skill }) {
  const start = await race.load(course);
  if (mode === 'map') {
    if (overviewOn) setOverview(false);
    enterWalk(new THREE.Vector3(start.x, 0, start.z));
  }
  startDriving();
  if (!driving) return;
  race.start({ rivals, laps, skill });
  updateButtons();
}

function exitWalk() {
  if (mode === 'map') return;
  stopDriving(true);
  car.hide();
  mode = 'map';
  walker.exit();
  camera.fov = 42;
  camera.near = 5;
  camera.far = 16000;
  camera.updateProjectionMatrix();
  camera.position.copy(savedView.position);
  controls.target.copy(savedView.target);
  controls.enabled = true;
  controls.update();
  tiles.trim(); // walking loads far more tiles than the view from above needs
  showWalkExtras();
  setHovered(-1);
  ascii.setFontSize(fontSize.map);
  ascii.material.uniforms.uFill.value = 0;
  material.uniforms.uDetail.value = 0;
  updateGrid();
  $('help').innerHTML = HELP.map;
  $('crosshair').hidden = true;
  releaseTouch();
  updateButtons();
}

walker.look.addEventListener('unlock', exitWalk); // the browser releases the mouse on Esc
canvas.addEventListener('dblclick', (e) => {
  // browsers also report a double tap as a double-click; taps are handled below
  if (e.timeStamp - lastTouch > 800) enterWalk(groundPoint(pointer));
});

// Where a ray from the camera through a screen point meets the flat overview map.
function overviewPoint(screen) {
  raycaster.setFromCamera(screen, camera);
  return raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3()) || controls.target.clone();
}

// ---------- touch: joystick, double-tap, buttons ----------

const releaseTouch = setupTouch(canvas, walker, () => mode === 'walk');

// Two quick taps on the same spot of the map drop you there, like a double-click.
// Times come from the events themselves (when the finger actually touched), so a
// slow frame can't turn a quick tap into a long press.
let lastTap = { time: 0, x: 0, y: 0 };
let lastTouch = -1e9;
let tapStart = null;
canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch') tapStart = { time: e.timeStamp, x: e.clientX, y: e.clientY };
});
canvas.addEventListener('pointerup', (e) => {
  if (e.pointerType !== 'touch' || !tapStart) return;
  const now = e.timeStamp;
  lastTouch = now;
  const isTap = now - tapStart.time < 250 && Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y) < 12;
  tapStart = null;
  if (!isTap || mode !== 'map') return;
  pointer.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  if (now - lastTap.time < 450 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
    enterWalk(groundPoint(pointer));
    lastTap.time = -1e9;
  } else {
    lastTap = { time: now, x: e.clientX, y: e.clientY };
    pointerMoved = true; // a single tap shows the building under the finger
  }
});

// The buttons do what the keys do.
const press = (key) => window.dispatchEvent(new KeyboardEvent('keydown', { key }));
$('btn-drive').addEventListener('click', () => press('v'));
$('btn-race').addEventListener('click', () => press('k'));
// held down, like the space bar: loosens the back wheels
for (const [type, held] of [['pointerdown', true], ['pointerup', false], ['pointercancel', false], ['pointerleave', false]]) {
  $('btn-handbrake').addEventListener(type, () => (held ? walker.keys.add('Space') : walker.keys.delete('Space')));
}
$('btn-walk').addEventListener('click', () => press('f'));
$('btn-colors').addEventListener('click', () => press('c'));
$('btn-info').addEventListener('click', () => press('i'));
$('btn-textures').addEventListener('click', () => press('t'));
$('btn-trees').addEventListener('click', () => press('g'));
$('btn-smaller').addEventListener('click', () => press('['));
$('btn-bigger').addEventListener('click', () => press(']'));
$('btn-run').addEventListener('click', () => {
  walker.running = !walker.running;
  updateButtons();
});

// The things that belong to walking: street trees (only if they haven't been switched
// off; their color key shows whenever they do) and the minimap.
function showWalkExtras() {
  const on = mode === 'walk' && trees;
  tiles.setTrees(on);
  walker.trees = on; // only trees that can be seen can be hit
  $('tree-legend').hidden = !on;
  $('minimap').hidden = !(mode === 'walk' && minimapOn);
}

function updateButtons() {
  const walking = mode === 'walk';
  if (!walking) walker.running = false;
  $('btn-walk').textContent = walking ? 'map' : 'walk';
  $('btn-run').hidden = !walking || driving;
  $('btn-handbrake').hidden = !driving;
  $('btn-drive').classList.toggle('on', driving);
  $('btn-race').classList.toggle('on', race.active);
  $('btn-textures').hidden = !walking;
  $('btn-trees').hidden = !walking;
  $('btn-run').classList.toggle('on', walker.running);
  $('btn-textures').classList.toggle('on', facades);
  $('btn-trees').classList.toggle('on', trees);
}

// ---------- hover: which building is under the pointer ----------

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const CENTER = new THREE.Vector2(0, 0);
let pointerMoved = false;
let dragging = false;
let hovered = -1;

canvas.addEventListener('pointermove', (e) => {
  pointer.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  pointerMoved = true;
});
canvas.addEventListener('pointerdown', () => {
  dragging = true;
  controls.autoRotate = false;
});
window.addEventListener('pointerup', () => (dragging = false));
canvas.addEventListener('wheel', () => (controls.autoRotate = false), { passive: true });
canvas.addEventListener('pointerleave', () => mode === 'map' && setHovered(-1));

const SOURCE_LABEL = { height: 'measured', levels: 'from floor count', estimate: 'estimated' };

// id: a building's unique number across all tiles, or -1 for none.
function setHovered(id) {
  if (id === hovered) return;
  hovered = id;
  // On foot the building in front of you fills the view, so name it without recoloring it.
  material.uniforms.uHover.value = mode === 'walk' ? -1 : id;
  const info = $('info');
  if (id < 0) {
    info.hidden = true;
    return;
  }
  const b = tiles.building(id);
  const name = b.name || '(unnamed building)';
  const en = b.nameEn && b.nameEn !== b.name ? `\n${b.nameEn}` : '';
  const details = [`${b.h} m`, SOURCE_LABEL[b.src]];
  if (b.floors) details.push(`${b.floors} floors`);
  const extra = [b.use, materialLabel(b.structure), b.year && `built ${b.year}`].filter(Boolean).join(' · ');
  info.textContent = `${name}${en}\n${details.join(' · ')}${extra ? `\n${extra}` : ''}`;
  info.hidden = false;
}

// The land register's construction type (구조) in plain words, or '' if none is recorded.
function materialLabel(structure = '') {
  const known = [
    [/철골철근콘크리트/, 'steel-reinforced concrete'],
    [/철골콘크리트/, 'steel and concrete'],
    [/프리케스트/, 'precast concrete'],
    [/철근콘크리트/, 'reinforced concrete'],
    [/콘크리트/, 'concrete'],
    [/벽돌/, 'brick'],
    [/블록/, 'concrete block'],
    [/조적/, 'masonry'],
    [/목구조|목조/, 'timber'],
    [/경량철골/, 'light steel frame'],
    [/철골|강/, 'steel frame'],
    [/석구조|석조/, 'stone'],
  ];
  return known.find(([pattern]) => pattern.test(structure))?.[1] || '';
}

let lastWalkCheck = 0;

function updateHover(time) {
  if (overviewOn) return; // no individual buildings to point at
  if (driving) return; // too much going past to name
  if (mode === 'walk') {
    // on foot, the building under the crosshair; checked a few times a second
    if (time - lastWalkCheck < 0.15) return;
    lastWalkCheck = time;
    raycaster.setFromCamera(CENTER, camera);
    raycaster.far = 400;
  } else {
    if (!pointerMoved || dragging) return;
    pointerMoved = false;
    raycaster.setFromCamera(pointer, camera);
    raycaster.far = Infinity;
  }
  const hit = raycaster.intersectObjects(tiles.buildingMeshes, false)[0];
  setHovered(hit ? tiles.idOfHit(hit) : -1);
}

// ---------- overview: the whole city from far out ----------
//
// Zooming out past DETAIL_LIMIT swaps the real tiles for a simplified map of the
// whole city, with district borders and names. Zooming back in swaps them back.

const DETAIL_LIMIT = 2100; // meters from the point being looked at
const DETAIL_RETURN = 1750; // a little less, so it doesn't flicker at the threshold
let overview = null; // loaded in the background
let overviewOn = false;
loadOverview(import.meta.env.BASE_URL, index.overview).then((loaded) => {
  overview = loaded;
  scene.add(overview.mesh);
});

const labels = $('gu-labels');
const labelButtons = (index.districts || []).map((district) => {
  const button = document.createElement('button');
  button.textContent = district.name;
  button.title = `${district.name} · ${district.nameEn}-gu`;
  button.addEventListener('click', () => flyTo(district.x, -district.y));
  labels.append(button);
  return { button, at: new THREE.Vector3(district.x, 0, -district.y) };
});

// Moves the view to look at a spot from close enough to see real buildings.
function flyTo(x, z, distance = 1300) {
  exitWalk();
  controls.autoRotate = false;
  const away = camera.position.clone().sub(controls.target).setLength(distance);
  controls.target.set(x, 0, z);
  camera.position.copy(controls.target).add(away);
  controls.update();
}

function setOverview(on) {
  overviewOn = on;
  overview.mesh.visible = on;
  tiles.setVisible(!on);
  labels.hidden = !on;
  camera.near = on ? 30 : 5;
  camera.far = on ? 160000 : 16000;
  camera.updateProjectionMatrix();
  if (on) setHovered(-1);
  $('legend').hidden = on;
  $('overview-hint').hidden = !on;
}

function updateOverview() {
  if (!overview || mode !== 'map') return;
  const distance = camera.position.distanceTo(controls.target);
  if (!overviewOn && distance > DETAIL_LIMIT) setOverview(true);
  else if (overviewOn && distance < DETAIL_RETURN) setOverview(false);
  if (!overviewOn) return;

  // border lines about one character wide, however far out the view is
  const metersPerCharacter = distance * ((2 * Math.tan((camera.fov * Math.PI) / 360)) / renderer.domElement.height) * ascii.material.uniforms.uCell.value.y;
  overview.setBorder(Math.max(0.6, (0.55 * metersPerCharacter) / overview.cellSize));

  // keep each district's name over its middle
  const w = window.innerWidth;
  const h = window.innerHeight;
  for (const { button, at } of labelButtons) {
    const p = at.clone().project(camera);
    const shown = p.z < 1 && Math.abs(p.x) < 1.05 && Math.abs(p.y) < 1.05;
    button.hidden = !shown;
    if (shown) button.style.transform = `translate(${((p.x + 1) / 2) * w}px, ${((1 - p.y) / 2) * h}px) translate(-50%, -50%)`;
  }
}

// ---------- which district you are in ----------

let lastWhere = 0;
let whereGu = -1;
function updateWhere(time) {
  if (time - lastWhere < 0.3) return; // a few times a second is plenty
  lastWhere = time;
  // on foot, where you stand; from above, the point you are looking at
  const at = driving ? car.group.position : mode === 'walk' ? camera.position : controls.target;
  // The street underfoot. Where streets cross, all of them, joined by ×.
  const streets = mode === 'walk' ? tiles.streetsAt(at.x, at.z).slice(0, 3) : [];
  const korean = streets.map((s) => s.name).join(' × ');
  const english = streets.every((s) => s.nameEn) ? streets.map((s) => s.nameEn).join(' × ') : '';
  const street = korean + (english ? ` · ${english}` : '');
  if ($('street').textContent !== street) $('street').textContent = street;
  const gu = overview ? overview.guAt(at.x, at.z) : tiles.guAt(at.x, at.z);
  if (gu < 0 || gu === whereGu || !index.gus) return; // unknown spots keep the last answer
  whereGu = gu;
  $('where').textContent = `${index.gus[gu].name} · ${index.gus[gu].nameEn}-gu`;
}

// ---------- jump to a district ----------

const districtPicker = $('districts');
districtPicker.innerHTML =
  '<option value="">구 이동 · go to…</option>' +
  '<optgroup label="districts">' +
  (index.districts || []).map((d, i) => `<option value="${i}">${d.name} · ${d.nameEn}</option>`).join('') +
  '</optgroup><optgroup label="landmarks">' +
  (index.places || []).map((p, i) => `<option value="place${i}">${p.name} · ${p.nameEn}</option>`).join('') +
  '</optgroup>';
districtPicker.hidden = !(index.districts || []).length;

districtPicker.addEventListener('change', () => {
  const choice = districtPicker.value;
  districtPicker.blur(); // hand the keyboard back to the map
  if (choice.startsWith('place')) {
    // a landmark: go right up to it
    const place = index.places[choice.slice(5)];
    flyTo(place.x, -place.y, 140);
    return;
  }
  const district = index.districts[choice];
  if (!district) return;
  exitWalk();
  controls.autoRotate = false;
  // Slide the whole view over, keeping the same angle and zoom. Tiles there load on arrival.
  if (overviewOn) {
    flyTo(district.x, -district.y); // zoom in to it
    return;
  }
  const dx = district.x - controls.target.x;
  const dz = -district.y - controls.target.z;
  controls.target.x += dx;
  controls.target.z += dz;
  camera.position.x += dx;
  camera.position.z += dz;
  controls.update();
});

// ---------- keys ----------

// `c` cycles through these: three ways of coloring buildings, then two single-color looks.
const LOOKS = [...Object.keys(SCHEMES), 'phosphor', 'amber'];
let look = 0;

// Colors buildings with the current scheme: all loaded tiles, or just the ones given.
function paintTiles(only) {
  const name = LOOKS[look];
  if (SCHEMES[name]) tiles.paint((building, id) => buildingColor(building, id, name), only);
}

function applyLook() {
  const name = LOOKS[look];
  const scheme = SCHEMES[name];
  ascii.material.uniforms.uPalette.value = scheme ? 0 : name === 'phosphor' ? 1 : 2;
  paintTiles();
  const css = ([r, g, b]) => `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
  $('legend').innerHTML = scheme
    ? scheme.legend().map(([label, color]) => `<span style="color:${css(color)}">■ ${label}</span>`).join('')
    : '';
}
applyLook();
{
  const css = ([r, g, b]) => `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
  $('tree-legend').innerHTML = 'trees: ' + TREE_KEY.map(([label, color]) => `<span style="color:${css(color)}">■ ${label}</span>`).join('');
}

window.addEventListener('keydown', (e) => {
  if (raceMenu.isOpen) {
    raceMenu.key(e); // everything else waits while the menu is up
    return;
  }
  // the handbrake is the space bar, which would otherwise press whichever button was last clicked
  if (driving && e.code === 'Space') e.preventDefault();
  if (e.key === 'f') {
    if (mode === 'map') enterWalk(controls.target);
    else exitWalk();
  } else if (e.key === 'v') {
    // drive, or get out; from the map, drop to the street first
    if (driving) stopDriving();
    else {
      if (mode === 'map') enterWalk(controls.target);
      startDriving();
    }
  } else if (e.key === 'k') {
    // the race menu; or, with a race or time trial under way, call that off (you stay in the car)
    if (race.active && race.phase !== 'finished') {
      race.stop();
      updateButtons();
    } else raceMenu.open();
  } else if (e.key === 'Escape') exitWalk();
  else if (e.key === '[' || e.key === ']') {
    ascii.setFontSize(ascii.fontSize + (e.key === ']' ? 1 : -1));
    fontSize[mode] = ascii.fontSize; // remembered per mode
  }
  else if (e.key === 'i') {
    // shows or hides the statistics line and color keys; the place name and district picker stay
    $('details').hidden = !$('details').hidden;
    $('btn-info').classList.toggle('on', !$('details').hidden);
  } else if (e.key === 't') {
    facades = !facades;
    if (mode === 'walk') material.uniforms.uDetail.value = facades ? 1 : 0;
    updateButtons();
  } else if (e.key === 'n') {
    neon = !neon;
    material.uniforms.uRetro.value = neon ? 1 : 0;
  } else if (e.key === 'm') {
    minimapOn = !minimapOn;
    showWalkExtras();
  } else if (e.key === 'g') {
    trees = !trees;
    showWalkExtras();
    updateButtons();
  } else if (e.key === 'c') {
    look = (look + 1) % LOOKS.length;
    applyLook();
  } else if (e.key === 'r') {
    ascii.material.uniforms.uRaw.value ^= 1; // peek at the picture behind the text
  } else return;
  updateGrid();
});

function updateGrid() {
  gridText = `${ascii.columns}×${ascii.rows} chars`;
  updateStats();
}
updateGrid();

window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  ascii.resize();
  updateGrid();
});

// In development (or with ?debug in the address), expose the main objects
// for poking at from the browser console.
if (import.meta.env.DEV || location.search.includes('debug')) window.seoul = { camera, controls, tiles, walker, minimap, car, race };

// ---------- draw ----------

const viewFrustum = new THREE.Frustum();
const viewMatrix = new THREE.Matrix4();
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = clock.getDelta();
  const time = clock.elapsedTime;
  if (driving) {
    car.update(dt);
    race.update(dt);
    const speed = `${Math.round(car.kmh)} km/h`;
    if ($('speed').textContent !== speed) $('speed').textContent = speed;
  } else if (mode === 'walk') walker.update(dt);
  else {
    controls.update();
    // Ride over the terrain: the point being looked at stays on the ground,
    // and the camera is never allowed below the surface (think Namsan).
    // (the overview is a flat sheet at height 0)
    const ground = overviewOn ? 0 : tiles.groundAt(controls.target.x, controls.target.z);
    const lift = (ground - controls.target.y) * Math.min(1, dt * 5);
    controls.target.y += lift;
    camera.position.y += lift;
    const floor = (overviewOn ? 0 : tiles.groundAt(camera.position.x, camera.position.z)) + 15;
    if (camera.position.y < floor) camera.position.y = floor;
  }
  material.uniforms.uCellPx.value.copy(ascii.material.uniforms.uCell.value);
  ascii.material.uniforms.uSplit.value = mode === 'walk' ? 1 : 0; // clean road edges on the street; whole characters on the map
  // Building detail comes in two steps as you approach. A building gets simple
  // windows once one character covers FAR meters of wall, and the full treatment
  // (materials, signs, varied windows) at NEAR meters. Smaller text reaches further.
  const NEAR_METERS_PER_CHARACTER = 1.2;
  const FAR_METERS_PER_CHARACTER = 4;
  const pixelAngle = (2 * Math.tan((camera.fov * Math.PI) / 360)) / renderer.domElement.height;
  const perCharacter = ascii.material.uniforms.uCell.value.x * pixelAngle;
  material.uniforms.uDetailRange.value = NEAR_METERS_PER_CHARACTER / perCharacter;
  material.uniforms.uDetailFar.value = FAR_METERS_PER_CHARACTER / perCharacter;
  updateOverview();
  const range = viewRange();
  material.uniforms.uFog.value.set(range * (mode === 'walk' ? 0.2 : 0.6), range);
  // in the overview, quietly keep the tiles under the middle of the view loaded, ready for zooming in
  if (overviewOn) tiles.update(controls.target.x, controls.target.z, 1200);
  else {
    // only tiles the camera can actually see (plus the few right around it)
    camera.updateMatrixWorld();
    viewFrustum.setFromProjectionMatrix(viewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse.copy(camera.matrixWorld).invert()));
    tiles.update(camera.position.x, camera.position.z, range, viewFrustum);
  }
  updateHover(time);
  updateWhere(time);
  moon.update(camera, time, !overviewOn);
  if (mode === 'walk' && minimapOn) {
    const facing = camera.getWorldDirection(minimapFacing);
    const at = driving ? car.group.position : camera.position; // the car, not the camera trailing it
    minimap.update(at.x, at.z, facing.x, facing.z, time);
  }
  ascii.render(scene, camera, time);
});
