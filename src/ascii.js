import * as THREE from 'three';
import { KIND, BUILT, FACADE, MAX_HEIGHT } from './kinds.js';

// How the picture becomes text
// ----------------------------
// 1. The city is drawn off-screen. Instead of colors, each pixel stores data:
//      red   = brightness (0..1)
//      green = what the surface is (KIND, see kinds.js)
//      blue  = how visible it is (1 = clear, fading to 0 at the edge of view)
//    A second off-screen image stores each building's own color (see colors.js).
// 2. The screen is divided into character cells. For each cell we read the
//    pixel at its center, pick a character from that surface's ramp by
//    brightness, and draw it in that surface's color.

// One ramp of 10 characters per KIND, from "dark" to "bright".
// Edit these to change how the city looks.
export const RAMP_LENGTH = 10;
export const RAMPS = {
  [KIND.VOID]: '          ',
  [KIND.GROUND]: '       .·:',
  [KIND.ROAD]: '  ..::-==≡',
  [KIND.WATER]: '~≈~-~≈~~-≈',
  [KIND.GREEN]: '  .,;"^*%@',
  [KIND.WALL]: ' .,:;!i|lI', // vertical strokes, so walls read differently from roofs
  [KIND.ROOF]: ' .:-=+*#%@',
  [KIND.HOVER]: '++**##%%@@',
  [KIND.DECK]: ' .:--==≡≡≡',
  [KIND.WINDOW]: ' .·:;░▒▓██', // dark glass at the sparse end, lit windows at the solid end
  [KIND.TUNNEL]: ' .·:-=+▒▓█', // dark walls, lamps at the solid end
  [KIND.TREE]: ' .\',;"^*%@', // leaves
  // walls seen up close, by material (far walls and plain ones use WALL)
  [KIND.BRICK]: ' .:-=+*#▒▓', // courses: dashes and hatching
  [KIND.TIMBER]: " .':;!|║▌█", // boards: heavy upright strokes
  [KIND.METAL]: ' .·-–=≡═■█', // sheet metal: level lines
  [KIND.MOON]: ' .·:;+*oO@', // faint glow at the sparse end, the lit disc at the solid end
};
const KINDS = 16;


const FONT = '"DejaVu Sans Mono", "JetBrains Mono", "Fira Code", Menlo, Consolas, monospace';

