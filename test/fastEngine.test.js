import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, cathedralMoves, buildingMoves, applyMove, cloneState, hasLegalMove, scoreStock } from '../src/ai/moves.js';
import { evaluate } from '../src/ai/features.js';
import { WEIGHTS } from '../src/ai/agents.js';
import { makeRng } from '../src/ai/rng.js';
import * as fast from '../src/ai/fastEngine.js';

const key = (m) => `${m.pieceId}/${m.oi}/${m.ox}/${m.oy}`;

// The pieces sit in the slots in any order, so compare them sorted.
function canonical(s) {
  const a = Array.from(s);
  const slots = a.splice(fast.STATE_SIZE - 28);
  return [a, slots.slice(0, 14).sort((x, y) => x - y), slots.slice(14).sort((x, y) => x - y)];
}

test('the fast engine agrees with logic.js on every position of random games', () => {
  const buf = new Int32Array(4000);
  let captures = 0;
  let cathedralCaptures = 0;
  let claims = 0;
  for (let game = 0; game < 300; game++) {
    const rng = makeRng(game + 1);
    const slow = initialState();
    applyMove(slow, 'light', rng.pick(cathedralMoves(slow)));
    const s = fast.fromSnapshot(slow);
    let c = 1;
    for (;;) {
      const color = fast.COLORS[c];
      const moves = buildingMoves(slow, color);
      const n = fast.legalPlacements(s, c, buf);
      const table = fast.TABLES[c].list;
      const fastKeys = Array.from(buf.subarray(0, n), (p) => `${fast.TYPES[table[p].type]}/${table[p].oi}/${table[p].ox}/${table[p].oy}`);
      assert.deepEqual(fastKeys.slice().sort(), moves.map(key).sort());
      assert.equal(fast.canMove(s, c), moves.length > 0);

      // Prefer moves near the player's own walls now and then: random play
      // alone closes few pockets.
      let move = rng.pick(moves);
      if (rng() < 0.6) {
        let best = -Infinity;
        for (let t = 0; t < 12; t++) {
          const m = rng.pick(moves);
          const after = cloneState(slow);
          applyMove(after, color, m);
          const v = evaluate(after, color, WEIGHTS.spacious);
          if (v > best) [best, move] = [v, m];
        }
      }
      const captured = applyMove(slow, color, move);
      captures += captured.length;
      cathedralCaptures += captured.filter((x) => x.kind === 'cathedral').length;
      fast.play(s, c, buf[fastKeys.indexOf(key(move))]);
      assert.deepEqual(canonical(s), canonical(fast.fromSnapshot(slow)), `game ${game}`);
      for (const k of [0, 1]) {
        assert.equal(fast.remaining(s, k), scoreStock(slow.stock[fast.COLORS[k]]));
        const want = evaluate(slow, fast.COLORS[k], WEIGHTS.greedy);
        assert.ok(Math.abs(fast.evaluateFor(s, k, WEIGHTS.greedy) - want) < 1e-9);
      }
      if (slow.board.owner.flat().some((o, i) => o && !slow.board.cells.flat()[i])) claims++;

      const next = fast.nextMover(s, c);
      const opp = fast.COLORS[1 - c];
      const want = hasLegalMove(slow.board, opp, slow.stock[opp]) ? 1 - c : hasLegalMove(slow.board, color, slow.stock[color]) ? c : -1;
      assert.equal(next, want);
      if (next === -1) break;
      c = next;
    }
  }
  // The comparison is only worth something if the hard rules came up.
  assert.ok(captures > 50 && cathedralCaptures > 5 && claims > 500, JSON.stringify({ captures, cathedralCaptures, claims }));
});

test('evaluateMoves matches evaluating each move after playing it', () => {
  const buf = new Int32Array(4000);
  const out = new Float64Array(4000);
  for (let game = 0; game < 40; game++) {
    const rng = makeRng(game + 900);
    const slow = initialState();
    applyMove(slow, 'light', rng.pick(cathedralMoves(slow)));
    const s = fast.fromSnapshot(slow);
    for (let c = 1; c !== -1; ) {
      const n = fast.legalPlacements(s, c, buf);
      fast.evaluateMoves(s, c, buf, n, WEIGHTS.greedy, out);
      let best = 0;
      for (let i = 0; i < n; i++) {
        const after = s.slice();
        fast.play(after, c, buf[i]);
        assert.ok(Math.abs(out[i] + fast.evaluateFor(after, 1 - c, WEIGHTS.greedy)) < 1e-9);
        if (out[i] > out[best]) best = i;
      }
      const p = rng() < 0.5 ? buf[best] : buf[rng.int(n)];
      fast.play(s, c, p);
      c = fast.nextMover(s, c);
    }
  }
});
