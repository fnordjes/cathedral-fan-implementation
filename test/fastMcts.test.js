import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playGame } from '../src/ai/simulate.js';
import { initialState, cathedralMoves, buildingMoves, applyMove } from '../src/ai/moves.js';
import { randomAgent } from '../src/ai/agents.js';
import { fastMctsAgent } from '../src/ai/fastMcts.js';

const fixed = (seed) => fastMctsAgent({ seed, timeMs: Infinity, simulations: 100 });

test('mcts-fast plays whole legal games and beats random', async () => {
  let wins = 0;
  for (let i = 0; i < 6; i++) {
    const light = i % 2 === 0;
    const bot = fixed(i + 1);
    const r = await playGame(light ? bot : randomAgent(i), light ? randomAgent(i) : bot);
    if (r.winner === (light ? 'light' : 'dark')) wins++;
  }
  assert.ok(wins >= 5, `won ${wins} of 6`);
});

test('mcts-fast repeats its moves for the same seed and playout count', async () => {
  const s = initialState();
  applyMove(s, 'light', cathedralMoves(s)[40]);
  const moves = buildingMoves(s, 'dark');
  assert.deepEqual(await fixed(7).act(s, 'dark', 'main', moves), await fixed(7).act(s, 'dark', 'main', moves));
});

test('mcts-fast keeps to its time limit', async () => {
  const s = initialState();
  applyMove(s, 'light', cathedralMoves(s)[40]);
  const moves = buildingMoves(s, 'dark');
  const bot = fastMctsAgent({ timeMs: 150 });
  await bot.act(s, 'dark', 'main', moves);
  const t = performance.now();
  await bot.act(s, 'dark', 'main', moves);
  const took = performance.now() - t;
  assert.ok(took >= 140 && took < 1000, `${took} ms`);
  assert.ok(bot.lastSimulations > 0);
  assert.throws(() => fastMctsAgent({ timeMs: Infinity }));
});
