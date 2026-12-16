// Analyse a position: which moves are good, and what do they threaten?
//
//   node src/ai/analyze.js <game.txt> [--time 30] [--top 8] [--width <n>]
//                          [--move "A1 A2 B2"] [--replies]
//
// <game.txt> is a game as the browser console logs it (see client/moveLog.js),
// complete or cut off after any move; the side to move is analysed.
//   --time     seconds to think (default 30)
//   --top      how many moves to print (default 8)
//   --width    moves searched per position at first (default: by the number of
//              legal moves); it grows once the search reaches the end of the game
//   --move     only look at the move to these squares; repeatable
//   --replies  once the game is solved: how many replies hold the result
//
// This is an alpha-beta search, not the MCTS the opponents use. It deepens until
// the time is up. Early on it searches only the best-rated moves, so it can miss
// things; near the end it searches every move to the end and says "solved".

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as fast from './fastEngine.js';
import { initialState, cathedralMoves, buildingMoves, applyMove } from './moves.js';
import { PIECE_NAMES } from '../game/pieces.js';

const COLS = 'ABCDEFGHIJ';
const WEIGHTS = { placed: 1, territory: 0.7, oppSpace: 0.06 };
const STUCK = 0.8; // per square of a piece that no longer fits anywhere
const FREEDOM = 3; // for having more ways to place the pieces left
const FINAL = 3; // a final square counts more than an estimated one
const MIN_THREAT = 3; // squares
const SLACK = 0.6; // moves this close to the best one get an exact value
const MAX_TABLE = 3e6;

class TimeUp extends Error {}

const squareName = ([x, y]) => `${COLS[x]}${y + 1}`;
const squaresKey = (names) => names.trim().toUpperCase().split(/[\s,]+/).sort().join(' ');
const placement = (c, p) => fast.TABLES[c].list[p];

export function placementText(c, p) {
  const { type, cells } = placement(c, p);
  return `${PIECE_NAMES[fast.TYPES[type]]} ${cells.map(squareName).join(' ')}`;
}

// ---- reading a game --------------------------------------------------------

// Replay a logged game. Returns the fast-engine state and who is to move
// (0 light, 1 dark, -1 game over).
export function readGame(text) {
  let moves = [];
  for (const line of text.split('\n')) {
    const m = line.match(/(\d+)\. (Light|Dark) (\w+) .*?\[([^\]]+)\]/);
    if (!m) continue;
    if (m[1] === '1') moves = []; // the console holds the moves and then the whole game again
    moves.push({ line: m[0], color: m[2].toLowerCase(), piece: m[3], squares: squaresKey(m[4]) });
  }
  if (!moves.length) throw new Error('no moves found; expected lines like "2. Dark Inn A1–B2 [A1 A2 B2]"');

  const state = initialState();
  let toMove = 0;
  moves.forEach(({ line, color, piece, squares }, i) => {
    const legal = i === 0 ? cathedralMoves(state) : buildingMoves(state, color);
    const move = legal.find(
      (m) => PIECE_NAMES[m.pieceId ?? 'cathedral'] === piece && squaresKey(m.cells.map(squareName).join(' ')) === squares,
    );
    if (!move || fast.COLORS[toMove] !== color) throw new Error(`not a legal move here: ${line}`);
    applyMove(state, color, move);
    toMove = i === 0 ? 1 : fast.nextMover(fast.fromSnapshot(state), toMove);
  });
  return { state: fast.fromSnapshot(state), toMove };
}

// ---- search ----------------------------------------------------------------
// Values are for the side to move: an estimate in squares, or FINAL times the
// winning margin once the game is over.

