// Bitboard version of the rules, for search only.
//
// game/logic.js stays the authority on the rules; this file re-implements them
// on flat integers because a search applies hundreds of thousands of moves per
// second. test/fastEngine.test.js plays random games through both and compares
// every position, so a rule change that reaches only one of them fails there.
//
// Board: 100 cells in 4 ints, three rows of 10 bits each (the last int holds
// row 9 only). Cell (x, y) is bit x + 10 * (y % 3) of int floor(y / 3).
//
// A state is one Int32Array, so copying it is a single set(). Colour c is
// 0 = light, 1 = dark. Offsets:
//   OCC + 4c   squares built on by c        COUNT + 11c  pieces left, per type
//   CATH       the Cathedral's squares      REM + c      squares left to place
//   TER + 4c   empty squares claimed by c   PLACED + c   moves made
//   SLOT + 14c placement of each piece on the board, or -1

import { pieceOrientations, pieceSize, ROSTER } from '../game/pieces.js';
import { BOARD_SIZE } from '../game/logic.js';

export const COLORS = ['light', 'dark'];
export const TYPES = Object.keys(ROSTER);
const T = TYPES.length;
const SLOTS = 14;
const OCC = 0;
const CATH = 8;
const TER = 12;
const PLACED = 20;
const COUNT = 22;
const REM = COUNT + 2 * T;
const SLOT = REM + 2;
export const STATE_SIZE = SLOT + 2 * SLOTS;

export const SIZE_OF = TYPES.map((id) => pieceSize(id));

const wordOf = (y) => Math.floor(y / 3);
const bitOf = (x, y) => 1 << (x + 10 * (y % 3));

function popcount(v) {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

// ---- placement tables ------------------------------------------------------
// Every placement of every piece, per colour: its squares, the squares next to
// it, and how many of its sides lie on the city wall.

function buildTable(color) {
  const list = [];
  const first = new Int32Array(T + 1);
  TYPES.forEach((id, type) => {
    first[type] = list.length;
    pieceOrientations(id, color).forEach((shape, oi) => {
      const maxX = Math.max(...shape.map((c) => c[0]));
      const maxY = Math.max(...shape.map((c) => c[1]));
      for (let oy = 0; oy + maxY < BOARD_SIZE; oy++) {
        for (let ox = 0; ox + maxX < BOARD_SIZE; ox++) {
          list.push({ type, oi, ox, oy, cells: shape.map(([x, y]) => [x + ox, y + oy]) });
        }
      }
    });
  });
  first[T] = list.length;

  const mask = new Int32Array(list.length * 4);
  const near = new Int32Array(list.length * 4);
  const walls = new Uint8Array(list.length);
  const index = new Map();
  list.forEach((p, i) => {
    for (const [x, y] of p.cells) mask[i * 4 + wordOf(y)] |= bitOf(x, y);
    for (const [x, y] of p.cells) {
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (nx < 0 || ny < 0 || nx >= BOARD_SIZE || ny >= BOARD_SIZE) walls[i]++;
        else if (!(mask[i * 4 + wordOf(ny)] & bitOf(nx, ny))) near[i * 4 + wordOf(ny)] |= bitOf(nx, ny);
      }
    }
    index.set(maskKey(p.type, mask, i * 4), i);
  });
  return { list, first, mask, near, walls, index };
}

function maskKey(type, m, o) {
  return `${type}:${m[o]},${m[o + 1]},${m[o + 2]},${m[o + 3]}`;
}

export const TABLES = COLORS.map(buildTable);

// ---- conversion ------------------------------------------------------------

