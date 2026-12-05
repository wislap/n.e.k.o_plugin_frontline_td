// Shared pure squad formation layout math (ADR 0054 / ADR 0073).
// Used by both squads/sim slot projection and client-side Shift-hover / pause previews.
export const FORMATION_PAD = 0.35;

// Column count from member count: near-square grid, capped.
const FORMATION_COLS_MAX = 8;
const FORMATION_COLS_ASPECT = 1.4;

export interface FormationLayoutMember {
  handle: number;
  radius: number;
  range: number;
}

function rangeSortKey(range: number): number {
  return range <= 0 ? 1e9 : Math.round(range * 2);
}

export function sortFormationMembers<T extends FormationLayoutMember>(members: readonly T[]): T[] {
  return [...members].sort(
    (a, b) =>
      rangeSortKey(a.range) - rangeSortKey(b.range) || b.radius - a.radius || a.handle - b.handle,
  );
}

// Unit heading vector from `from` toward `to`, defaulting to east (+X) on zero distance.
export function computeFormationHeading(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
): { hx: number; hy: number } {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const dist = Math.sqrt(dx * dx + dy * dy);
  return dist > 1e-6 ? { hx: dx / dist, hy: dy / dist } : { hx: 1, hy: 0 };
}

// Compute role-ordered local formation offsets (fwd, right) and total
// formation halfWidth. Shorter-range / heavier units take vanguard center;
// lighter / longer-range units spread into flanks and rear rows.
export function computeFormationLayout(members: readonly FormationLayoutMember[]): {
  offsets: Map<number, { fwd: number; right: number }>;
  halfWidth: number;
} {
  const offsets = new Map<number, { fwd: number; right: number }>();
  if (members.length === 0) {
    return { offsets, halfWidth: 0 };
  }
  const sorted = sortFormationMembers(members);
  const cols = Math.max(
    1,
    Math.min(FORMATION_COLS_MAX, Math.ceil(Math.sqrt(sorted.length * FORMATION_COLS_ASPECT))),
  );
  const rows: FormationLayoutMember[][] = [];
  for (let i = 0; i < sorted.length; i += cols) {
    rows.push(sorted.slice(i, i + cols));
  }

  // Row spacing along fwd: row 0 sits at the positive vanguard, later rows
  // step backward along -fwd by maxR[row - 1] + maxR[row] + FORMATION_PAD.
  const rowMaxR = rows.map((row) => {
    let maxR = 0;
    for (const m of row) {
      if (m.radius > maxR) {
        maxR = m.radius;
      }
    }
    return maxR;
  });
  const rawBack: number[] = [0];
  for (let r = 1; r < rows.length; r++) {
    const prev = rawBack[r - 1] ?? 0;
    const prevR = rowMaxR[r - 1] ?? 0;
    const curR = rowMaxR[r] ?? 0;
    rawBack.push(prev + prevR + curR + FORMATION_PAD);
  }
  const midBack = ((rawBack[0] ?? 0) + (rawBack[rows.length - 1] ?? 0)) * 0.5;

  let halfWidth = 0;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const fwd = midBack - (rawBack[r] ?? 0);
    // Reorder center-outward: index 0 at center, then alternating + / - flanks.
    const first = row[0];
    if (first === undefined) {
      continue;
    }
    const ordered: FormationLayoutMember[] = [first];
    for (let k = 1; k < row.length; k++) {
      const m = row[k];
      if (m === undefined) {
        continue;
      }
      if (k % 2 === 1) {
        ordered.push(m);
      } else {
        ordered.unshift(m);
      }
    }
    const rawRight: number[] = [0];
    for (let i = 1; i < ordered.length; i++) {
      const prev = ordered[i - 1];
      const cur = ordered[i];
      if (prev === undefined || cur === undefined) {
        continue;
      }
      rawRight.push((rawRight[i - 1] ?? 0) + prev.radius + cur.radius + FORMATION_PAD);
    }
    const midRight = ((rawRight[0] ?? 0) + (rawRight[ordered.length - 1] ?? 0)) * 0.5;
    for (let i = 0; i < ordered.length; i++) {
      const m = ordered[i];
      if (m === undefined) {
        continue;
      }
      const right = (rawRight[i] ?? 0) - midRight;
      offsets.set(m.handle, { fwd, right });
      const span = Math.abs(right) + m.radius;
      if (span > halfWidth) {
        halfWidth = span;
      }
    }
  }
  return { offsets, halfWidth };
}
