// Build any agent by name — shared by the CLI tools (tournament.js, netbot.js).
//
// Agents: random | greedy | aggressive | spacious   (pure JS, from agents.js)
//         mcts-fast                                 (MCTS on the bitboard engine)
//         mcts-r | mcts-h                           (MCTS, no model)
//         neural | mcts                             (need a trained model in netDir)
//
// Options: sims (MCTS simulations, default 80), rollout ('big' | 'random' |
// 'greedy', playout policy for mcts-r, default 'big'), topK (candidate moves
// per node: default 5 for mcts-r, 15 for mcts-fast; 0 = keep all). mcts-fast thinks for `time` ms
// per move (default 1000), or for exactly `sims` playouts when that is given.

import { makeAgent } from './agents.js';
import { loadNeuralAgent, modelExists } from './neuralNet.js';
import { mctsHeuristicAgent, mctsRolloutAgent } from './mcts.js';
import { fastMctsAgent } from './fastMcts.js';
import { loadMctsAgent } from './mctsNet.js';

export async function buildAgent(name, seed, netDir, { sims, time, rollout = 'big', topK, stuck } = {}) {
  if (name === 'mcts-fast') {
    const opts = sims ? { seed, timeMs: Infinity, simulations: Number(sims) } : { seed, timeMs: Number(time) || 1000 };
    if (topK !== undefined) opts.topK = Number(topK) || Infinity; // 0 => all moves
    return fastMctsAgent(opts);
  }
  const simulations = Number(sims ?? 80);
  if (name === 'mcts-r') {
    const opts = { seed, simulations, policy: rollout };
    if (topK !== undefined) opts.topK = Number(topK) || null; // 0 => all moves
    if (stuck !== undefined) opts.stuck = Number(stuck);
    return mctsRolloutAgent(opts);
  }
  if (name === 'mcts-h') return mctsHeuristicAgent({ seed, simulations });
  if (name === 'neural' || name === 'mcts') {
    if (!modelExists(netDir)) throw new Error(`no model at ${netDir} — train one first: npm run train`);
    if (name === 'mcts') return loadMctsAgent(netDir, { seed, simulations });
    return loadNeuralAgent(netDir, { seed });
  }
  return makeAgent(name, { seed });
}
