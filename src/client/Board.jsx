import React, { useState, useEffect, useRef, useMemo } from 'react';
import { pieceOrientations, PIECE_NAMES, ROSTER, pieceSize } from '../game/pieces.js';
import { canPlaceCells } from '../game/logic.js';
import { buildingMoves, cathedralMoves } from '../ai/moves.js';
import { PLAYER_COLOR } from '../game/cathedral.js';
import { buildLog, gameText, moveText, playersText, squaresLabel } from './moveLog.js';

const SIZE = 10;
const COLS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];

// Small visual of a piece shape, used in the tray and orientation preview.
function PieceGlyph({ shape, color, cell = 14 }) {
  const w = Math.max(...shape.map((c) => c[0])) + 1;
  const h = Math.max(...shape.map((c) => c[1])) + 1;
  const set = new Set(shape.map(([x, y]) => `${x},${y}`));
  const rows = [];
  for (let y = 0; y < h; y++) {
    const cells = [];
    for (let x = 0; x < w; x++) {
      const on = set.has(`${x},${y}`);
      cells.push(
        <div
          key={x}
          className={`glyph-cell ${on ? 'on ' + color : 'off'}`}
          style={{ width: cell, height: cell }}
        />,
      );
    }
    rows.push(
      <div key={y} className="glyph-row">
        {cells}
      </div>,
    );
  }
  return <div className="glyph">{rows}</div>;
}

