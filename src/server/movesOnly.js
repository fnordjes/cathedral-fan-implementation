// Lets clients change a match only by making well-formed moves.
//
// boardgame.io's server applies any action the player whose turn it is sends:
// not just moves, but game events (endGame with a winner of the sender's choice,
// endPhase, ...) and even UPDATE / PATCH, which replace the match state. The
// game's `events: { endGame: false }` config does not help: it only hides the
// event from well-behaved clients and is never checked on the server.
//
// It also does not check the messages themselves, and an exception in one of its
// socket handlers is an unhandled rejection that ends the process and every
// match in it. So only the messages the Cathedral client sends get through, in
// exactly the shape it sends them; everything else is dropped. Whether a move is
// legal is still up to the rules.

const MOVES = ['placeCathedral', 'placePiece'];
const SEATS = ['0', '1'];
const NUM_PLAYERS = 2;

const isMoveArg = (v) => typeof v === 'string' || Number.isFinite(v);

function isMove([action, stateID, matchID, playerID]) {
  const move = action?.payload;
  return (
    action?.type === 'MAKE_MOVE' &&
    MOVES.includes(move?.type) &&
    Array.isArray(move.args) &&
    move.args.every(isMoveArg) &&
    SEATS.includes(playerID) &&
    move.playerID === playerID &&
    Number.isInteger(stateID) &&
    typeof matchID === 'string'
  );
}

// Spectators have no player ID.
function isSync([matchID, playerID]) {
  return typeof matchID === 'string' && (playerID == null || SEATS.includes(playerID));
}

export function allowOnlyMoves(server, gameName) {
  server.app._io.of(gameName).on('connection', (socket) => {
    let joined = null; // the match this socket has synced
    socket.use((message, next) => {
      const [event, ...args] = message;
      if (event === 'update') {
        if (isMove(args)) next();
      } else if (event === 'sync' && isSync(args)) {
        // One match per socket: boardgame.io loses track of a socket that syncs
        // a second one before the first is done. The lobby opens a new client
        // (and socket) for every match.
        const [matchID, playerID, credentials] = args;
        if (joined !== null && joined !== matchID) return;
        joined = matchID;
        // A sync creates a missing match, with as many seats as it asks for.
        message.splice(1, message.length, matchID, playerID, credentials, NUM_PLAYERS);
        next();
      }
    });
  });
}
