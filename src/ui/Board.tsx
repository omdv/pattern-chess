import { Chess, type Square, type PieceSymbol } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Key } from '@lichess-org/chessground/types';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import '@lichess-org/chessground/assets/chessground.base.css';
import './board.css';

export interface BoardProps {
  fen: string;
  /** Called with a legal UCI move, including a promotion suffix when needed. */
  onMove: (uci: string) => void;
  orientation?: 'white' | 'black';
  disabled?: boolean;
  lastMove?: string;
  wrongMove?: string;
  review?: boolean;
  palette?: 'brown' | 'blue';
  pieceSet?: 'cburnett' | 'merida';
  coordinates?: boolean;
  animationMs?: number;
}

type Promotion = { from: Square; to: Square; choices: PieceSymbol[] };
const files = 'abcdefgh';
const names: Record<PieceSymbol, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

export function Board({ fen, onMove, orientation = 'white', disabled = false, lastMove, wrongMove, review = false, palette = 'brown', pieceSet = 'cburnett', coordinates = true, animationMs = 200 }: BoardProps) {
  const chess = useMemo(() => new Chess(fen), [fen]);
  const [selected, setSelected] = useState<Square | null>(null);
  const [promotion, setPromotion] = useState<Promotion | null>(null);
  const [status, setStatus] = useState('');
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
  const groundElement = useRef<HTMLDivElement>(null);
  const keyboardElement = useRef<HTMLDivElement>(null);
  const ground = useRef<Api | null>(null);
  const promotionRef = useRef<HTMLButtonElement>(null);
  const ranks = orientation === 'white' ? '87654321' : '12345678';
  const columns = orientation === 'white' ? files : [...files].reverse().join('');
  const moves = useMemo(() => selected ? chess.moves({ square: selected, verbose: true }) : [], [chess, selected]);
  const locked = disabled || review || !!promotion;

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!media) return;
    const update = () => setReducedMotion(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => { setSelected(null); setPromotion(null); }, [fen, review]);
  useEffect(() => { if (promotion) promotionRef.current?.focus(); }, [promotion]);
  useEffect(() => {
    if (!groundElement.current) return;
    const api = Chessground(groundElement.current, { fen, orientation, coordinates, animation: { enabled: false } });
    ground.current = api;
    return () => { api.destroy(); ground.current = null; };
  }, []);

  function attempt(from: Square, to: Square) {
    const candidates = chess.moves({ square: from, verbose: true }).filter(move => move.to === to);
    if (!candidates.length) return false;
    const choices = candidates.flatMap(move => move.promotion ? [move.promotion] : []);
    if (choices.length) {
      setPromotion({ from, to, choices });
      setStatus(`Choose a promotion piece for ${to}.`);
    } else {
      setSelected(null);
      setStatus(`Move ${from} to ${to}.`);
      onMove(from + to);
    }
    return true;
  }

  useEffect(() => {
    const api = ground.current;
    if (!api) return;
    const dests = new Map<Key, Key[]>();
    for (const move of chess.moves({ verbose: true })) {
      const from = move.from as Key;
      const to = move.to as Key;
      const destinations = dests.get(from) ?? [];
      if (!destinations.includes(to)) destinations.push(to);
      dests.set(from, destinations);
    }
    const last = lastMove && /^[a-h][1-8][a-h][1-8]/.test(lastMove) ? [lastMove.slice(0, 2) as Key, lastMove.slice(2, 4) as Key] : [];
    api.set({
      fen, orientation, turnColor: chess.turn() === 'w' ? 'white' : 'black', coordinates,
      lastMove: last, blockTouchScroll: true,
      animation: { enabled: !reducedMotion && animationMs > 0, duration: Math.max(0, animationMs) },
      movable: { free: false, color: locked ? undefined : chess.turn() === 'w' ? 'white' : 'black', dests, showDests: true,
        events: { after: (from, to) => {
          if (locked) return;
          // Chessground moves optimistically. The controlled FEN remains authoritative,
          // including while the user chooses a promotion piece.
          api.set({ fen });
          attempt(from as Square, to as Square);
        } } },
      premovable: { enabled: false }, drawable: { enabled: false },
    });
    const wrongSquares = wrongMove && /^[a-h][1-8][a-h][1-8]/.test(wrongMove)
      ? [wrongMove.slice(0, 2) as Key, wrongMove.slice(2, 4) as Key]
      : [];
    api.setAutoShapes(wrongSquares.map(orig => ({ orig, brush: 'red' })));
  });

  function activate(square: Square) {
    if (locked) return;
    if (selected === square) { setSelected(null); setStatus('Selection cleared.'); return; }
    if (selected && attempt(selected, square)) return;
    const piece = chess.get(square);
    if (piece && piece.color === chess.turn()) {
      setSelected(square);
      setStatus(`${piece.color === 'w' ? 'White' : 'Black'} ${names[piece.type]} selected on ${square}.`);
    } else { setSelected(null); setStatus('Select a piece with a legal move.'); }
  }
  function keyDown(event: KeyboardEvent<HTMLButtonElement>, row: number, column: number) {
    const offsets: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const offset = offsets[event.key];
    if (offset) {
      event.preventDefault();
      const r = Math.max(0, Math.min(7, row + offset[0]));
      const c = Math.max(0, Math.min(7, column + offset[1]));
      keyboardElement.current?.querySelector<HTMLButtonElement>(`[data-square="${columns[c]}${ranks[r]}"]`)?.focus();
    } else if (event.key === 'Escape') { setSelected(null); setStatus('Selection cleared.'); }
  }

  const pieceUrls: Record<string, string> = {};
  for (const color of ['w', 'b']) for (const piece of ['K', 'Q', 'R', 'B', 'N', 'P']) {
    pieceUrls[`--piece-${color}${piece}`] = `url("${import.meta.env.BASE_URL}pieces/${pieceSet}/${color}${piece}.svg")`;
  }
  return <div className={`chessboard-wrap${review ? ' is-review' : ''}`}>
    <div className={`chessboard palette-${palette}`} style={pieceUrls as CSSProperties}>
      <div ref={groundElement} className="chessground-surface" aria-hidden="true" />
      <div ref={keyboardElement} className="board-keyboard" role="grid" aria-label={`Chessboard, ${orientation} at bottom${review ? ', review' : ''}`}>
        {[...ranks].map((rank, row) => [...columns].map((file, column) => {
          const square = `${file}${rank}` as Square;
          const piece = chess.get(square);
          const legal = moves.some(move => move.to === square);
          const last = !!lastMove && (lastMove.slice(0, 2) === square || lastMove.slice(2, 4) === square);
          const wrong = !!wrongMove && (wrongMove.slice(0, 2) === square || wrongMove.slice(2, 4) === square);
          const name = piece ? `${piece.color === 'w' ? 'white' : 'black'} ${names[piece.type]}` : 'empty';
          const labels = [square, name, selected === square && 'selected', legal && 'legal destination', last && 'last move', wrong && 'incorrect move'].filter(Boolean).join(', ');
          return <button key={square} type="button" role="gridcell" data-square={square} aria-label={labels} aria-selected={selected === square} className={`board-key-square${selected === square ? ' selected' : ''}${legal ? ' legal' : ''}`} onClick={() => activate(square)} onKeyDown={event => keyDown(event, row, column)} />;
        }))}
      </div>
    </div>
    <div className="board-status" role="status" aria-live="polite">{wrongMove ? `Incorrect move ${wrongMove.slice(0, 2)} to ${wrongMove.slice(2, 4)}. ` : ''}{status}</div>
    {promotion && <div className="board-dialog-backdrop" onKeyDown={event => { if (event.key === 'Escape') { setPromotion(null); setStatus('Promotion cancelled.'); keyboardElement.current?.querySelector<HTMLButtonElement>(`[data-square="${promotion.from}"]`)?.focus(); } else if (event.key === 'Tab') { const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button')); const index = buttons.indexOf(document.activeElement as HTMLButtonElement); if ((!event.shiftKey && index === buttons.length - 1) || (event.shiftKey && index <= 0)) { event.preventDefault(); buttons[event.shiftKey ? buttons.length - 1 : 0]?.focus(); } } }}>
      <div className="board-promotion" role="dialog" aria-modal="true" aria-labelledby="promotion-title">
        <h2 id="promotion-title">Choose promotion</h2>
        <div className="board-promotion-options">{(['q', 'r', 'b', 'n'] as PieceSymbol[]).filter(choice => promotion.choices.includes(choice)).map((choice, index) => <button ref={index === 0 ? promotionRef : undefined} type="button" key={choice} onClick={() => { const uci = promotion.from + promotion.to + choice; setPromotion(null); setSelected(null); setStatus(`Promoted to ${names[choice]} on ${promotion.to}.`); onMove(uci); }}><img alt="" src={`${import.meta.env.BASE_URL}pieces/${pieceSet}/${chess.turn()}${choice.toUpperCase()}.svg`} />{names[choice]}</button>)}</div>
        <button type="button" onClick={() => { setPromotion(null); setStatus('Promotion cancelled.'); keyboardElement.current?.querySelector<HTMLButtonElement>(`[data-square="${promotion.from}"]`)?.focus(); }}>Cancel</button>
      </div>
    </div>}
  </div>;
}

export default Board;