function MoveLog({ history, onHighlight }) {
  const rows = useMemo(() => buildLog(history || []), [history]);
  return (
    <div className="move-log">
      <h4>Moves</h4>
      {rows.length === 0 ? (
        <p className="muted small">No moves yet.</p>
      ) : (
        <ol className="log-list" onMouseLeave={() => onHighlight(null)}>
          {rows.map((r) => (
            <li key={r.n} className="log-row">
              <div className="log-move" onMouseEnter={() => onHighlight({ cells: r.cells, kind: 'move' })}>
                <span className="log-n">{r.n}.</span>
                <span className={`log-dot ${r.color}`} />
                <span>
                  {r.who} {r.piece} <span className="muted">{r.where}</span>
                </span>
              </div>
              {r.captures.map((c, k) => (
                <div
                  key={k}
                  className="log-capture"
                  onMouseEnter={() => onHighlight({ cells: c.cells, kind: 'capture' })}
                >
                  ✕ captured {c.name}
                  {c.cells.length > 0 && <span className="muted"> ({squaresLabel(c.cells)})</span>}
                </div>
              ))}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// Read-only view of the pieces one side still has to place.
function StockView({ title, stock, color }) {
  const counts = {};
  for (const p of stock) counts[p.id] = (counts[p.id] || 0) + 1;
  return (
    <div className="stock-view">
      <h4>
        {title} <span className="muted">({scoreOf(stock)} sq left)</span>
      </h4>
      <div className="stock-grid">
        {Object.keys(ROSTER).map((id) => {
          const count = counts[id] || 0;
          return (
            <div key={id} className={`stock-piece ${count === 0 ? 'empty' : ''}`} title={PIECE_NAMES[id]}>
              <PieceGlyph shape={pieceOrientations(id, color)[0]} color={color} cell={7} />
              <span className="tray-name">
                {PIECE_NAMES[id]}
                {count > 1 && <> ×{count}</>}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function scoreOf(stock) {
  return stock.reduce((s, p) => s + (p.size ?? pieceSize(p.id)), 0);
}

export default function CathedralBoard({
  G,
  ctx,
  moves,
  playerID,
  isActive,
  isConnected,
  matchData,
  aiColor = null, // '0' or '1' => that seat is played by the local AI
  humanColor = null, // colour the human controls in AI mode
  aiMoves = null, // move dispatcher for the AI seat (its own client)
  aiOpponent = 'greedy', // which agent the worker runs: 'greedy' | 'mcts-fast'
  aiLabel = 'greedy', // shown in the status line
}) {
  const aiMode = !!aiColor;
  const aiColorName = aiColor ? PLAYER_COLOR[aiColor] : null;
  const myColor = humanColor || PLAYER_COLOR[playerID] || null; // null => spectator
  const phase = ctx.phase;
  const isCathedralPhase = phase === 'placeCathedral';
  // During the opening Light can only place the Cathedral, so it stays selected.
  const mustPlaceCathedral = isCathedralPhase && myColor === 'light';
  // Whose turn input is enabled for: framework `isActive` online, else our own
  // turn check in local AI mode.
  const myActive = aiMode
    ? PLAYER_COLOR[ctx.currentPlayer] === myColor && !ctx.gameover
    : isActive;

  const [selected, setSelected] = useState(null); // 'cathedral' | { id, instance }
  const [orientation, setOrientation] = useState(0);
  const [hover, setHover] = useState(null); // { x, y }
  const [logHl, setLogHl] = useState(null); // { cells, kind } hovered in the move log

  // Auto-select the Cathedral for Light during the opening.
  useEffect(() => {
    if (isCathedralPhase && myColor === 'light') {
      setSelected('cathedral');
      setOrientation(0);
    } else if (!isCathedralPhase && selected === 'cathedral') {
      setSelected(null);
    }
  }, [isCathedralPhase, myColor]); // eslint-disable-line

  // Rotate with the R key.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'r' && e.key !== 'R') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return; // leave browser shortcuts alone
      const t = e.target;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      setOrientation((o) => o + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Log the game to the browser console, for copying: each move as it is played,
  // and the whole game as one block when it ends.
  const logged = useRef({ moves: 0, over: false });
  useEffect(() => {
    const history = G.history || [];
    const log = logged.current;
    const nameOf = (seat) => {
      if (aiMode) return seat === aiColor ? `computer (${aiLabel})` : 'you';
      const name = matchData?.find((p) => String(p.id) === seat)?.name || 'open seat';
      return seat === playerID ? `${name} (you)` : name;
    };
    const players = { light: nameOf('0'), dark: nameOf('1') };
    if (history.length < log.moves) Object.assign(log, { moves: 0, over: false }); // another match
    if (log.moves === 0 && history.length > 0) console.log(playersText(players));
    for (const row of buildLog(history).reverse().slice(log.moves)) console.log(moveText(row));
    log.moves = history.length;
    if (ctx.gameover && !log.over) {
      log.over = true;
      console.log(`Game over. The whole game:\n\n${gameText(history, players, ctx.gameover)}`);
    }
  }, [G.history, ctx.gameover]); // eslint-disable-line

  // Local AI opponent. It runs in a Web Worker so a slow search (MCTS) does
  // not freeze the page. One worker per board, i.e. per game.
  const workerRef = useRef(null);
  const reqId = useRef(0);
  const [aiError, setAiError] = useState(null);
  const [aiAttempt, setAiAttempt] = useState(0); // bumped to retry with a new worker
  // Random per board, so the computer plays differently each game.
  const [aiSeed] = useState(() => Math.floor(Math.random() * 2 ** 32));
  useEffect(() => {
    if (!aiColor) return undefined;
    const w = new Worker(new URL('./aiWorker.js', import.meta.url), { type: 'module' });
    workerRef.current = w;
    // Fires when the worker cannot be loaded or crashes; no reply comes then.
    w.onerror = (e) => setAiError(e.message || 'could not start');
    w.onmessageerror = () => setAiError('unreadable reply');
    return () => {
      w.terminate();
      workerRef.current = null;
    };
  }, [aiColor, aiAttempt]);

  // When it's the AI seat's turn, ask the worker for a move and play it via
  // the AI seat's client. A request is abandoned if the turn changes or the
  // game is torn down before the answer arrives.
  useEffect(() => {
    const worker = workerRef.current;
    if (!worker || ctx.gameover || ctx.currentPlayer !== aiColor) return undefined;
    const color = PLAYER_COLOR[aiColor];
    const dispatch = aiMoves || moves;
    const state = {
      board: G.board,
      stock: G.stock,
      placedCount: G.placedCount,
      cathedralPlaced: G.cathedralPlaced,
    };
    const opening = ctx.phase === 'placeCathedral';
    const legal = opening ? cathedralMoves(state) : buildingMoves(state, color);
    if (!legal.length) return undefined;

    const id = ++reqId.current;
    const started = Date.now();
    let cancelled = false;
    let timer = null;
    const onMessage = (e) => {
      if (e.data.id !== id || cancelled) return;
      worker.removeEventListener('message', onMessage);
      if (e.data.error) {
        setAiError(e.data.error);
        return;
      }
      const m = e.data.move;
      // Keep a short pause so even an instant answer doesn't feel abrupt.
      timer = setTimeout(() => {
        if (cancelled) return;
        if (opening) dispatch.placeCathedral(m.oi, m.ox, m.oy);
        else dispatch.placePiece(m.pieceId, m.instance, m.oi, m.ox, m.oy);
      }, Math.max(0, 450 - (Date.now() - started)));
    };
    worker.addEventListener('message', onMessage);
    worker.postMessage({
      id,
      agent: aiOpponent,
      seed: aiSeed,
      state,
      color: opening ? 'light' : color,
      phase: opening ? 'placeCathedral' : 'main',
      moves: legal,
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      worker.removeEventListener('message', onMessage);
    };
    // eslint-disable-next-line
  }, [aiOpponent, aiColor, ctx.currentPlayer, ctx.turn, ctx.phase, ctx.gameover, aiAttempt]);

  const selColor = selected === 'cathedral' ? 'light' : myColor || 'light';
  const selId = selected === 'cathedral' ? 'cathedral' : selected?.id;
  const orients = selId ? pieceOrientations(selId, selColor) : null;
  const oIdx = orients ? orientation % orients.length : 0;
  const shape = orients ? orients[oIdx] : null;

  let preview = [];
  let previewLegal = false;
  if (shape && hover) {
    preview = shape.map(([x, y]) => [x + hover.x, y + hover.y]);
    previewLegal = canPlaceCells(G.board, selColor, preview);
  }
  const previewSet = new Set(preview.map(([x, y]) => `${x},${y}`));
  const onBoardPreview = preview.every(([x, y]) => x >= 0 && x < SIZE && y >= 0 && y < SIZE);
  const logHlSet = new Set((logHl?.cells || []).map(([x, y]) => `${x},${y}`));

  // Drop the selection once no copy of that piece is left in stock (e.g. the
  // last Tavern was just placed), so the board stops previewing it.
  const myStock = myColor ? G.stock[myColor] : null;
  useEffect(() => {
    if (selected && selected !== 'cathedral' && !myStock?.some((p) => p.id === selected.id)) {
      setSelected(null);
    }
  }, [selected, myStock]);

  function handleCellClick(x, y) {
    if (!myActive || !selected || !shape) return;
    if (selected === 'cathedral') {
      moves.placeCathedral(oIdx, x, y);
    } else {
      // Resolve the concrete stock instance at click time: the one picked when
      // the piece was selected may have been placed since (pieces of the same
      // id are interchangeable), and captures can return instances to stock.
      const inst = myStock?.find((p) => p.id === selected.id);
      if (!inst) return;
      moves.placePiece(selected.id, inst.instance, oIdx, x, y);
    }
    setHover(null);
  }

  function retryAi() {
    setAiError(null);
    setAiAttempt((n) => n + 1);
  }

  function selectPiece(id) {
    if (!myColor || mustPlaceCathedral) return;
    if (!G.stock[myColor].some((p) => p.id === id)) return;
    setSelected({ id });
    setOrientation(0);
  }

  // ---- derived display ----
  const lightScore = scoreOf(G.stock.light);
  const darkScore = scoreOf(G.stock.dark);
  const currentColor = PLAYER_COLOR[ctx.currentPlayer];

  let turnMsg;
  if (ctx.gameover) {
    turnMsg = 'Game over';
  } else if (aiMode && currentColor === aiColorName) {
    turnMsg = aiError ? 'Computer has stopped' : 'Computer is thinking…';
  } else if (isCathedralPhase) {
    turnMsg = 'Light places the Cathedral';
  } else {
    turnMsg = `${currentColor === 'light' ? 'Light' : 'Dark'} to move`;
  }

  const otherColor = myColor === 'light' ? 'dark' : 'light';

  // remaining counts per piece id for my colour
  const myCounts = {};
  if (myColor) {
    for (const id of Object.keys(ROSTER)) myCounts[id] = 0;
    for (const p of G.stock[myColor]) myCounts[p.id] = (myCounts[p.id] || 0) + 1;
  }

  return (
    <div className="game">
      <div className="board-panel">
        <div className="status-line">
          <span className={`turn-pill ${ctx.gameover ? 'over' : currentColor}`}>{turnMsg}</span>
          {myColor && (
            <span className="you">
              You are <strong className={myColor}>{myColor}</strong>
            </span>
          )}
          {!myColor && <span className="you">Spectating</span>}
          {aiMode ? (
            <span className={`conn ${aiError ? 'bad' : 'ok'}`}>
              {aiError ? `● computer error: ${aiError}` : `● vs computer (${aiLabel})`}
              {aiError && <button onClick={retryAi}>Try again</button>}
            </span>
          ) : (
            <span className={`conn ${isConnected ? 'ok' : 'bad'}`}>
              {isConnected ? '● connected' : '● offline'}
            </span>
          )}
        </div>

        <div className="board-grid">
          <div className="corner" />
          {COLS.map((c) => (
            <div key={c} className="col-label">
              {c}
            </div>
          ))}
          {Array.from({ length: SIZE }).map((_, y) => (
            <React.Fragment key={y}>
              <div className="row-label">{y + 1}</div>
              {Array.from({ length: SIZE }).map((_, x) => {
                const occ = G.board.cells[y][x];
                const owner = G.board.owner[y][x];
                const key = `${x},${y}`;
                const inPreview = previewSet.has(key);
                let cls = 'cell';
                if (occ?.kind === 'building') cls += ` b-${occ.color}`;
                else if (occ?.kind === 'cathedral') cls += ' b-cathedral';
                else if (owner) cls += ` claim-${owner}`;
                if (inPreview && onBoardPreview) cls += previewLegal ? ' prev-ok' : ' prev-bad';
                if (logHlSet.has(key)) cls += logHl.kind === 'capture' ? ' log-hl-capture' : ' log-hl';
                return (
                  <div
                    key={x}
                    className={cls}
                    onMouseEnter={() => setHover({ x, y })}
                    onMouseLeave={() => setHover((h) => (h && h.x === x && h.y === y ? null : h))}
                    onClick={() => handleCellClick(x, y)}
                    title={`${COLS[x]}${y + 1}`}
                  />
                );
              })}
            </React.Fragment>
          ))}
        </div>

        <div className="scores">
          <div className="score light">
            Light remaining: <strong>{lightScore}</strong> sq
          </div>
          <div className="score dark">
            Dark remaining: <strong>{darkScore}</strong> sq
          </div>
        </div>

        {ctx.gameover && (
          <div className="gameover">
            {ctx.gameover.draw ? (
              <strong>Draw.</strong>
            ) : (
              <strong>
                {ctx.gameover.winner === '0' ? 'Light' : 'Dark'} wins!
              </strong>
            )}
            {ctx.gameover.scores && (
              <span>
                {' '}
                (Light {ctx.gameover.scores.light} vs Dark {ctx.gameover.scores.dark} — lower wins)
              </span>
            )}
          </div>
        )}
      </div>

      <aside className="side-panel">
        {myColor ? (
          <>
            <h3>Your pieces ({myColor})</h3>
            <div className="tray">
              {Object.keys(ROSTER).map((id) => {
                const count = myCounts[id] || 0;
                const isSel = selected !== 'cathedral' && selected?.id === id;
                return (
                  <button
                    key={id}
                    className={`tray-piece ${isSel ? 'sel' : ''} ${count === 0 ? 'empty' : ''}`}
                    disabled={count === 0 || mustPlaceCathedral}
                    onClick={() => selectPiece(id)}
                    title={PIECE_NAMES[id]}
                  >
                    <PieceGlyph shape={pieceOrientations(id, myColor)[0]} color={myColor} cell={10} />
                    <span className="tray-name">{PIECE_NAMES[id]}</span>
                    <span className="tray-count">×{count}</span>
                  </button>
                );
              })}
            </div>

            <div className="controls">
              <h4>Selected</h4>
              {shape ? (
                <div className="sel-preview">
                  <PieceGlyph shape={shape} color={selColor} cell={16} />
                  <button className="rotate" onClick={() => setOrientation((o) => o + 1)}>
                    ⟳ Rotate (R)
                  </button>
                </div>
              ) : (
                <p className="muted">Pick a piece, rotate it, then click the board.</p>
              )}
              <p className="muted small">
                Pieces rotate but cannot be flipped. Hover the board to preview; green = legal.
              </p>
            </div>

            <StockView
              title={`Opponent's pieces (${otherColor})`}
              stock={G.stock[otherColor]}
              color={otherColor}
            />
          </>
        ) : (
          <>
            <div className="controls">
              <h3>Spectator</h3>
              <p className="muted">You are watching this match. Scores update live.</p>
            </div>
            <StockView title="Light's pieces" stock={G.stock.light} color="light" />
            <StockView title="Dark's pieces" stock={G.stock.dark} color="dark" />
          </>
        )}

        <MoveLog history={G.history} onHighlight={setLogHl} />

        <div className="howto">
          <h4>How to win</h4>
          <p className="muted small">
            Place all your buildings inside the city while blocking your opponent. Enclose empty
            space with your buildings + the wall to claim it; trap a lone enemy piece (or the
            Cathedral) to capture it. When neither side can move, the player with fewer leftover
            squares wins.
          </p>
        </div>
      </aside>
    </div>
  );
}
