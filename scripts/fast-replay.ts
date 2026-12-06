import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { parseUci } from 'chessops/util';

/** Full legal replay using bitboard rules; output uses the same normalized FEN as chess.js. */
export function replayCatalogLine(fen: string, moves: readonly string[]): string {
  const position = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
  let startFen = '';
  for (let index = 0; index < moves.length; index++) {
    const move = parseUci(moves[index]);
    if (!move || !position.isLegal(move)) throw new Error(`illegal move at ply ${index + 1}`);
    position.play(move);
    if (index === 0) startFen = makeFen(position.toSetup());
  }
  return startFen;
}
