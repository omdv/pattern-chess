export interface TimingSnapshot {
  solveMs: number;
  firstMoveMs: number | null;
  reviewMs: number;
}

/** A monotonic foreground clock. Call pause before hiding, writing, or animating. */
export class AttemptTimer {
  private snapshot: TimingSnapshot;
  private startedAt: number | null = null;
  private mode: 'solve' | 'review' | null = null;

  constructor(snapshot: TimingSnapshot = { solveMs: 0, firstMoveMs: null, reviewMs: 0 }, private readonly now: () => number = () => performance.now()) {
    this.snapshot = { ...snapshot };
  }

  start(mode: 'solve' | 'review'): void {
    this.pause();
    this.mode = mode;
    this.startedAt = this.now();
  }

  pause(): TimingSnapshot {
    if (this.startedAt !== null && this.mode !== null) {
      const elapsed = Math.max(0, this.now() - this.startedAt);
      if (this.mode === 'solve') this.snapshot.solveMs += elapsed;
      else this.snapshot.reviewMs += elapsed;
    }
    this.startedAt = null;
    this.mode = null;
    return { ...this.snapshot };
  }

  firstMove(): TimingSnapshot {
    const mode = this.mode;
    this.pause();
    if (this.snapshot.firstMoveMs === null) this.snapshot.firstMoveMs = this.snapshot.solveMs;
    if (mode) this.start(mode);
    return { ...this.snapshot };
  }

  read(): TimingSnapshot {
    const mode = this.mode;
    this.pause();
    if (mode) this.start(mode);
    return { ...this.snapshot };
  }
}
