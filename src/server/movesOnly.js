// Lets clients change a match only by making moves.
//
// boardgame.io's server applies any action the player whose turn it is sends:
// not just moves, but game events (endGame with a winner of the sender's choice,
// endPhase, ...) and even UPDATE / PATCH, which replace the match state. The
// game's `events: { endGame: false }` config does not help: it only hides the
// event from well-behaved clients and is never checked on the server. Cathedral
// needs moves only, so everything else is dropped before it reaches the rules.

export function allowOnlyMoves(server, gameName) {
  server.app._io.of(gameName).on('connection', (socket) => {
    socket.use(([event, action], next) => {
      if (event === 'update' && action?.type !== 'MAKE_MOVE') return; // dropped
      next();
    });
  });
}