// Draws every ramp into one image: a row per KIND, a column per character.
// Cells are exactly the on-screen cell size, so glyphs stay pixel-sharp.
function makeAtlas(cellW, cellH, fontPx) {
  const canvas = document.createElement('canvas');
  canvas.width = cellW * RAMP_LENGTH;
  canvas.height = cellH * KINDS;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#fff';
  ctx.font = `${fontPx}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let kind = 0; kind < KINDS; kind++) {
    const chars = [...RAMPS[kind]];
    for (let i = 0; i < RAMP_LENGTH; i++) {
      const x = i * cellW;
      const y = kind * cellH;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, cellW, cellH);
      ctx.clip();
      ctx.fillText(chars[i] || ' ', x + cellW / 2, y + cellH / 2);
      ctx.restore();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  return texture;
}

// The material every piece of the city is drawn with (step 1 above).
//
// Called with no arguments it makes the material for buildings. For a tile's
// ground, pass the building material (to share its settings) and the tile's
// "land" picture, which says what each spot of ground is (see bakeLand in city.js).
export function makeSceneMaterial(shared = null, landTexture = null) {
  const uniforms = shared
    ? {
        uHover: shared.uniforms.uHover,
        uFog: shared.uniforms.uFog,
        uSun: shared.uniforms.uSun,
        uDetail: shared.uniforms.uDetail,
        uSimple: shared.uniforms.uSimple,
        uRetro: shared.uniforms.uRetro,
        uDetailRange: shared.uniforms.uDetailRange,
        uDetailFar: shared.uniforms.uDetailFar,
        uCellPx: shared.uniforms.uCellPx,
      }
    : {
        uHover: { value: -1 },
        uDetail: { value: 0 }, // 1 = draw windows and wall textures (walk mode)
        uSimple: { value: 0 }, // 1 = plain walls and plain windows only (small screens)
        uRetro: { value: 0 }, // 1 = the neon look: flat walls, signs as lettering, few window colors
        uDetailRange: { value: 150 }, // meters: buildings nearer than this get the full treatment
        uDetailFar: { value: 450 }, // meters: out to here they get a simpler version
        uCellPx: { value: new THREE.Vector2(4, 7) }, // size of one character on screen, in pixels
        uFog: { value: new THREE.Vector2(800, 4000) },
        uSun: { value: new THREE.Vector3(0.53, 0.81, 0.26).normalize() },
      };
  if (landTexture) uniforms.tLand = { value: landTexture };
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    defines: landTexture ? { TERRAIN: '', LAND_SIZE: landTexture.image.width.toFixed(1) } : {},
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aKind;
      attribute float aId;
      attribute float aShade;
      attribute vec3 aTint;
      attribute float aBase; // height of the ground under a building
      attribute float aStyle; // the walls' FACADE + 16 x what the building is made of (BUILT), plus its radius / 1000
      attribute vec2 aCenter; // world x, z of the middle of the building
      uniform float uDetail;
      uniform float uDetailRange;
      uniform float uDetailFar;
      varying float vStyle;
      varying float vDetail; // for the whole building: 0 plain, 1 simple windows, 2 full detail
      varying vec3 vTint;
      varying vec3 vNormal;
      varying vec3 vWorld;
      varying vec2 vUv;
      varying float vKind;
      varying float vId;
      varying float vShade;
      varying float vDist;
      varying float vAbove; // height above the building's own ground
      void main() {
        vNormal = normal;
        vWorld = position;
        vUv = uv;
        vKind = aKind;
        vId = aId;
        vShade = aShade;
        vTint = aTint;
        vAbove = position.y - aBase;
        vStyle = floor(aStyle + 0.0005);
        // Decided once for the whole building, from how far away its nearest edge is,
        // so a building is either fully detailed or plain, never half and half.
        float radius = fract(aStyle) * 1000.0;
        float away = distance(cameraPosition.xz, aCenter) - radius;
        vDetail = uDetail < 0.5 ? 0.0 : away < uDetailRange ? 2.0 : away < uDetailFar ? 1.0 : 0.0;
        #ifdef TERRAIN
          vId = -1.0;
        #endif
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        vDist = -view.z;
        gl_Position = projectionMatrix * view;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uHover;
      uniform vec2 uFog;
      uniform vec3 uSun;
      varying vec3 vNormal;
      varying vec3 vWorld;
      varying float vKind;
      varying float vId;
      varying float vShade;
      varying float vDist;
      varying float vAbove;
      varying float vStyle;
      varying float vDetail;
      varying vec2 vUv;
      varying vec3 vTint;
      uniform vec2 uCellPx;
      uniform float uDetail;
      uniform float uSimple;
      uniform float uRetro;
      #define uDetailOff (uDetail < 0.5)
      layout(location = 1) out highp vec4 outTint; // the second image: building color
      #ifdef TERRAIN
        uniform sampler2D tLand;
      #endif

      // A repeatable random number 0..1 from a pair of numbers. (This form keeps
      // its randomness for large inputs, where the usual sine trick breaks down.)
      float hash(vec2 p) {
        vec3 q = fract(vec3(p.xyx) * 0.1031);
        q += dot(q, q.yzx + 33.33);
        return fract((q.x + q.y) * q.z);
      }

      // Smooth blotchy noise, 0..1.
      float cloud(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
      }

      // Wall materials and windows, worked out from where on the wall this pixel is.
      // Each building gets its own proportions and material from its number (vId), and a
      // style (FACADE) chosen from its use and size. Changes the brightness and color of
      // the wall, and turns window panes into kind WINDOW.
      void facade(inout float kind, inout float bright, inout vec3 tint) {
        // A small number per building, to draw random choices from. The building's number
        // is rounded first: it reaches the pixel by way of the graphics chip's blending between
        // corners, and on phones that can leave it a hair off a whole number, differently at
        // every pixel. Unrounded, each pixel then makes its own random choices and the wall
        // dissolves into speckle.
        float seed = mod(floor(vId + 0.5), 4093.0);
        vec3 n = normalize(vNormal);
        float u = vWorld.x * -n.z + vWorld.z * n.x; // meters along the wall
        float v = vAbove; // meters above the ground
        float code = floor(vStyle + 0.5);
        float style = mod(code, 16.0); // which FACADE
        float built = floor(code / 16.0); // what the land register says it is made of (BUILT)
        float r1 = hash(vec2(seed, 1.0));
        float r2 = hash(vec2(seed, 2.0));
        float r3 = hash(vec2(seed, 3.0));
        float r4 = hash(vec2(seed, 4.0));
        float total = vShade * ${MAX_HEIGHT}.0; // the building's height
        bool traditional = style == ${FACADE.TRADITIONAL}.0;
        // Full detail up close. The middle tier keeps windows, floor bands and broad
        // shading but drops fine wall materials, piers, signs and window variety.
        // On a small screen there are too few characters for any of that: the fine detail
        // and the extra colors blur into mud. There, walls are one flat color and windows
        // are plain, so the two stand clearly apart.
        bool simple = uSimple > 0.5;
        // The neon look: less of a real street, more of a 1980s screen. Walls are flat with a
        // line at each floor, shop signs are rows of characters, and windows come in a
        // handful of colors against plain dark glass.
        bool retro = uRetro > 0.5 && !simple;
        bool full = vDetail > 1.5 && !simple;

        // size of one floor and one window bay, in meters
        float floorH = 3.3 + 0.5 * r2;
        float bay = 2.6 + 1.8 * r1;
        if (style == ${FACADE.GLASS}.0) bay = 1.4 + 0.8 * r1;
        if (style == ${FACADE.APARTMENT}.0) { floorH = 2.9; bay = 3.6 + 1.6 * r1; }
        if (style == ${FACADE.HOUSE}.0) { floorH = 2.9; bay = 3.2 + 2.2 * r1; }
        if (style == ${FACADE.SHOP}.0) bay = 3.0 + 1.8 * r1;
        if (style == ${FACADE.INDUSTRIAL}.0) { floorH = 5.0; bay = 6.0 + 4.0 * r1; }
        if (style == ${FACADE.CHURCH}.0) bay = 3.5 + 1.5 * r1;

        // Whether this building gets detail at all is decided per building (vDetail), and
        // then every part of it gets windows. Where a wall is seen at a steep angle (the
        // top of a tower from the street), floors are squeezed thinner than one character;
        // there, floors are grouped in twos, fours, eights... so the windows get taller
        // rather than vanishing. The same goes for bays seen along a wall.
        // du, dv: meters of wall one character covers, along it and up it.
        float du = fwidth(u) * uCellPx.x;
        float dv = fwidth(v) * uCellPx.y;
        float storey = floorH; // one real floor, for the street-level shopfront
        float groupAcross = exp2(ceil(log2(max(1.0, du / (bay * 0.4)))));
        float groupUp = exp2(ceil(log2(max(1.0, dv / (floorH * 0.4)))));
        bay *= groupAcross;
        floorH *= groupUp;
        // On a small screen grouping soon turns windows into slabs covering half the wall.
        // Past two-by-two the wall is better left plain.
        bool tooCoarse = simple && (groupAcross > 2.5 || groupUp > 2.5);
        const bool seeAcross = true;
        const bool seeUp = true;

        // ---- the wall itself ----

        // 0 brick, 1 panels, 2 tile, 3 stucco, 4 siding, 5 boards
        // With nothing recorded, the wall is a guess from the kind of building.
        float material = floor(r3 * 4.0);
        if (style == ${FACADE.HOUSE}.0) material = r3 < 0.6 ? 0.0 : 3.0;
        if (style == ${FACADE.INDUSTRIAL}.0) material = 4.0;
        // What the building is recorded as being made of settles it, or narrows it down.
        if (built == ${BUILT.BRICK}.0) material = 0.0;
        else if (built == ${BUILT.CONCRETE}.0) {
          // concrete is always dressed in something: panels, tile or painted render
          material = 1.0 + floor(r3 * 3.0);
          if (style == ${FACADE.HOUSE}.0) material = r3 < 0.5 ? 2.0 : 3.0;
          if (style == ${FACADE.APARTMENT}.0) material = r3 < 0.75 ? 3.0 : 1.0;
        } else if (built == ${BUILT.TIMBER}.0) material = 5.0;
        else if (built == ${BUILT.LIGHT_STEEL}.0) material = 4.0;
        else if (built == ${BUILT.STEEL}.0) material = r3 < 0.5 ? 1.0 : 4.0;
        else if (built == ${BUILT.STONE}.0) material = 2.0;
        if (style == ${FACADE.GLASS}.0) material = 1.0; // a curtain wall hides whatever holds it up

        // patches a few meters across and streaks running down: visible from a long way off
        float tex = 0.86 + 0.28 * cloud(vec2(u, v) / 3.5 + seed);
        tex *= 0.92 + 0.16 * cloud(vec2(u / 0.9 + seed, v / 10.0));
        if (simple && !traditional) tex = 1.0;
        if (retro && !traditional) {
          // flat, with a ruled line at every floor where that can be made out
          tex = dv < 0.6 && fract(v / floorH) < 0.07 ? 0.62 : 1.0;
        }

        if (!full || traditional || retro) {
          // middle tier, and timber halls: no brick or tile, just the broad patches above
        } else if (material == 0.0) {
          // brick: courses with staggered joints, each brick its own shade
          if (dv < 0.3 && du < 0.6) {
            float course = floor(v / 0.3);
            float along = u / 0.62 + mod(course, 2.0) * 0.5;
            tex *= 0.8 + 0.34 * hash(vec2(floor(along), course));
            if (fract(v / 0.3) < 0.16 || fract(along) < 0.08) tex *= 0.68;
          } else {
            tex *= 0.9 + 0.2 * cloud(vec2(u, v) / 1.1);
          }
        } else if (material == 1.0) {
          // cladding panels the size of a bay and a floor, with dark joints
          vec2 panel = floor(vec2(u / bay, v / floorH));
          tex *= 0.9 + 0.2 * hash(panel + seed);
          if (seeAcross && fract(u / bay) < 0.04) tex *= 0.62;
          if (seeUp && fract(v / floorH) < 0.05) tex *= 0.62;
        } else if (material == 2.0) {
          // small stone or ceramic tiles
          if (dv < 0.45 && du < 0.45) {
            vec2 tile = floor(vec2(u, v) / 0.9);
            tex *= 0.86 + 0.26 * hash(tile + seed);
            if (fract(u / 0.9) < 0.07 || fract(v / 0.9) < 0.07) tex *= 0.72;
          } else {
            tex *= 0.92 + 0.16 * cloud(vec2(u, v) / 1.8);
          }
        } else if (material == 3.0) {
          // stucco: blotchy, with stains spreading down from the top
          tex *= 0.82 + 0.34 * cloud(vec2(u, v) / 1.3 + 7.0);
          tex *= 0.9 + 0.1 * smoothstep(0.0, 6.0, total - v);
        } else if (material == 4.0) {
          // corrugated siding
          if (dv < 0.35) tex *= fract(v / 0.6) < 0.22 ? 0.72 : 1.0;
        } else {
          // upright boards, each its own shade, with a rail across at every floor
          if (du < 0.3) {
            tex *= 0.84 + 0.3 * hash(vec2(floor(u / 0.42), seed));
            if (fract(u / 0.42) < 0.14) tex *= 0.64;
          }
          if (dv < 0.4 && fract(v / 2.9) < 0.07) tex *= 0.7;
        }
        bright *= tex;
        // Small characters in a dim color all but vanish, so on a small screen even a wall
        // in shadow is kept at least half bright.
        if (simple && !traditional) bright = 0.5 + 0.5 * bright;

        // The material also picks the characters the wall is written in, so brick, timber
        // and sheet metal read differently without touching the building's color.
        if (!traditional && !simple) {
          if (material == 0.0) kind = ${KIND.BRICK}.0;
          else if (material == 4.0) kind = ${KIND.METAL}.0;
          else if (material == 5.0) kind = ${KIND.TIMBER}.0;
        }

        float fu = fract(u / bay); // 0..1 across the bay
        float fv = fract(v / floorH); // 0..1 up the floor
        float col = floor(u / bay);
        float row = floor(v / floorH);
        float pick = hash(vec2(col + seed * 3.7, row + seed * 1.3)); // differs per window
        bool ground = v < storey && groupUp < 1.5;
        bool parapet = vShade < 0.999 && v > total - 0.9; // solid strip under the roof line
        // a second color for trim: the building's own color shifted round
        vec3 accent = simple || retro ? tint : mix(tint, tint.brg, 0.45);

        if (traditional) {
          // timber hall: red posts at each bay, slatted doors, a painted band under the eaves
          float eaves = total * 0.6 - 0.2;
          if (v > eaves - 0.9) {
            tint = vec3(0.2, 0.62, 0.5);
            if (du < 0.4) bright *= fract(u / 0.7) < 0.5 ? 1.0 : 0.7;
          } else if (seeAcross && fu < 0.1) {
            tint = vec3(0.78, 0.22, 0.16);
            bright *= 1.1;
          } else {
            tint = mix(tint, vec3(0.72, 0.3, 0.2), 0.5);
            if (du < 0.2) bright *= fract(u / 0.45) < 0.25 ? 0.6 : 1.0;
          }
          if (v < 0.6) { tint = vec3(0.62, 0.6, 0.56); bright *= 0.8; } // stone footing
          return;
        }

        // base course, and a paler strip along the roof line
        if (!simple && v < 0.6 + 0.9 * r4) { bright *= 0.72; tint *= 0.62; }
        if (parapet) { bright = min(1.0, bright * 1.12); tint = mix(tint, vec3(1.0), 0.22); }
        // some buildings have raised piers between the bays
        if (full && r4 > 0.55 && (fu < 0.09 || fu > 0.91)) { bright = min(1.0, bright * 1.18); tint = mix(tint, vec3(1.0), 0.18); }

        if (style == ${FACADE.PLAIN}.0 || tooCoarse) return; // wall texture only, no windows

        // ---- where the glass is ----
        bool glass = false;
        float litChance = 0.2;
        const bool wide = false;
        const bool high = false;

        if (style == ${FACADE.GLASS}.0) {
          // curtain wall: glass above a colored panel at each floor, thin frames
          glass = (wide || (fu > 0.08 && fu < 0.92)) && (high || (fv > 0.32 && fv < 0.95));
          if (seeUp && fv <= 0.32 && fv > 0.06) tint = accent;
          litChance = 0.28;
        } else if (style == ${FACADE.APARTMENT}.0) {
          // balcony glazing split in two, a solid balcony front below it,
          // and a narrow stair window every few bays
          bool stairs = seeAcross && mod(col, 4.0 + floor(r2 * 3.0)) < 0.5;
          if (stairs) glass = fu > 0.4 && fu < 0.6 && (high || (fv > 0.48 && fv < 0.74));
          else glass = (wide || (fu > 0.1 && fu < 0.9 && abs(fu - 0.5) > 0.03)) && (high || (fv > 0.46 && fv < 0.84));
          if (seeUp && !stairs && fv > 0.14 && fv <= 0.46) { tint = mix(tint, vec3(1.0), 0.3); bright = min(1.0, bright * 1.1); }
          litChance = 0.33;
        } else if (style == ${FACADE.SHOP}.0) {
          if (ground && seeUp) {
            // storefront: big panes, mostly lit, under a signboard in its own loud color
            float fg = v / storey;
            glass = (wide || (fu > 0.06 && fu < 0.94)) && fg > 0.12 && fg < (retro ? 0.63 : 0.7);
            litChance = retro ? 0.4 : 0.7;
            if (fg >= 0.67 && retro) {
              // The sign: a dark board with a shop name on it in a few big letters, each
              // letter many characters across. The name is nonsense: every letter is a random
              // pick of the strokes of a boxy figure 8 (top, middle, bottom, and two halves
              // down each side), which comes out looking like ㄷ, ㅂ, E, H and their cousins.
              // Mostly in a pale version of the building's color; now and then in neon.
              float neon = hash(vec2(col, seed + 5.0));
              tint = mix(vTint, vec3(1.0), 0.5);
              if (neon < 0.14) tint = vec3(0.25, 0.95, 1.0);
              else if (neon < 0.26) tint = vec3(1.0, 0.3, 0.78);
              else if (neon < 0.34) tint = vec3(1.0, 0.8, 0.3);
              float letterH = 0.21 * storey; // about 0.75 m, on a board a little over a meter high
              float letterW = 0.8 * letterH;
              float pitch = 1.4 * letterW;
              // two to four letters, fewer where the shopfront is narrow, centered on the board
              float count = min(2.0 + floor(3.0 * hash(vec2(col, seed + 9.0))), floor(0.86 * bay / pitch));
              float along = (fu * bay - 0.5 * (bay - count * pitch + pitch - letterW)) / pitch;
              float which = floor(along);
              vec2 g = vec2(fract(along) * 1.4, (v - 0.835 * storey) / letterH + 0.5); // 0..1 across and up the letter
              bool stroke = false;
              if (which >= 0.0 && which < count && g.x < 1.0 && g.y > 0.0 && g.y < 1.0) {
                // a stroke is never thinner than one character, or it would fall between them
                vec2 thick = max(vec2(0.24, 0.2), vec2(du / letterW, dv / letterH));
                float id = which * 7.0 + col * 31.0 + seed;
                if (g.y > 1.0 - thick.y) stroke = hash(vec2(id, 1.0)) < 0.62;
                if (g.y < thick.y) stroke = stroke || hash(vec2(id, 2.0)) < 0.62;
                if (abs(g.y - 0.5) < 0.5 * thick.y) stroke = stroke || hash(vec2(id, 3.0)) < 0.62;
                if (g.x < thick.x) stroke = stroke || hash(vec2(id, g.y > 0.5 ? 4.0 : 5.0)) < 0.62;
                if (g.x > 1.0 - thick.x) stroke = stroke || hash(vec2(id, g.y > 0.5 ? 6.0 : 7.0)) < 0.62;
              }
              kind = ${KIND.ROOF}.0; // the plainest set of characters
              bright = stroke ? 0.95 : 0.06;
              return;
            }
            if (fg >= 0.74) {
              float sign = hash(vec2(col, seed));
              tint = 0.55 + 0.45 * cos(6.2832 * (sign + vec3(0.0, 0.33, 0.67)));
              if (simple) tint = mix(vTint, vec3(1.0), 0.45); // a pale band in the building's own color
              bright = 0.8;
              if (full && du < 0.3) bright *= hash(vec2(floor(u / 0.5), seed)) < 0.6 ? 1.0 : 0.6; // lettering
              return;
            }
          } else {
            glass = pick < 0.7 && (wide || (fu > 0.26 && fu < 0.74)) && (high || (fv > 0.36 && fv < 0.72));
          }
        } else if (style == ${FACADE.HOUSE}.0) {
          glass = pick < 0.55 && (wide || (fu > 0.34 && fu < 0.66)) && (high || (fv > 0.4 && fv < 0.7));
        } else if (style == ${FACADE.INDUSTRIAL}.0) {
          glass = pick < 0.45 && (wide || (fu > 0.1 && fu < 0.9)) && (high || (fv > 0.7 && fv < 0.86));
          litChance = 0.08;
        } else if (style == ${FACADE.CHURCH}.0) {
          glass = seeAcross && fu > 0.38 && fu < 0.62 && v > 2.0 && v < max(4.0, total * 0.62);
          pick = hash(vec2(col + seed * 3.7, 0.0));
          litChance = 0.5;
        } else {
          // regular windows, with the wall between floors in the trim color on some buildings
          glass = (wide || (fu > 0.26 && fu < 0.74)) && (high || (fv > 0.36 && fv < 0.74));
          if (seeUp && r2 > 0.5 && fv < 0.24) tint = accent;
        }

        if (!glass || parapet) return;
        kind = ${KIND.WINDOW}.0;

        // ---- what each window looks like ----
        float w1 = hash(vec2(pick * 57.3, seed + 11.0));
        float w2 = hash(vec2(pick * 23.9, seed + 29.0));
        if (hash(vec2(pick * 91.7, seed)) < litChance) {
          // lit: mostly warm, some cool white, the odd blue flicker of a screen
          tint = mix(vec3(1.0, 0.76, 0.4), vec3(1.0, 0.93, 0.76), w1);
          if (w2 > 0.82) tint = vec3(0.82, 0.92, 1.0);
          if (w2 > 0.95) tint = vec3(0.45, 0.62, 1.0);
          bright = 0.6 + 0.38 * w1;
          if (simple) { tint = vec3(1.0, 0.86, 0.6); bright = 0.85; } // every lit window the same warm light
          if (retro) {
            // One kind of light, yellow to white. Every building has both; big ones (fluorescent
            // tubes) lean a little to the white, small ones (lamps) a little to the yellow, and
            // each building has a leaning of its own besides.
            float tubes = smoothstep(9.0, 36.0, total);
            float white = clamp(0.65 * w1 + 0.28 * tubes + 0.3 * (r4 - 0.3), 0.0, 1.0);
            tint = mix(vec3(1.0, 0.76, 0.42), vec3(1.0, 0.96, 0.87), white);
            // dimmer than a bare lamp, some rooms dimmer than others, white light no brighter than yellow
            bright = 0.56 + 0.22 * w2 - 0.06 * white;
            if (full) {
              // not a flat slab of light: brighter toward the top, with a pale slanting sheen across the glass
              bright += 0.1 * (fv - 0.5);
              if (fract(fu * 0.9 + fv * 0.5 + w2) > 0.82) bright += 0.12;
            }
          }
        } else if (!full || retro) {
          // middle tier: every unlit window is the same plain dark glass
          tint = mix(vec3(0.2, 0.34, 0.5), tint, 0.22);
          bright = 0.2;
          // on a small screen: pale blue and bright enough to read as glass, not as a hole
          if (simple) { tint = vec3(0.42, 0.58, 0.8); bright = 0.5; }
          if (retro) {
            // Dark glass with the sky in it: brighter toward the top of each pane, and up close
            // differing a little pane to pane, most with a slanting glint.
            tint = vec3(0.14, 0.22, 0.38);
            bright = 0.11 + 0.14 * fv;
            if (full) {
              tint = mix(tint, vec3(0.24, 0.44, 0.52), 0.5 * w1);
              bright += 0.12 * w1;
              if (w2 < 0.7 && fract(fu * 0.9 + fv * 0.5 + w2) > 0.86) bright += 0.18;
            }
          }
        } else if (w2 < 0.18) {
          // curtains drawn: pale, picking up the building's color
          tint = mix(vec3(0.78, 0.75, 0.68), tint, 0.3);
          bright = 0.38 + 0.16 * w1;
        } else if (w2 < 0.3) {
          // blinds
          tint = vec3(0.6, 0.66, 0.72);
          bright = fract(v / 0.24) < 0.5 ? 0.42 : 0.2;
        } else {
          // dark glass: blue to teal, a little of the wall color, brighter toward the top, an occasional glint
          tint = mix(mix(vec3(0.16, 0.27, 0.44), vec3(0.28, 0.5, 0.56), w1), tint, 0.22);
          bright = 0.12 + 0.2 * w1 + 0.12 * fv;
          if (fract(fu * 0.9 + fv * 0.5 + w2) > 0.88) bright += 0.16;
        }
      }

      void main() {
        float kind = floor(vKind + 0.5);
        float bright = vShade;
        vec3 tint = vTint; // the building's color; walls and windows may adjust it
        float steep = 0.0; // 0 on level ground, 1 on a clear slope
        float lit = 1.0; // how much a slope faces the light

        #ifdef TERRAIN
          // the ground: what it is comes from the tile's land picture
          // The picture has about one pixel per meter, and each pixel is one kind of ground,
          // so read as it stands a road's edge is a staircase of meter-wide steps. Instead the
          // four pixels around this spot each pull with the weight ordinary smoothing would
          // give them, and the kind with the most pull wins: edges come out as slanting lines.
          vec2 spot = vUv * LAND_SIZE - 0.5;
          vec2 part = fract(spot);
          vec2 corner = (floor(spot) + 0.5) / LAND_SIZE;
          vec4 landA = texture2D(tLand, corner);
          vec4 landB = texture2D(tLand, corner + vec2(1.0, 0.0) / LAND_SIZE);
          vec4 landC = texture2D(tLand, corner + vec2(0.0, 1.0) / LAND_SIZE);
          vec4 landD = texture2D(tLand, corner + vec2(1.0, 1.0) / LAND_SIZE);
          vec4 pull = vec4((1.0 - part.x) * (1.0 - part.y), part.x * (1.0 - part.y), (1.0 - part.x) * part.y, part.x * part.y);
          vec4 kinds = floor(vec4(landA.r, landB.r, landC.r, landD.r) * 16.0 + 0.5);
          vec4 votes = vec4(
            dot(pull, vec4(equal(kinds, vec4(kinds.x)))),
            dot(pull, vec4(equal(kinds, vec4(kinds.y)))),
            dot(pull, vec4(equal(kinds, vec4(kinds.z)))),
            dot(pull, vec4(equal(kinds, vec4(kinds.w)))));
          vec4 land = landA;
          float most = votes.x;
          if (votes.y > most) { land = landB; most = votes.y; }
          if (votes.z > most) { land = landC; most = votes.z; }
          if (votes.w > most) { land = landD; most = votes.w; }
          land.b = texture2D(tLand, vUv).b; // the cuts over tunnel mouths stay exactly where they were made
          if (land.b > 0.5) discard; // the ground is cut away here, over a tunnel mouth
          kind = floor(land.r * 16.0 + 0.5);
          // water is not painted on the ground: the ground is left open there, and the water
          // is a surface of its own lying below its banks (see addWater in tilework.js)
          if (kind == ${KIND.WATER}.0) discard;
          bright = land.g;
          vec3 up = normalize(vNormal);
          steep = smoothstep(0.015, 0.12, 1.0 - up.y);
          lit = clamp((0.5 + 0.5 * dot(up, uSun) - 0.7) / 0.3, 0.0, 1.0);
          // Bare ground on a real hillside (steeper than about 20°) is shown as green:
          // unmapped mountain slopes are vegetation, not paving.
          if (kind == ${KIND.GROUND}.0 && steep > 0.75) kind = ${KIND.GREEN}.0;
        #endif

        if (kind == ${KIND.GROUND}.0) {
          // a sparse scatter of dots, fixed to the ground; slopes fill in, shaded by the light
          bright = hash(floor(vWorld.xz / 9.0)) > 0.86 ? 0.8 : 0.1;
          bright = mix(bright, 0.15 + 0.5 * lit, steep);
        } else if (kind == ${KIND.GREEN}.0) {
          bright = 0.3 + 0.55 * hash(floor(vWorld.xz / 7.0));
          bright *= mix(1.0, 0.45 + 0.75 * lit, steep);
        } else if (kind == ${KIND.WATER}.0) {
          bright = 0.6;
        } else if (kind == ${KIND.WALL}.0) {
          // each wall direction gets its own brightness; walls darken toward the street
          bright = 0.5 + 0.5 * dot(normalize(vNormal), uSun);
          bright *= mix(0.6, 1.0, smoothstep(0.0, 25.0, vAbove));
          if (vDetail > 0.5) {
            facade(kind, bright, tint);
          } else {
            // plain wall; from the map view, a darker band at each floor up close gives scale
            float band = fract(vAbove / 3.3) < 0.3 ? 0.55 : 1.0;
            if (uDetailOff) bright *= mix(band, 1.0, smoothstep(20.0, 70.0, vDist));
          }
        } else if (kind == ${KIND.ROOF}.0) {
          // taller buildings get denser roof characters, so height reads from above
          bright = 0.2 + 0.78 * sqrt(vShade) + 0.1 * (hash(vec2(mod(floor(vId + 0.5), 4093.0), 7.0)) - 0.5);
          // sloping roofs (tiled halls, spires) are shaded by which way each face looks
          vec3 slope = normalize(vNormal);
          if (slope.y < 0.98) bright = 0.3 + 0.65 * (0.5 + 0.5 * dot(slope, uSun));
        } else if (kind == ${KIND.TUNNEL}.0) {
          // Inside a road tunnel: dark, with a lamp every ten meters. vShade is the
          // distance along the tunnel and vAbove the height above its road surface.
          vec3 face = normalize(vNormal);
          float lamp = fract(vShade / 10.0); // 0..1 between one lamp and the next
          float near = 1.0 - smoothstep(0.0, 0.3, min(lamp, 1.0 - lamp)); // 1 right at a lamp
          if (face.y < -0.5) {
            // ceiling: the lamps themselves; from outside and above it is just a dark roof
            bright = cameraPosition.y > vWorld.y + 0.3 ? 0.07 : (near > 0.75 ? 0.97 : 0.06);
          } else if (face.y > 0.5) {
            // road surface: pools of light under each lamp
            bright = 0.1 + 0.3 * near;
          } else {
            // walls: lit near each lamp and fading toward the floor, with a pale band at eye level
            bright = 0.07 + 0.34 * near * smoothstep(0.0, 4.5, vAbove);
            if (vAbove > 1.1 && vAbove < 1.5) bright += 0.16;
          }
        } else if (kind == ${KIND.TREE}.0) {
          // a tree's crown: each face lit by the sun, broken up into clumps of leaves
          bright = 0.3 + 0.5 * (0.5 + 0.5 * dot(normalize(vNormal), uSun));
          bright += 0.3 * (hash(floor(vWorld.xz * 1.6) + floor(vWorld.y * 1.6) * 7.0) - 0.5);
        } else if (kind == ${KIND.DECK}.0) {
          // raised walkways: bright on top, dark underneath, edges lit like walls
          vec3 n = normalize(vNormal);
          if (n.y > 0.5) bright = 0.82;
          else if (n.y < -0.5) bright = 0.22;
          else bright = 0.3 + 0.4 * (0.5 + 0.5 * dot(n, uSun));
        }

        // Everything fades out with distance and is gone at uFog.y. Tiles are loaded
        // and unloaded beyond that distance, so they never pop in or out of view.
        float fog = smoothstep(uFog.x, uFog.y, vDist);
        if (fog > 0.995) discard;
        bright = mix(bright, bright * 0.3, fog);

        if (vId >= 0.0 && abs(vId - uHover) < 0.5) {
          kind = ${KIND.HOVER}.0;
          bright = max(bright, 0.55);
        }

        gl_FragColor = vec4(bright, kind / 16.0, 1.0 - fog, 1.0);
        outTint = vec4(tint, 1.0);
      }
    `,
  });
}

