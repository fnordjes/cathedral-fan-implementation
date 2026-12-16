import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readGame, createSearch, placementText } from '../src/ai/analyze.js';
import * as fast from '../src/ai/fastEngine.js';

// A real game against mcts-fast; it ended in a 3-3 draw.
const GAME = `Cathedral: Light = computer (MCTS), Dark = you
1. Light Cathedral H7–J10 [I7 H8 I8 J8 I9 I10]
2. Dark Tower A4–C6 [C4 B5 C5 A6 B6]
3. Light Academy C1–E3 [D1 D2 E2 C3 D3]
4. Dark Infirmary A1–C3 [B1 A2 B2 C2 B3]
5. Light Infirmary F1–H3 [G1 F2 G2 H2 G3]
6. Dark Academy H2–J4 [J2 H3 I3 J3 I4]
7. Light Castle D7–F8 [D7 E7 F7 D8 F8]
8. Dark Castle C9–E10 [C9 D9 E9 C10 E10]
9. Light Tower H5–J7 [H5 I5 I6 J6 J7]
10. Dark Abbey F4–G6 [G4 F5 G5 F6]
11. Light Manor A7–C8 [B7 A8 B8 C8]
12. Dark Manor F8–G10 [G8 F9 G9 G10]
13. Light Abbey D4–E6 [D4 D5 E5 E6]
14. Dark Square E3–F4 [E3 F3 E4 F4]
15. Light Square A9–B10 [A9 B9 A10 B10]
16. Dark Bridge H1–J1 [H1 I1 J1]
17. Light Inn G6–H7 [G6 H6 H7]
18. Dark Inn C6–D7 [C6 D6 C7]
19. Light Inn A3–B4 [A3 A4 B4]
20. Dark Stable J4–J5 [J4 J5]
21. Light Stable J9–J10 [J9 J10]
22. Dark Stable H9–H10 [H9 H10]
23. Light Stable E1–F1 [E1 F1]
24. Dark Tavern A5 [A5]
25. Light Tavern C1 [C1]
26. Dark Tavern D10 [D10]
27. Light Tavern G7 [G7]
Draw (squares left: Light 3, Dark 3)`;
const upTo = (n) => GAME.split('\n').slice(0, n + 1).join('\n');

test('readGame replays a logged game, also with console noise around it', () => {
  const over = readGame(GAME);
  assert.equal(over.toMove, -1);
  assert.deepEqual([fast.remaining(over.state, 0), fast.remaining(over.state, 1)], [3, 3]);

  const { state, toMove } = readGame(upTo(9));
  assert.equal(toMove, 1);
  const noisy = `Board.jsx:149 ${upTo(4).split('\n').join('\nBoard.jsx:149 ')}\nThe whole game:\n\n${upTo(9)}`;
  assert.deepEqual(readGame(noisy).state, state);

  // What the analysis is for: Light could capture the Academy here.
  const [threat] = fast.findThreats(state, 0, 3);
  assert.equal(threat.gain, 17);
  assert.equal(placementText(0, threat.p), 'Stable G4 G5');
});

test('readGame rejects games it cannot replay', () => {
  assert.throws(() => readGame('hello'), /no moves found/);
  assert.throws(() => readGame(`${upTo(2)}\n3. Light Inn x [C4 C5 D5]`), /not a legal move here: 3\./);
  assert.throws(() => readGame(`${upTo(2)}\n3. Dark Tavern x [J1]`), /not a legal move here: 3\./);
});

// Plain minimax over every move, as the reference.
function bestMargin(s, c, seen = new Map()) {
  const key = `${c}|${s.join()}`;
  if (seen.has(key)) return seen.get(key);
  const buf = new Int32Array(4000);
  const n = fast.legalPlacements(s, c, buf);
  let best = -Infinity;
  for (let i = 0; i < n; i++) {
    const next = s.slice();
    fast.play(next, c, buf[i]);
    const mover = fast.nextMover(next, c);
    const v =
      mover === -1 ? fast.remaining(next, 1 - c) - fast.remaining(next, c) : mover === c ? bestMargin(next, c, seen) : -bestMargin(next, mover, seen);
    best = Math.max(best, v);
  }
  seen.set(key, best);
  return best;
}

test('analyse solves endgames and agrees with plain minimax', () => {
  for (const n of [21, 22, 23, 24]) {
    const { state, toMove } = readGame(upTo(n));
    const r = createSearch().analyse(state, toMove);
    assert.ok(r.solved);
    assert.equal(r.moves[0].v / 3 + 0, bestMargin(state, toMove) + 0, `after move ${n}`);
  }
});

test('analyse finds the only good moves, and which replies hold', () => {
  const { state, toMove } = readGame(upTo(19));
  const search = createSearch();
  const { moves, solved } = search.analyse(state, toMove);
  assert.ok(solved);
  const best = moves.filter((m) => m.v === moves[0].v);
  assert.equal(moves[0].v + 0, 0); // + 0 turns -0 into 0
  assert.deepEqual(best.map((m) => placementText(1, m.p)).sort(), ['Stable H9 H10', 'Stable J4 J5', 'Stable J9 J10']);
  const replies = search.holdingReplies(state, toMove, best[0].p, 0);
  assert.equal(replies.total, 16);
  assert.equal(replies.holds.length, 10);
});

test('a narrow search widens once it reaches the end of the game, until it is solved', () => {
  const { state, toMove } = readGame(upTo(19));
  const full = createSearch().analyse(state, toMove);
  const r = createSearch({ width: 1, seconds: 20 }).analyse(state, toMove);
  assert.ok(r.solved);
  assert.ok(r.depth <= 18, `depth ${r.depth} is deeper than the game can last`);
  assert.equal(r.moves[0].v + 0, full.moves[0].v + 0);
});

test('an unfinished search does not claim to be solved', () => {
  const early = readGame(upTo(9));
  const r = createSearch({ width: 5, seconds: 0.5 }).analyse(early.state, early.toMove);
  assert.equal(r.solved, false);
  assert.ok(r.depth >= 1 && r.moves.length > 200);
});
