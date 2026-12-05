// Shared monotonic sequence counter for chronological Ctrl+Z undo across
// paused construction plans (ADR 0069) and paused command plans (ADR 0073).
let seq = 0;

export function nextPauseUndoSeq(): number {
  seq += 1;
  return seq;
}

export function resetPauseUndoSeq(): void {
  seq = 0;
}