// From an AI snapshot (moves.js) or boardgame.io's G.
export function fromSnapshot(snap) {
  const s = new Int32Array(STATE_SIZE).fill(-1, SLOT);
  const pieces = new Map();
  for (let y = 0; y < BOARD_SIZE; y++) {
    for (let x = 0; x < BOARD_SIZE; x++) {
      const o = snap.board.cells[y][x];
      const w = wordOf(y);
      const b = bitOf(x, y);
      if (!o) {
        const owner = snap.board.owner[y][x];
        if (owner) s[TER + 4 * COLORS.indexOf(owner) + w] |= b;
      } else if (o.kind === 'cathedral') {
        s[CATH + w] |= b;
      } else {
        const c = COLORS.indexOf(o.color);
        s[OCC + 4 * c + w] |= b;
        const key = `${c}#${o.pieceId}#${o.instance}`;
        if (!pieces.has(key)) pieces.set(key, { c, type: TYPES.indexOf(o.pieceId), m: new Int32Array(4) });
        pieces.get(key).m[w] |= b;
      }
    }
  }
  const used = [0, 0];
  for (const { c, type, m } of pieces.values()) {
    s[SLOT + SLOTS * c + used[c]++] = TABLES[c].index.get(maskKey(type, m, 0));
  }
  COLORS.forEach((color, c) => {
    s[PLACED + c] = snap.placedCount[color];
    for (const p of snap.stock[color]) {
      const type = TYPES.indexOf(p.id);
      s[COUNT + T * c + type]++;
      s[REM + c] += SIZE_OF[type];
    }
  });
  return s;
}

// ---- rules -----------------------------------------------------------------

export const remaining = (s, c) => s[REM + c];
export const countOf = (s, c, type) => s[COUNT + T * c + type];

const blocked = new Int32Array(4);
function loadBlocked(s, c) {
  const ter = TER + 4 * (1 - c);
  for (let w = 0; w < 4; w++) blocked[w] = s[w] | s[4 + w] | s[CATH + w] | s[ter + w];
}

export function isLegal(s, c, p) {
  const m = TABLES[c].mask;
  const o = p * 4;
  const ter = TER + 4 * (1 - c);
  for (let w = 0; w < 4; w++) {
    if (m[o + w] & (s[w] | s[4 + w] | s[CATH + w] | s[ter + w])) return false;
  }
  return true;
}

// Write the legal placements of one piece type to `out` from index n; returns
// the new length. `out` must hold a colour's whole table.
export function legalOfType(s, c, type, out, n) {
  if (s[COUNT + T * c + type] === 0) return n;
  loadBlocked(s, c);
  const b0 = blocked[0], b1 = blocked[1], b2 = blocked[2], b3 = blocked[3];
  const { mask, first } = TABLES[c];
  for (let p = first[type], o = p * 4; p < first[type + 1]; p++, o += 4) {
    if (((mask[o] & b0) | (mask[o + 1] & b1) | (mask[o + 2] & b2) | (mask[o + 3] & b3)) === 0) out[n++] = p;
  }
  return n;
}

export function legalPlacements(s, c, out) {
  let n = 0;
  for (let type = 0; type < T; type++) n = legalOfType(s, c, type, out, n);
  return n;
}

export function canMove(s, c) {
  loadBlocked(s, c);
  const b0 = blocked[0], b1 = blocked[1], b2 = blocked[2], b3 = blocked[3];
  const { mask, first } = TABLES[c];
  for (let type = 0; type < T; type++) {
    if (s[COUNT + T * c + type] === 0) continue;
    for (let p = first[type], o = p * 4; p < first[type + 1]; p++, o += 4) {
      if (((mask[o] & b0) | (mask[o + 1] & b1) | (mask[o + 2] & b2) | (mask[o + 3] & b3)) === 0) return true;
    }
  }
  return false;
}

// Who moves after `c` has moved: the opponent, `c` again, or -1 (game over).
export function nextMover(s, c) {
  if (canMove(s, 1 - c)) return 1 - c;
  return canMove(s, c) ? c : -1;
}

// Regions not built on by `c`, 8-connected as in logic.js. Fills `regions`
// (4 ints each) and `regionSize`; returns how many there are.
const regions = new Int32Array(4 * 100);
const regionSize = new Int32Array(100);
const open = new Int32Array(10);
const fill = new Int32Array(12); // rows 1..10, with an empty row either side

