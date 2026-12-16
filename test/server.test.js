import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import bgioServer from 'boardgame.io/dist/cjs/server.js';
import { Cathedral } from '../src/game/cathedral.js';
import { allowOnlyMoves } from '../src/server/movesOnly.js';

// socket.io-client is boardgame.io's dependency, so resolve it from there.
const require = createRequire(createRequire(import.meta.url).resolve('boardgame.io/dist/cjs/server.js'));
const { io } = require('socket.io-client');

test('the server accepts moves and drops every other client action', async () => {
  const server = bgioServer.Server({ games: [Cathedral], origins: [] });
  allowOnlyMoves(server, Cathedral.name);
  const running = await server.run(0);
  const url = `http://127.0.0.1:${running.appServer.address().port}`;
  const post = async (path, body) => {
    const res = await fetch(`${url}/games/cathedral/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.json();
  };
  const { matchID } = await post('create', { numPlayers: 2 });
  const { playerCredentials: credentials } = await post(`${matchID}/join`, { playerID: '0', playerName: 'light' });
  const stateNow = async () => (await server.db.fetch(matchID, { state: true })).state;

  const socket = io(`${url}/cathedral`, { transports: ['websocket'] });
  try {
    await once(socket, 'connect');
    const send = (type, payload, extra = {}) =>
      socket.emit('update', { type, payload: { playerID: '0', credentials, ...payload }, ...extra }, 0, matchID, '0');

    const start = await stateNow();
    send('GAME_EVENT', { type: 'endGame', args: [{ winner: '0' }] });
    send('GAME_EVENT', { type: 'endPhase', args: [] });
    send('UPDATE', {}, { state: { ...start, ctx: { ...start.ctx, gameover: { winner: '0' } } } });
    send('PATCH', {}, { patch: [{ op: 'replace', path: '/G/cathedralPlaced', value: true }] });
    socket.emit('update', null, 0, matchID, '0');
    // A malformed move is rejected by the rules and must not stop the server.
    send('MAKE_MOVE', { type: 'placeCathedral', args: [0, 4, 0.5] });

    // Messages arrive in order, so once this legal move is in, all the others
    // have been handled. It also needs the untouched state ID 0 to be accepted.
    send('MAKE_MOVE', { type: 'placeCathedral', args: [0, 4, 4] });
    let state;
    for (let i = 0; i < 100; i++) {
      state = await stateNow();
      if (state._stateID !== 0) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(state.ctx.gameover, undefined);
    assert.equal(state.G.history.length, 1);
    assert.equal(state.G.history[0].pieceId, 'cathedral');
    assert.equal(state.ctx.phase, 'main');
  } finally {
    socket.close();
    server.kill(running);
  }
});
