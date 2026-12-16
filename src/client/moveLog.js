// Move-log helpers for the board UI (plain JS so they can be unit-tested).
//
// G.history holds one entry per placement: { color, pieceId, instance, cells,
// captured } (color 'neutral' for the Cathedral, which Light places).

import { PIECE_NAMES } from '../game/pieces.js';

const COLS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
export const COLOR_LABEL = { light: 'Light', dark: 'Dark', neutral: 'Light' };

// Board squares covered by a list of cells, e.g. "A1" or "C4–E6" (bounding box).
export function squaresLabel(cells) {
  const xs = cells.map((c) => c[0]);
  const ys = cells.map((c) => c[1]);
  const from = `${COLS[Math.min(...xs)]}${Math.min(...ys) + 1}`;
  const to = `${COLS[Math.max(...xs)]}${Math.max(...ys) + 1}`;
  return from === to ? from : `${from}–${to}`;
}

const squareName = ([x, y]) => `${COLS[x]}${y + 1}`;

// One move as a line of text, e.g. "2. Dark Inn A1–B2 [A1 A2 B2]". The squares
// in brackets make it exact: a bounding box alone does not give the rotation.
export function moveText(row) {
  const captures = row.captures.map((c) => `, captured ${c.name}`).join('');
  return `${row.n}. ${row.who} ${row.piece} ${row.where} [${row.cells.map(squareName).join(' ')}]${captures}`;
}

// A whole game as text: the players, every move in order and the result.
// `players` is { light, dark }; `gameover` is ctx.gameover, if any.
export function gameText(history, players, gameover) {
  const lines = [playersText(players), ...buildLog(history).reverse().map(moveText)];
  if (gameover) {
    const winner = gameover.draw ? 'Draw' : `${gameover.winner === '0' ? 'Light' : 'Dark'} wins`;
    const s = gameover.scores;
    lines.push(s ? `${winner} (squares left: Light ${s.light}, Dark ${s.dark})` : winner);
  }
  return lines.join('\n');
}

export function playersText(players) {
  return `Cathedral: Light = ${players.light}, Dark = ${players.dark}`;
}

// Turn G.history into display rows, newest first. Each capture is resolved to
// the cells the captured piece occupied, found from the move that placed it.
export function buildLog(history) {
  const rows = history.map((h, i) => {
    const captures = (h.captured || []).map((cap) => {
      let cells = [];
      for (let j = i - 1; j >= 0; j--) {
        const p = history[j];
        const same =
          cap.kind === 'cathedral'
            ? p.pieceId === 'cathedral'
            : p.color === cap.color && p.pieceId === cap.pieceId && p.instance === cap.instance;
        if (same) {
          cells = p.cells;
          break;
        }
      }
      const name =
        cap.kind === 'cathedral' ? 'the Cathedral' : `${COLOR_LABEL[cap.color]}'s ${PIECE_NAMES[cap.pieceId]}`;
      return { name, cells };
    });
    return {
      n: i + 1,
      color: h.color === 'neutral' ? 'light' : h.color,
      who: COLOR_LABEL[h.color],
      piece: PIECE_NAMES[h.pieceId],
      where: squaresLabel(h.cells),
      cells: h.cells,
      captures,
    };
  });
  return rows.reverse();
}