function findRegions(s, c, extra, extraAt) {
  const occ = OCC + 4 * c;
  let left = 0;
  for (let y = 0; y < 10; y++) {
    const w = (y / 3) | 0;
    const own = extra === null ? s[occ + w] : s[occ + w] | extra[extraAt + w];
    open[y] = ~(own >>> (10 * (y - 3 * w))) & 1023;
    left |= open[y];
  }
  let n = 0;
  while (left) {
    fill.fill(0);
    let top = 0;
    while (!open[top]) top++;
    fill[top + 1] = open[top] & -open[top];
    let changed = true;
    let down = true;
    while (changed) {
      changed = false;
      for (let k = 0; k < 10; k++) {
        const y = down ? k : 9 - k;
        if (!open[y]) continue;
        const around = fill[y] | fill[y + 1] | fill[y + 2];
        let row = (around | (around << 1) | (around >>> 1)) & open[y];
        for (let prev = fill[y + 1]; row !== prev; ) {
          prev = row;
          row = (row | (row << 1) | (row >>> 1)) & open[y];
        }
        if (row !== fill[y + 1]) {
          fill[y + 1] = row;
          changed = true;
        }
      }
      down = !down;
    }
    const o = n * 4;
    regions[o] = fill[1] | (fill[2] << 10) | (fill[3] << 20);
    regions[o + 1] = fill[4] | (fill[5] << 10) | (fill[6] << 20);
    regions[o + 2] = fill[7] | (fill[8] << 10) | (fill[9] << 20);
    regions[o + 3] = fill[10];
    regionSize[n] = popcount(regions[o]) + popcount(regions[o + 1]) + popcount(regions[o + 2]) + popcount(regions[o + 3]);
    n++;
    left = 0;
    for (let y = 0; y < 10; y++) {
      open[y] &= ~fill[y + 1];
      left |= open[y];
    }
  }
  return n;
}

export function regionCount(s, c) {
  return findRegions(s, c, null, 0);
}

// Claim and capture after `c` moved: logic.js resolveTerritory().
function resolve(s, c, n) {
  const e = 1 - c;
  let largest = 0;
  for (let i = 0; i < n; i++) if (regionSize[i] > largest) largest = regionSize[i];
  for (let i = 0; i < n; i++) {
    if (regionSize[i] === largest) continue;
    const o = i * 4;
    const r0 = regions[o], r1 = regions[o + 1], r2 = regions[o + 2], r3 = regions[o + 3];
    const cathedral = ((s[CATH] & r0) | (s[CATH + 1] & r1) | (s[CATH + 2] & r2) | (s[CATH + 3] & r3)) !== 0;
    let inside = cathedral ? 1 : 0;
    let slot = -1;
    const m = TABLES[e].mask;
    for (let k = SLOT + SLOTS * e; k < SLOT + SLOTS * (e + 1) && inside < 2; k++) {
      const q = s[k] * 4;
      if (q >= 0 && ((m[q] & r0) | (m[q + 1] & r1) | (m[q + 2] & r2) | (m[q + 3] & r3)) !== 0) {
        inside++;
        slot = k;
      }
    }
    if (inside >= 2) continue;
    if (cathedral) {
      for (let w = 0; w < 4; w++) s[CATH + w] = 0;
    } else if (slot >= 0) {
      const p = s[slot];
      const type = TABLES[e].list[p].type;
      for (let w = 0; w < 4; w++) s[OCC + 4 * e + w] &= ~m[p * 4 + w];
      s[slot] = -1;
      s[COUNT + T * e + type]++;
      s[REM + e] += SIZE_OF[type];
    }
    for (let w = 0; w < 4; w++) {
      // After a capture nothing of the enemy's is left in here, so every square is empty.
      s[TER + 4 * c + w] |= regions[o + w];
      s[TER + 4 * e + w] &= ~regions[o + w];
    }
  }
}

// Play placement p for colour c (mutates s). The caller checks legality.
export function play(s, c, p) {
  const { mask, list } = TABLES[c];
  const type = list[p].type;
  for (let w = 0; w < 4; w++) {
    s[OCC + 4 * c + w] |= mask[p * 4 + w];
    s[TER + 4 * c + w] &= ~mask[p * 4 + w];
  }
  let k = SLOT + SLOTS * c;
  while (s[k] !== -1) k++;
  s[k] = p;
  s[COUNT + T * c + type]--;
  s[REM + c] -= SIZE_OF[type];
  if (s[PLACED + c]++ > 0) {
    const n = findRegions(s, c, null, 0);
    if (n > 1) resolve(s, c, n);
  }
}

// ---- evaluation ------------------------------------------------------------