// Step 2: turns the data frame into colored characters on screen.
export class AsciiPass {
  constructor(renderer) {
    this.renderer = renderer;
    this.fontSize = 12; // CSS pixels
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      count: 2, // data image + building color image
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
    });
    this.material = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tData: { value: this.target.textures[0] },
        tTint: { value: this.target.textures[1] },
        tAtlas: { value: null },
        uRes: { value: new THREE.Vector2(1, 1) },
        uCell: { value: new THREE.Vector2(8, 16) },
        uTime: { value: 0 },
        uPalette: { value: 0 },
        uRaw: { value: 0 },
        uSplit: { value: 0 }, // 1 = at street level: road edges cut through characters (see below)
        uFill: { value: 0 }, // how much of the color to paint behind each character
      },
      vertexShader: /* glsl */ `
        void main() {
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tData;
        uniform sampler2D tTint;
        uniform sampler2D tAtlas;
        uniform vec2 uRes;
        uniform vec2 uCell;
        uniform float uTime;
        uniform int uPalette;
        uniform int uRaw;
        uniform int uSplit;
        uniform float uFill;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
        }

        vec3 cityColor(float kind, vec3 tint) {
          if (kind == ${KIND.GROUND}.0) return vec3(0.30, 0.36, 0.42);
          if (kind == ${KIND.ROAD}.0) return vec3(0.46, 0.45, 0.40);
          if (kind == ${KIND.WATER}.0) return vec3(0.25, 0.65, 1.00);
          if (kind == ${KIND.GREEN}.0) return vec3(0.16, 0.62, 0.30); // deep green, darker than any building color
          if (kind == ${KIND.HOVER}.0) return vec3(1.0);
          if (kind == ${KIND.DECK}.0) return vec3(0.96, 0.87, 0.66);
          if (kind == ${KIND.WINDOW}.0) return tint; // each window's color is decided in the scene shader
          if (kind == ${KIND.TUNNEL}.0) return vec3(1.0, 0.74, 0.42); // sodium-lamp orange
          // buildings carry their own color; walls are a little darker than roofs
          return kind == ${KIND.WALL}.0 || (kind >= ${KIND.BRICK}.0 && kind <= ${KIND.METAL}.0) ? tint * 0.72 : tint;
        }

        void main() {
          vec2 cell = floor(gl_FragCoord.xy / uCell);
          vec2 inCell = fract(gl_FragCoord.xy / uCell);
          vec2 center = (cell + 0.5) * uCell / uRes;
          vec4 data = texture2D(tData, center);

          float bright = data.r;
          float kind = floor(data.g * 16.0 + 0.5);

          // Where a road's edge (or a park's) crosses a character, the character is not given
          // whole to one side, which would turn the edge into a staircase of character-sized
          // steps. Each pixel of it goes to the side it lies on, so the edge is a clean line.
          vec4 here = texture2D(tData, gl_FragCoord.xy / uRes);
          float kindHere = floor(here.g * 16.0 + 0.5);
          bool flatBoth = (kind == ${KIND.GROUND}.0 || kind == ${KIND.ROAD}.0 || kind == ${KIND.GREEN}.0)
            && (kindHere == ${KIND.GROUND}.0 || kindHere == ${KIND.ROAD}.0 || kindHere == ${KIND.GREEN}.0);
          if (uSplit == 1 && flatBoth && kindHere != kind) {
            // Only where both sides are broad, though: the next character over on this pixel's
            // side must be what this pixel is, and one on the far side what this character is.
            // From high up, where streets are thinner than a character, characters stay whole;
            // slicing them there leaves a litter of fragments.
            vec2 side = sign(inCell - 0.5) * uCell / uRes;
            float nearX = floor(texture2D(tData, center + vec2(side.x, 0.0)).g * 16.0 + 0.5);
            float nearY = floor(texture2D(tData, center + vec2(0.0, side.y)).g * 16.0 + 0.5);
            float farX = floor(texture2D(tData, center - vec2(side.x, 0.0)).g * 16.0 + 0.5);
            float farY = floor(texture2D(tData, center - vec2(0.0, side.y)).g * 16.0 + 0.5);
            if ((nearX == kindHere || nearY == kindHere) && (farX == kind || farY == kind)) { data = here; bright = here.r; kind = kindHere; }
          }

          if (uRaw == 1) {
            gl_FragColor = vec4(vec3(texture2D(tData, gl_FragCoord.xy / uRes).r), 1.0);
            return;
          }

          float index = floor(clamp(bright, 0.0, 0.999) * ${RAMP_LENGTH}.0);
          if (kind == ${KIND.WATER}.0) {
            // water picks characters at random and reshuffles a few times a second
            index = floor(hash(cell + floor(uTime * 3.0)) * ${RAMP_LENGTH}.0);
          }

          vec2 uv = vec2(
            (index + inCell.x) / ${RAMP_LENGTH}.0,
            (${KINDS - 1}.0 - kind + inCell.y) / ${KINDS}.0
          );
          float glyph = texture2D(tAtlas, uv).r;

          vec3 color;
          if (uPalette == 1) color = vec3(0.25, 1.00, 0.45);
          else if (uPalette == 2) color = vec3(1.00, 0.70, 0.22);
          else color = cityColor(kind, texture2D(tTint, center).rgb);
          if (uPalette == 0 && kind == ${KIND.TUNNEL}.0) color = mix(vec3(0.3, 0.33, 0.38), color, smoothstep(0.15, 0.7, bright));
          if (uPalette != 0 && kind == ${KIND.HOVER}.0) color = vec3(1.0);

          vec3 background = vec3(0.016, 0.022, 0.030);
          float strength = 0.45 + 0.55 * bright;
          if (kind == ${KIND.WATER}.0) strength = 0.8;
          if (kind == ${KIND.WINDOW}.0 || kind == ${KIND.TUNNEL}.0) strength = 0.3 + 0.7 * bright;
          else if (kind >= ${KIND.WALL}.0 && kind != ${KIND.DECK}.0) strength = 0.62 + 0.38 * bright; // keep building colors vivid
          if (kind == ${KIND.MOON}.0) strength = bright; // so its glow fades smoothly into the dark
          float ink = mix(glyph, 1.0, uFill * step(0.5, kind));
          float visible = smoothstep(0.0, 0.6, data.b);
          gl_FragColor = vec4(background + color * ink * strength * visible, 1.0);
        }
      `,
    });

    // one big triangle that covers the screen
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Mesh(geometry, this.material);
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);
    this.quadCamera = new THREE.Camera();

    this.resize();
  }

  // Call when the window or the font size changes.
  resize() {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const dpr = this.renderer.getPixelRatio();
    const fontPx = Math.round(this.fontSize * dpr);
    const cellW = Math.max(3, Math.round(fontPx * 0.62));
    const cellH = Math.max(5, Math.round(fontPx * 1.2));

    this.target.setSize(size.x, size.y);
    this.material.uniforms.uRes.value.copy(size);
    this.material.uniforms.uCell.value.set(cellW, cellH);
    this.material.uniforms.tAtlas.value?.dispose();
    this.material.uniforms.tAtlas.value = makeAtlas(cellW, cellH, fontPx);

    this.columns = Math.ceil(size.x / cellW);
    this.rows = Math.ceil(size.y / cellH);
  }

  setFontSize(px) {
    this.fontSize = Math.min(32, Math.max(4, px));
    this.resize();
  }

  render(scene, camera, time) {
    this.material.uniforms.uTime.value = time;
    this.renderer.setRenderTarget(this.target);
    this.renderer.render(scene, camera);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.quadScene, this.quadCamera);
  }
}