export function createSearch({ seconds = Infinity, width = Infinity } = {}) {
  const end = performance.now() + seconds * 1000;
  const buf = new Int32Array(4000);
  const values = new Float64Array(4000);
  let table = new Map();
  let moveLimit = width;
  let estimated = false; // a position was judged before the game was over
  let trimmed = false; // a move was left out

  const margin = (s, c) => fast.remaining(s, 1 - c) - fast.remaining(s, c);

  function outlook(s, c) {
    let stuck = 0;
    let freedom = 0;
    for (let type = 0; type < fast.TYPES.length; type++) {
      const count = fast.countOf(s, c, type);
      if (!count) continue;
      const n = fast.legalOfType(s, c, type, buf, 0);
      stuck += Math.max(0, count - n) * fast.SIZE_OF[type];
      freedom += Math.min(n, 40) * fast.SIZE_OF[type];
    }
    return { stuck, freedom };
  }

  function estimate(s, c) {
    const me = outlook(s, c);
    const opp = outlook(s, 1 - c);
    return (
      fast.evaluateFor(s, c, WEIGHTS) +
      STUCK * (opp.stuck - me.stuck) +
      (FREEDOM * (me.freedom - opp.freedom)) / (me.freedom + opp.freedom + 60)
    );
  }

  // Legal moves, the most promising first. Moves that take away the opponent's
  // best claim or capture get credit for it.
  function ordered(s, c, limit) {
    const n = fast.legalPlacements(s, c, buf);
    fast.evaluateMoves(s, c, buf, n, WEIGHTS, values);
    const moves = [];
    for (let i = 0; i < n; i++) moves.push({ p: buf[i], v: values[i] });
    const threats = fast.findThreats(s, 1 - c, MIN_THREAT);
    if (threats.length) {
      const area = fast.threatArea(s, 1 - c, threats[0].p);
      for (const m of moves) {
        if (!fast.usesArea(c, m.p, area)) continue;
        const after = s.slice();
        fast.play(after, c, m.p);
        let left = 0;
        for (const t of threats) {
          if (left >= t.gain) break;
          left = Math.max(left, fast.gainOf(after, 1 - c, t.p));
        }
        m.v += STUCK * (threats[0].gain - left);
      }
    }
    moves.sort((a, b) => b.v - a.v);
    if (moves.length <= limit) return moves;
    trimmed = true;
    return moves.slice(0, limit);
  }

  // The pieces on the board are part of the key: the same squares built on by
  // other pieces can be captured differently.
  function keyOf(s, c, depth) {
    const slots = fast.STATE_SIZE - 28;
    const light = s.slice(slots, slots + 14).sort();
    const dark = s.slice(slots + 14).sort();
    return `${c}|${depth}|${s.subarray(0, slots).join()}|${light.join()}|${dark.join()}`;
  }

  // Value for `c` of having played p in s.
  function afterMove(s, c, p, depth, alpha, beta) {
    const next = s.slice();
    fast.play(next, c, p);
    const mover = fast.nextMover(next, c);
    if (mover === -1) return FINAL * margin(next, c);
    return mover === c ? search(next, c, depth, alpha, beta) : -search(next, mover, depth, -beta, -alpha);
  }

  function search(s, c, depth, alpha, beta) {
    if (performance.now() > end) throw new TimeUp();
    if (depth === 0) {
      estimated = true;
      return estimate(s, c);
    }
    const key = keyOf(s, c, depth);
    const known = table.get(key);
    if (known && (known.bound === 0 || (known.bound > 0 ? known.v >= beta : known.v <= alpha))) return known.v;
    let best = -Infinity;
    let a = alpha;
    for (const { p } of ordered(s, c, moveLimit)) {
      const v = afterMove(s, c, p, depth - 1, a, beta);
      if (v > best) best = v;
      if (v > a) a = v;
      if (a >= beta) break;
    }
    if (table.size < MAX_TABLE) table.set(key, { v: best, bound: best <= alpha ? -1 : best >= beta ? 1 : 0 });
    return best;
  }

  // Deepen until the time is up or the game is solved. `only` limits the moves.
  function analyse(s, c, { only = null } = {}) {
    let moves = ordered(s, c, Infinity);
    if (only) moves = moves.filter((m) => only.includes(m.p));
    let result = { moves, depth: 0, solved: false };
    try {
      for (let depth = 1; !result.solved; ) {
        table = new Map();
        estimated = false;
        trimmed = false;
        let best = -Infinity;
        const found = [];
        for (const { p } of result.moves) {
          const floor = best - SLACK;
          const v = afterMove(s, c, p, depth - 1, floor, Infinity);
          found.push({ p, v, atMost: v <= floor });
          best = Math.max(best, v);
        }
        found.sort((a, b) => b.v - a.v);
        result = { moves: found, depth, solved: !estimated && !trimmed };
        // Going deeper is pointless once every line ends the game: look at more moves.
        if (estimated) depth++;
        else moveLimit *= 2;
      }
    } catch (e) {
      if (!(e instanceof TimeUp)) throw e;
    }
    return result;
  }

  // For a solved position: how many of the opponent's replies to p keep `c` from
  // doing better than `value`. Null if `c` moves again, or time ran out.
  function holdingReplies(s, c, p, value) {
    const next = s.slice();
    fast.play(next, c, p);
    if (fast.nextMover(next, c) !== 1 - c) return null;
    moveLimit = Infinity; // the counts must be exact
    try {
      const replies = ordered(next, 1 - c, Infinity);
      const holds = replies.filter((r) => afterMove(next, 1 - c, r.p, Infinity, -value - 0.2, -value - 0.1) > -value - 0.15);
      return { total: replies.length, holds: holds.map((r) => r.p) };
    } catch (e) {
      if (e instanceof TimeUp) return null;
      throw e;
    }
  }

  return { analyse, holdingReplies };
}

