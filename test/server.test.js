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

// Each of these once ended the server process (an exception in boardgame.io's
// socket handlers is an unhandled rejection) or got past its checks.
const move = (type, args, playerID = '0') => ({ type: 'MAKE_MOVE', payload: { type, args, playerID } });
const opening = move('placeCathedral', [0, 4, 4]);
const unprintable = { toString: 1 }; // throws when used as a string or property key
const HOSTILE = {
  'a move name inherited from Object': [['update', move('toString', []), 0, 'm', '0']],
  'a move name that is not a string': [['update', move(unprintable, []), 0, 'm', '0']],
  'an object as a coordinate': [['update', move('placeCathedral', [0, 4, unprintable]), 0, 'm', '0']],
  'move arguments that are not a list': [['update', move('placeCathedral', unprintable), 0, 'm', '0']],
  'an object as a piece ID': [
    ['update', opening, 0, 'm', '0'],
    ['update', move('placePiece', [unprintable, 0, 0, 0, 0], '1'), 1, 'm', '1'],
  ],
  'an object as the state ID': [['update', opening, unprintable, 'm', '0']],
  'an object as the match ID': [['sync', unprintable, null, ''], ['update', opening, 0, unprintable, '0'], ['chat', unprintable, { sender: '0' }]],
  'an object as the player ID': [['sync', 'm', unprintable, ''], ['update', opening, 0, 'm', unprintable]],
  'a different player in the action': [['update', move('placeCathedral', [0, 4, 4], unprintable), 0, 'm', '0']],
  'a seat named __proto__': [['sync', 'm', '__proto__']],
  'a second match on the same socket': [['sync', 'a', null, ''], ['sync', 'b', null, '']],
  'a match for three players': [
    ['sync', 'three', null, '', 3],
    ['update', opening, 0, 'three', '0'],
    ['update', move('placePiece', ['tavern', 0, 0, 0, 0], '1'), 1, 'three', '1'],
  ],
};

for (const [name, messages] of Object.entries(HOSTILE)) {
  test(`the server survives ${name}`, async () => {
    const server = bgioServer.Server({ games: [Cathedral], origins: [] });
    allowOnlyMoves(server, Cathedral.name);
    const running = await server.run(0);
    const url = `http://127.0.0.1:${running.appServer.address().port}/cathedral`;
    const connect = async () => {
      const socket = io(url, { transports: ['websocket'], forceNew: true });
      await once(socket, 'connect');
      return socket;
    };
    const sync = async (socket, ...args) => {
      const reply = once(socket, 'sync', { signal: AbortSignal.timeout(3000) });
      socket.emit('sync', ...args);
      return (await reply)[1];
    };
    const sockets = [];
    try {
      const good = await connect();
      sockets.push(good);
      await sync(good, 'm', null, '', 2);

      const bad = await connect();
      sockets.push(bad);
      for (const message of messages) bad.emit(...message);
      await new Promise((r) => setTimeout(r, 100));
      bad.close();
      await new Promise((r) => setTimeout(r, 50));

      // Players can still join and play, also in a match the sender touched.
      const later = await connect();
      sockets.push(later);
      const { state } = await sync(later, 'a', '0', '', 2);
      assert.equal(state.ctx.numPlayers, 2);
      const update = once(later, 'update', { signal: AbortSignal.timeout(3000) });
      later.emit('update', opening, 0, 'a', '0');
      assert.equal((await update)[1].ctx.phase, 'main');
      assert.equal({}.isConnected, undefined, 'Object.prototype is untouched');
    } finally {
      delete Object.prototype.isConnected;
      for (const s of sockets) s.close();
      server.kill(running);
    }
  });
}
