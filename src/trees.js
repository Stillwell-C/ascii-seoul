// How each species of street tree is drawn: its shape, size and color.
// Edit this list to change how the trees look. The first line that matches a
// species' Korean name (as written in the city's street-tree data) is used.
//
//   label   its name in the color key
//   form    'round' (a broad crown on a trunk) or 'cone' (a tall point)
//   h       typical height in meters; each tree varies a little around it
//   r       how far the crown reaches from the trunk, in meters
//   color   red, green, blue (0..1): the color the species is known for
const STYLES = [
  [/^은행나무/, { label: 'ginkgo', form: 'round', h: 10, r: 2.3, color: [0.96, 0.8, 0.22] }], // ginkgo: autumn gold
  [/버즘나무/, { label: 'plane', form: 'round', h: 11, r: 3.4, color: [0.56, 0.7, 0.3] }], // plane: olive green
  [/느티나무|느릅나무|팽나무|비술나무/, { label: 'zelkova, elm', form: 'round', h: 9.5, r: 3.6, color: [0.3, 0.64, 0.28] }], // zelkova, elms: full green
  [/벚나무|복사|복숭아|살구|매화|자두/, { label: 'cherry, blossom', form: 'round', h: 6.5, r: 3, color: [1, 0.64, 0.8] }], // cherry and other blossom: pink
  [/이팝나무|산딸나무|때죽|귀룽|야광|팥배|아그배|꽃사과|목련|산사/, { label: 'fringe tree, white blossom', form: 'round', h: 6, r: 2.3, color: [0.92, 0.96, 0.86] }], // fringe tree and other white blossom
  [/회화나무|가죽나무|계수나무/, { label: 'pagoda tree', form: 'round', h: 9, r: 3.2, color: [0.52, 0.78, 0.36] }], // pagoda tree: light green
  [/소나무|반송|금강송|향나무/, { label: 'pine', form: 'round', h: 7.5, r: 2.4, color: [0.12, 0.44, 0.32] }], // pines: dark blue-green, flat-topped
  [/메타세쿼이아|낙우송/, { label: 'dawn redwood', form: 'cone', h: 14, r: 2.5, color: [0.8, 0.46, 0.22] }], // dawn redwood: tall, rust
  [/잣나무|주목|측백|가문비|구상|히말라야/, { label: 'other conifers', form: 'cone', h: 8, r: 2.2, color: [0.1, 0.4, 0.3] }], // other conifers: dark cones
  [/참나무/, { label: 'oak', form: 'round', h: 10, r: 3.2, color: [0.82, 0.32, 0.2] }], // oaks: autumn red
  [/단풍|복자기|마가목|낙상홍/, { label: 'maple', form: 'round', h: 7, r: 2.6, color: [0.94, 0.4, 0.2] }], // maples: orange-red
  [/칠엽수|튜울립|백합나무|은사시|미루|포플러|자작/, { label: 'chestnut, tulip tree, poplar', form: 'round', h: 11, r: 2.8, color: [0.74, 0.78, 0.26] }], // horse chestnut, tulip tree, poplars: yellow-green
  [/배롱|라일락|무궁화|박태기|칠자화|자귀/, { label: 'lilac, crape myrtle', form: 'round', h: 5, r: 2, color: [0.86, 0.5, 0.86] }], // crape myrtle, lilac: small, purple-pink
  [/버들/, { label: 'willow', form: 'round', h: 9, r: 3.6, color: [0.6, 0.8, 0.4] }], // willows
];
const OTHER = { label: 'other', form: 'round', h: 7.5, r: 2.6, color: [0.34, 0.62, 0.3] };

// Street trees are planted part-grown and pruned to stay a manageable size, so heights
// stay within a narrow band: never below MIN_HEIGHT, and within VARIATION of typical.
export const MIN_HEIGHT = 4.5; // meters
export const VARIATION = 0.14; // 0.14: from 14% shorter to 14% taller

export const TRUNK_COLOR = [0.5, 0.36, 0.24];

export const treeStyle = (species) => STYLES.find(([pattern]) => pattern.test(species))?.[1] || OTHER;

// For the color key: [name, color] of each kind of tree, in the order above.
export const TREE_KEY = [...STYLES.map(([, style]) => style), OTHER].map((style) => [style.label, style.color]);
