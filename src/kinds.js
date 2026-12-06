// What each surface is. The scene shader writes this into the frame,
// and the ASCII pass uses it to pick a character set and a color.
export const KIND = { VOID: 0, GROUND: 1, ROAD: 2, WATER: 3, GREEN: 4, WALL: 5, ROOF: 6, HOVER: 7, DECK: 8, WINDOW: 9, TUNNEL: 10, TREE: 11, BRICK: 12, TIMBER: 13, METAL: 14, MOON: 15 };
// (BRICK, TIMBER and METAL are walls drawn up close in that material's own characters.
// The frame has room for 16 kinds, and that is all of them.)

export const TUNNEL_HEIGHT = 5.5; // meters from a tunnel's road surface to its ceiling
// Where a tunnel's floor is less than this far under the hillside, the ground is cut
// away over it: that is the opening you walk in through.
export const TUNNEL_CUT = 7;

// How a building's walls are drawn up close (windows, storefronts, brick...).
// Chosen per building in city.js, drawn in the scene shader in ascii.js.
export const FACADE = { GRID: 0, GLASS: 1, APARTMENT: 2, SHOP: 3, HOUSE: 4, INDUSTRIAL: 5, TRADITIONAL: 6, CHURCH: 7, PLAIN: 8 };

// What a building is made of, from the land register's 구조 (structure) field.
// Chosen per building in tilework.js; the scene shader in ascii.js picks the wall
// texture from it. UNKNOWN (a fifth of buildings) leaves the choice to chance.
export const BUILT = { UNKNOWN: 0, BRICK: 1, CONCRETE: 2, TIMBER: 3, LIGHT_STEEL: 4, STEEL: 5, STONE: 6 };

// Raised walkways and their stairs (the Seun deck, Seoullo, footbridges) are in the
// tile data but switched off for now. Set to true to draw them and walk on them.
export const SHOW_WALKWAYS = false;

export const MAX_HEIGHT = 160; // meters; heights are normalized against this
