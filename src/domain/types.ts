export interface Puzzle {
  id: string;
  sourceVersion: string;
  fen: string;
  setupMove: string;
  startFen: string;
  moves: string[];
  rating: number;
  ratingDeviation: number;
  popularity: number;
  plays: number;
  themes: string[];
  phase: string;
  solverMoves: number;
  openingTags: string[];
  gameUrl: string;
  positionKey: string;
  primaryTheme: string;
}