// Same formula as features.js evaluate(), without its optional stuck term.
export function evaluateFor(s, c, w) {
  const e = 1 - c;
  let mine = 0;
  let theirs = 0;
  let space = 0;
  for (let i = 0; i < 4; i++) {
    mine += popcount(s[TER + 4 * c + i]);
    theirs += popcount(s[TER + 4 * e + i]);
    space += popcount(s[i] | s[4 + i] | s[CATH + i] | s[TER + 4 * c + i]);
  }
  return w.placed * (s[REM + e] - s[REM + c]) + w.territory * (mine - theirs) - w.oppSpace * (100 - space);
}

const scratch = new Int32Array(STATE_SIZE);

// Evaluate every placement in moves[0..n) for `c`, as seen by whoever moves
// next (as the search needs it) but signed for `c`, into out[]. Assumes the
// opponent can reply; the search corrects the rare exceptions when it gets there.
export function evaluateMoves(s, c, moves, n, w, out) {
  const { mask, near, walls } = TABLES[c];
  const occ = OCC + 4 * c;
  // A pocket can only be closed by a piece that touches its own walls twice.
  const pocketFree = s[PLACED + c] === 0 || regionCount(s, c) === 1;
  for (let i = 0; i < n; i++) {
    const p = moves[i];
    const o = p * 4;
    let plain = s[PLACED + c] === 0;
    if (!plain && pocketFree) {
      const touching =
        walls[p] +
        popcount(near[o] & s[occ]) + popcount(near[o + 1] & s[occ + 1]) +
        popcount(near[o + 2] & s[occ + 2]) + popcount(near[o + 3] & s[occ + 3]);
      plain = touching < 2 || findRegions(s, c, mask, o) === 1;
    }
    scratch.set(s);
    if (plain) {
      for (let k = 0; k < 4; k++) {
        scratch[occ + k] |= mask[o + k];
        scratch[TER + 4 * c + k] &= ~mask[o + k];
      }
      scratch[REM + c] -= SIZE_OF[TABLES[c].list[p].type];
    } else {
      play(scratch, c, p);
    }
    out[i] = -evaluateFor(scratch, 1 - c, w);
  }
}

// ---- threats ---------------------------------------------------------------

const GAIN = { placed: 1, territory: 1, oppSpace: 0 };
const threatMoves = new Int32Array(4000);
const threatValues = new Float64Array(4000);

// The moves with which `c`, if it were to move now, would gain at least `min`
// squares by claiming and capturing (the piece's own squares not counted), best
// first: [{ p, gain }].
export function findThreats(s, c, min) {
  const n = legalPlacements(s, c, threatMoves);
  evaluateMoves(s, c, threatMoves, n, GAIN, threatValues);
  const before = evaluateFor(s, c, GAIN);
  const { list } = TABLES[c];
  const found = [];
  for (let i = 0; i < n; i++) {
    const p = threatMoves[i];
    const gain = threatValues[i] - before - SIZE_OF[list[p].type];
    if (gain >= min) found.push({ p, gain });
  }
  return found.sort((a, b) => b.gain - a.gain);
}

// What `c` gains by placement p, as in findThreats; 0 if it is not legal.
export function gainOf(s, c, p) {
  if (!isLegal(s, c, p)) return 0;
  const before = evaluateFor(s, c, GAIN);
  scratch.set(s);
  play(scratch, c, p);
  return evaluateFor(scratch, c, GAIN) - before - SIZE_OF[TABLES[c].list[p].type];
}

// The squares a threat needs: where the piece goes and what it would claim.
// Only a move that uses one of them can take the threat away directly.
export function threatArea(s, c, p) {
  scratch.set(s);
  play(scratch, c, p);
  const area = new Int32Array(4);
  for (let w = 0; w < 4; w++) {
    area[w] = TABLES[c].mask[p * 4 + w] | (scratch[TER + 4 * c + w] & ~s[TER + 4 * c + w]);
  }
  return area;
}

export function usesArea(c, p, area) {
  const m = TABLES[c].mask;
  const o = p * 4;
  return ((m[o] & area[0]) | (m[o + 1] & area[1]) | (m[o + 2] & area[2]) | (m[o + 3] & area[3])) !== 0;
}

// Does placement p use any of `c`'s own claimed squares?
export function usesOwnTerritory(s, c, p) {
  const m = TABLES[c].mask;
  const o = p * 4;
  const t = TER + 4 * c;
  return ((m[o] & s[t]) | (m[o + 1] & s[t + 1]) | (m[o + 2] & s[t + 2]) | (m[o + 3] & s[t + 3])) !== 0;
}