export function defaultWidth(legalMoves) {
  if (legalMoves > 400) return 14;
  if (legalMoves > 120) return 20;
  if (legalMoves > 60) return 40;
  return Infinity;
}

// ---- command line ----------------------------------------------------------

function parseArgs(args) {
  const opts = { time: 30, top: 8, width: null, moves: [], replies: false, file: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--replies') opts.replies = true;
    else if (a === '--move') opts.moves.push(squaresKey(args[++i] ?? ''));
    else if (['--time', '--top', '--width'].includes(a)) {
      const n = Number(args[++i]);
      if (!(n > 0)) throw new Error(`${a} needs a number above 0`);
      opts[a.slice(2)] = n;
    } else if (a.startsWith('--') || opts.file) throw new Error(`unexpected argument: ${a}`);
    else opts.file = a;
  }
  if (!opts.file) throw new Error('Usage: analyze.js <game.txt> [--time 30] [--top 8] [--width n] [--move "A1 A2"] [--replies]');
  return opts;
}

const resultText = (margin) => (margin === 0 ? 'draw' : `${margin > 0 ? 'win' : 'loss'} by ${Math.abs(margin)}`);

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { state, toMove: c } = readGame(fs.readFileSync(opts.file, 'utf8'));
  console.log(`Squares left: Light ${fast.remaining(state, 0)}, Dark ${fast.remaining(state, 1)}`);
  if (c === -1) {
    console.log('The game is over.');
    return;
  }
  const buf = new Int32Array(4000);
  const legal = Array.from(buf.subarray(0, fast.legalPlacements(state, c, buf)));
  let only = null;
  if (opts.moves.length) {
    only = legal.filter((p) => opts.moves.includes(squaresKey(placement(c, p).cells.map(squareName).join(' '))));
    if (only.length < opts.moves.length) throw new Error('a --move is not legal here');
  }
  const search = createSearch({ seconds: opts.time, width: opts.width ?? defaultWidth(legal.length) });
  const { moves, depth, solved } = search.analyse(state, c, { only });
  console.log(
    `${c === 0 ? 'Light' : 'Dark'} to move, ${legal.length} legal moves, ` +
      (solved ? 'solved' : `searched ${depth} moves deep (estimates, in squares)`),
  );

  const threat = (s, who) => {
    const t = fast.findThreats(s, who, MIN_THREAT)[0];
    return t ? `${t.gain} by ${placementText(who, t.p)}` : 'none';
  };
  for (const { p, v, atMost } of moves.slice(0, opts.top)) {
    const after = state.slice();
    fast.play(after, c, p);
    const score = solved ? resultText(Math.round(v / FINAL)) : v.toFixed(2);
    console.log(`\n${placementText(c, p)}: ${score}${atMost ? ' or worse' : ''}`);
    const gain = fast.gainOf(state, c, p);
    if (gain >= 1) console.log(`  gains ${gain} by claiming or capturing`);
    console.log(`  threatens ${threat(after, c)}; opponent threatens ${threat(after, 1 - c)}`);
    if (opts.replies && solved && v === moves[0].v) {
      const r = search.holdingReplies(state, c, p, v);
      if (r) {
        const some = r.holds.slice(0, 5).map((q) => placementText(1 - c, q)).join('; ');
        console.log(`  ${r.holds.length} of ${r.total} replies hold: ${some}${r.holds.length > 5 ? '; ...' : ''}`);
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
