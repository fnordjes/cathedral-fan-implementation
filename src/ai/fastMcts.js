// Monte Carlo Tree Search on the bitboard engine, with a time limit.
//
// Same method as mcts.js in rollout mode (PUCT, greedy-formula priors, only the
// topK moves per node, "biggest piece that fits" playouts), but fast enough to
// search far more per move. Browser-safe: no Node APIs, no TensorFlow.
//
// topK and marginScale were chosen by matches at 2000 playouts per move, about
// what a second gives; see docs/ai-scoring-notes.md.

import * as fast from './fastEngine.js';
import { WEIGHTS } from './agents.js';
import { makeRng } from './rng.js';

const BUFFER = 4000; // more than one colour's placements
const EVAL_SCALE = 15;
const MIN_THREAT = 3; // squares; smaller gains are not worth a special look

// Piece types grouped by size, largest first.
const BY_SIZE = [...new Set(fast.SIZE_OF)]
  .sort((a, b) => b - a)
  .map((size) => fast.SIZE_OF.flatMap((s, type) => (s === size ? [type] : [])));

export function fastMctsAgent({
  timeMs = 1000, // stop after this long...
  simulations = Infinity, // ...or after this many playouts
  topK = 15,
  blockers = 4, // extra moves per node that take away the opponent's best threat
  blockAfter = 30, // visits before a node below the root looks for them
  cPuct = 1.5,
  priorTau = 0.4,
  marginScale = 8, // a playout counts as tanh(margin / marginScale); 0: win/draw/loss
  sharedFirst = true, // playouts fill shared space before the mover's own territory
  weights = WEIGHTS.greedy,
  seed = 1,
  name = 'mcts-fast',
} = {}) {
  if (!Number.isFinite(timeMs) && !Number.isFinite(simulations)) {
    throw new Error('fastMctsAgent needs a time or a simulation limit');
  }
  const rng = makeRng(seed);
  const moves = new Int32Array(BUFFER);
  const values = new Float64Array(BUFFER);
  const play = new Int32Array(fast.STATE_SIZE);
  const after = new Int32Array(fast.STATE_SIZE);

  // Result for light: +1 / 0 / -1, or graded by the margin.
  function result(s) {
    const margin = fast.remaining(s, 1) - fast.remaining(s, 0);
    return marginScale ? Math.tanh(margin / marginScale) : Math.sign(margin);
  }

  // A random placement of the largest piece size that still fits, or -1. Own
  // territory can wait, since the opponent cannot build there: it is used only
  // once no piece of any size fits in shared space. Playouts that use it earlier
  // misjudge the race for the last shared gaps and the worth of a claim.
  function bigMove(s, c) {
    const { first } = fast.TABLES[c];
    let own = -1; // for the largest size that fits only in our own territory
    for (const group of BY_SIZE) {
      let total = 0;
      for (const type of group) if (fast.countOf(s, c, type)) total += first[type + 1] - first[type];
      if (!total) continue;
      for (let t = 0; t < 12; t++) {
        let k = rng.int(total);
        for (const type of group) {
          if (!fast.countOf(s, c, type)) continue;
          const len = first[type + 1] - first[type];
          if (k < len) {
            const p = first[type] + k;
            if (fast.isLegal(s, c, p) && !(sharedFirst && fast.usesOwnTerritory(s, c, p))) return p;
            break;
          }
          k -= len;
        }
      }
      let n = 0;
      for (const type of group) n = fast.legalOfType(s, c, type, moves, n);
      if (!n) continue;
      if (!sharedFirst) return moves[rng.int(n)];
      const any = moves[rng.int(n)];
      let shared = 0;
      for (let i = 0; i < n; i++) if (!fast.usesOwnTerritory(s, c, moves[i])) moves[shared++] = moves[i];
      if (shared) return moves[rng.int(shared)];
      if (own < 0) own = any;
    }
    return own;
  }

  function playout(state, toMove) {
    play.set(state);
    let c = toMove;
    for (let passed = false; ; c = 1 - c) {
      const p = bigMove(play, c);
      if (p >= 0) {
        fast.play(play, c, p);
        passed = false;
      } else if (passed) {
        return result(play); // neither side can move
      } else {
        passed = true;
      }
    }
  }

  const makeNode = (state, toMove) => ({ state, toMove, moves: null, v: null, P: null, N: null, W: null, children: null, total: 0, blocked: false });

  function expand(node) {
    const { state, toMove } = node;
    const n = fast.legalPlacements(state, toMove, moves);
    fast.evaluateMoves(state, toMove, moves, n, weights, values);

    // Keep the topK best. Early on every placement of a 5-square piece rates the
    // same, so ties are broken at random rather than by list order.
    const keep = [];
    for (let i = 0; i < n; i++) {
      const v = values[i] + rng() * 1e-6;
      if (keep.length === topK && v <= keep[topK - 1].v) continue;
      let at = keep.length;
      while (at > 0 && keep[at - 1].v < v) at--;
      keep.splice(at, 0, { p: moves[i], v });
      if (keep.length > topK) keep.pop();
    }
    node.moves = keep.map((k) => k.p);
    node.v = keep.map((k) => k.v);
    setPriors(node);
    node.N = new Array(keep.length).fill(0);
    node.W = new Array(keep.length).fill(0);
    node.children = new Array(keep.length).fill(null);
  }

  function setPriors(node) {
    const q = node.v.map((v) => Math.tanh(v / EVAL_SCALE));
    const top = Math.max(...q);
    const exps = q.map((v) => Math.exp((v - top) / priorTau));
    const sum = exps.reduce((a, b) => a + b, 0);
    node.P = exps.map((e) => e / sum);
  }

  // The greedy formula rates the board right after a move, so it gives nothing
  // for stopping the opponent's next claim or capture, and such moves often miss
  // the topK. Add the best of them, so the search can weigh blocking against
  // claiming; it still decides by the playouts.
  function addBlockers(node) {
    node.blocked = true;
    const { state, toMove } = node;
    const opp = 1 - toMove;
    const threats = fast.findThreats(state, opp, MIN_THREAT);
    if (!threats.length) return;
    const area = fast.threatArea(state, opp, threats[0].p);
    const n = fast.legalPlacements(state, toMove, moves);
    let m = 0;
    for (let i = 0; i < n; i++) if (fast.usesArea(toMove, moves[i], area)) moves[m++] = moves[i];
    fast.evaluateMoves(state, toMove, moves, m, weights, values);
    const found = [];
    for (let i = 0; i < m; i++) {
      after.set(state);
      fast.play(after, toMove, moves[i]);
      let left = 0; // the opponent's best gain that remains
      for (const t of threats) {
        if (left >= t.gain) break;
        left = Math.max(left, fast.gainOf(after, opp, t.p));
      }
      const saved = threats[0].gain - left;
      if (saved >= MIN_THREAT - 1) found.push({ p: moves[i], v: values[i] + saved + rng() * 1e-6 });
    }
    found.sort((a, b) => b.v - a.v);
    let added = 0;
    for (const { p, v } of found) {
      if (added === blockers) break;
      if (node.moves.includes(p)) continue;
      node.moves.push(p);
      node.v.push(v);
      node.N.push(0);
      node.W.push(0);
      node.children.push(null);
      added++;
    }
    if (added) setPriors(node);
  }

  function select(node) {
    const explore = cPuct * Math.sqrt(Math.max(1, node.total));
    let best = 0;
    let bestScore = -Infinity;
    for (let a = 0; a < node.moves.length; a++) {
      const n = node.N[a];
      const score = (n ? node.W[a] / n : 0) + (explore * node.P[a]) / (1 + n);
      if (score > bestScore) {
        bestScore = score;
        best = a;
      }
    }
    return best;
  }

  function simulate(root) {
    const nodes = [];
    const edges = [];
    let node = root;
    let light; // the value for light
    for (;;) {
      if (node.toMove === -1) {
        light = result(node.state);
        break;
      }
      if (!node.moves) {
        expand(node);
        light = playout(node.state, node.toMove);
        break;
      }
      if (blockers && !node.blocked && (node === root || node.total >= blockAfter)) addBlockers(node);
      const a = select(node);
      nodes.push(node);
      edges.push(a);
      if (!node.children[a]) {
        const state = node.state.slice();
        fast.play(state, node.toMove, node.moves[a]);
        node.children[a] = makeNode(state, fast.nextMover(state, node.toMove));
      }
      node = node.children[a];
    }
    for (let i = 0; i < nodes.length; i++) {
      const a = edges[i];
      nodes[i].N[a]++;
      nodes[i].total++;
      nodes[i].W[a] += nodes[i].toMove === 0 ? light : -light;
    }
  }

  return {
    name,
    lastSimulations: 0,
    async act(state, color, phase, legal) {
      if (phase === 'placeCathedral') return rng.pick(legal);
      if (legal.length === 1) return legal[0];
      const c = fast.COLORS.indexOf(color);
      const root = makeNode(fast.fromSnapshot(state), c);
      const end = performance.now() + timeMs;
      let sims = 0;
      do simulate(root);
      while (++sims < simulations && performance.now() < end);
      this.lastSimulations = sims;
      this.lastShortlist = root.moves.slice(); // placements searched, for tests and analysis

      let best = -1;
      let bestScore = -Infinity;
      for (let a = 0; a < root.moves.length; a++) {
        const score = root.N[a] ? root.W[a] / root.N[a] : -Infinity;
        if (score > bestScore) {
          bestScore = score;
          best = a;
        }
      }
      const m = fast.TABLES[c].list[root.moves[Math.max(0, best)]];
      const id = fast.TYPES[m.type];
      return legal.find((l) => l.pieceId === id && l.oi === m.oi && l.ox === m.ox && l.oy === m.oy);
    },
  };
}
