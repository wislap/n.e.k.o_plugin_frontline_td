// Squad slot assignment and MoveIntent emission (ADR 0054): full rebuild
// projection, same-destination member classification, reinforcement
// subset projection, and intent dedupe. Split from transit.ts.
import { distance } from '../../../core/index';
import type { SystemContext } from '../../../kernel/index';
import { MoveIntent } from '../../movement/protocol';
import { MoveTarget } from '../../movement/sim/index';
import {
  clearanceAnchorCell,
  clearanceAnchorCenter,
  type ClearanceTier,
} from '../../terrain/rules/index';
import type { SquadsDeps } from './deps';
import {
  computeFormationLayout,
  markFootprintCells,
  projectFormationSlots,
  type FormationMemberInfo,
} from './formation';
import type { Squad, SquadSlot } from './state';
import {
  acquireClassProbes,
  acquireProbeWithFallback,
  ARRIVE_DIST,
  groupByMoveClass,
  pickPassableRef,
  releaseClassProbes,
  resolveGoalCellWithFallback,
  squadGoalTier,
  type AcquiredProbe,
} from './transit';

// Rebuild the persistent slot layout when this fraction of slots is lost
// to attrition (numerator/denominator = 30%).
const ATTRITION_NUMERATOR = 3;
const ATTRITION_DENOMINATOR = 10;

interface EmitTargetByCls {
  effX: number;
  effY: number;
  emitGx: number;
  emitGy: number;
}

function emitMoveByClass(
  ctx: SystemContext,
  members: readonly FormationMemberInfo[],
  slotByHandle: ReadonlyMap<number, { x: number; y: number }>,
  targetByCls: ReadonlyMap<number, EmitTargetByCls>,
  fallback: EmitTargetByCls,
): void {
  const byCls = new Map<number, { units: number[]; slots: { x: number; y: number }[] }>();
  for (const m of members) {
    const t = targetByCls.get(m.cls) ?? fallback;
    const dest = slotByHandle.get(m.handle) ?? { x: t.effX, y: t.effY };
    const bucket = byCls.get(m.cls);
    if (bucket === undefined) {
      byCls.set(m.cls, { units: [m.handle], slots: [dest] });
    } else {
      bucket.units.push(m.handle);
      bucket.slots.push(dest);
    }
  }
  const classes = [...byCls.keys()].sort((a, b) => a - b);
  for (const cls of classes) {
    const bucket = byCls.get(cls);
    if (bucket === undefined || bucket.units.length === 0) {
      continue;
    }
    const t = targetByCls.get(cls) ?? fallback;
    ctx.emit(MoveIntent, {
      units: bucket.units,
      x: t.emitGx,
      y: t.emitGy,
      slots: bucket.slots,
    });
  }
}

function projectSquadMembersWithProbe(
  deps: SquadsDeps,
  memberInfos: readonly FormationMemberInfo[],
  targetsToProject: readonly FormationMemberInfo[],
  c: { x: number; y: number },
  goalX: number,
  goalY: number,
  cls: number,
  goalTier: ClearanceTier,
  preferredHeading?: { hx: number; hy: number },
  reservedCells?: ReadonlySet<number>,
): {
  effX: number;
  effY: number;
  emitGx: number;
  emitGy: number;
  targetByCls: Map<number, EmitTargetByCls>;
  hx: number;
  hy: number;
  offsets: Map<number, { fwd: number; right: number }>;
  projected: Map<number, { x: number; y: number }>;
} {
  const singleClass = memberInfos.every((m) => m.cls === cls);
  const probes = new Map<number, AcquiredProbe>();
  if (singleClass) {
    const ref = pickPassableRef(deps.terrain, memberInfos, cls, goalTier, c);
    const probe = acquireProbeWithFallback(
      deps.terrain,
      deps.pathing,
      cls,
      goalTier,
      goalX,
      goalY,
      ref.x,
      ref.y,
    );
    if (probe !== null) {
      probes.set(cls, probe);
    }
  } else {
    const groups = groupByMoveClass(memberInfos);
    for (const [k, v] of acquireClassProbes(deps.terrain, deps.pathing, groups, goalX, goalY)) {
      probes.set(k, v);
    }
  }
  try {
    const targetByCls = new Map<number, EmitTargetByCls>();
    for (const [k, p] of probes) {
      targetByCls.set(k, {
        effX: clearanceAnchorCenter(p.gx, p.tier),
        effY: clearanceAnchorCenter(p.gy, p.tier),
        emitGx: p.gx,
        emitGy: p.gy,
      });
    }
    const singleProbe = singleClass ? (probes.get(cls) ?? null) : null;
    const effX =
      singleProbe !== null ? clearanceAnchorCenter(singleProbe.gx, singleProbe.tier) : goalX;
    const effY =
      singleProbe !== null ? clearanceAnchorCenter(singleProbe.gy, singleProbe.tier) : goalY;
    const emitGx = singleProbe !== null ? singleProbe.gx : Math.floor(goalX);
    const emitGy = singleProbe !== null ? singleProbe.gy : Math.floor(goalY);
    const layout = computeFormationLayout(memberInfos);
    const dGoal = distance(c.x, c.y, effX, effY);
    const hx = preferredHeading?.hx ?? (dGoal > 1e-6 ? (effX - c.x) / dGoal : 1);
    const hy = preferredHeading?.hy ?? (dGoal > 1e-6 ? (effY - c.y) / dGoal : 0);
    const goalArg: number | ReadonlyMap<number, number> | null = singleClass
      ? (singleProbe?.goalId ?? null)
      : probes.size > 0
        ? new Map([...probes.entries()].map(([k, p]) => [k, p.goalId]))
        : null;
    const centerByCls = singleClass
      ? undefined
      : new Map([...targetByCls.entries()].map(([k, t]) => [k, { x: t.effX, y: t.effY }]));
    const projected = projectFormationSlots(
      deps.terrain,
      deps.pathing,
      goalArg,
      effX,
      effY,
      hx,
      hy,
      targetsToProject,
      layout.offsets,
      reservedCells,
      centerByCls,
    );
    return {
      effX,
      effY,
      emitGx,
      emitGy,
      targetByCls,
      hx,
      hy,
      offsets: layout.offsets,
      projected,
    };
  } finally {
    releaseClassProbes(deps.pathing, probes);
  }
}

// Full rebuild: project every member, replace squad.slots and heading,
// then emit MoveIntent(s) covering the whole squad (split per movement class
// for mixed-class squads).
function rebuildSquadSlots(
  ctx: SystemContext,
  deps: SquadsDeps,
  squad: Squad,
  memberInfos: readonly FormationMemberInfo[],
  c: { x: number; y: number },
  goalX: number,
  goalY: number,
  cls: number,
  goalTier: ClearanceTier,
  emitted: Set<number>,
): void {
  const res = projectSquadMembersWithProbe(
    deps,
    memberInfos,
    memberInfos,
    c,
    goalX,
    goalY,
    cls,
    goalTier,
    squad.order.facing,
  );
  squad.heading = { hx: res.hx, hy: res.hy };
  const nextSlots: SquadSlot[] = [];
  const slotByHandle = new Map<number, { x: number; y: number }>();
  const fallback: EmitTargetByCls = {
    effX: res.effX,
    effY: res.effY,
    emitGx: res.emitGx,
    emitGy: res.emitGy,
  };
  for (const m of memberInfos) {
    const off = res.offsets.get(m.handle) ?? { fwd: 0, right: 0 };
    const t = res.targetByCls.get(m.cls) ?? fallback;
    const dest = res.projected.get(m.handle) ?? { x: t.effX, y: t.effY };
    nextSlots.push({
      handle: m.handle,
      fwd: off.fwd,
      right: off.right,
      destX: dest.x,
      destY: dest.y,
    });
    slotByHandle.set(m.handle, dest);
    emitted.add(m.handle);
  }
  squad.slots = nextSlots;
  squad.slotBaseline = nextSlots.length;
  squad.lastGoal = { x: goalX, y: goalY };
  emitMoveByClass(ctx, memberInfos, slotByHandle, res.targetByCls, fallback);
}

// Same-destination pass: bucket members as missing (no slot or obstructed slot),
// idle-far (stopped early outside ARRIVE_DIST) or settled, indexed by squad.slots.
function classifySquadMembers(
  ctx: SystemContext,
  deps: SquadsDeps,
  squad: Squad,
  memberInfos: readonly FormationMemberInfo[],
): {
  slotByHandle: Map<number, SquadSlot>;
  missing: FormationMemberInfo[];
  idleFar: FormationMemberInfo[];
  settled: FormationMemberInfo[];
} {
  const slotByHandle = new Map<number, SquadSlot>();
  for (const s of squad.slots ?? []) {
    slotByHandle.set(s.handle, s);
  }
  const tgt = ctx.read(MoveTarget);
  const missing: FormationMemberInfo[] = [];
  const idleFar: FormationMemberInfo[] = [];
  const settled: FormationMemberInfo[] = [];
  const obstructedHandles = new Set<number>();
  for (const m of memberInfos) {
    const s = slotByHandle.get(m.handle);
    if (s === undefined) {
      missing.push(m);
    } else if (
      !deps.terrain.inBounds(Math.floor(s.destX), Math.floor(s.destY)) ||
      !deps.terrain.passable(
        clearanceAnchorCell(s.destX, m.tier),
        clearanceAnchorCell(s.destY, m.tier),
        m.cls,
        m.tier,
      )
    ) {
      obstructedHandles.add(m.handle);
      slotByHandle.delete(m.handle);
      missing.push(m);
    } else if (
      (tgt.active[m.id] ?? 0) === 0 &&
      distance(m.x, m.y, s.destX, s.destY) > ARRIVE_DIST
    ) {
      idleFar.push(m);
    } else {
      settled.push(m);
    }
  }
  if (obstructedHandles.size > 0 && squad.slots !== undefined) {
    squad.slots = squad.slots.filter((s) => !obstructedHandles.has(s.handle));
  }
  return { slotByHandle, missing, idleFar, settled };
}

// Reserve the destination cells of members that keep their current slot so
// reinforcements cannot be projected onto occupied ground.
function reserveSettledCells(
  deps: SquadsDeps,
  slotByHandle: Map<number, SquadSlot>,
  settled: readonly FormationMemberInfo[],
  idleFar: readonly FormationMemberInfo[],
): Set<number> {
  const reservedCells = new Set<number>();
  for (const list of [settled, idleFar]) {
    for (const m of list) {
      const s = slotByHandle.get(m.handle);
      if (s !== undefined) {
        markFootprintCells(
          reservedCells,
          deps.terrain.width,
          deps.terrain.height,
          s.destX,
          s.destY,
          m.tier,
        );
      }
    }
  }
  return reservedCells;
}

// Re-emit idle-far members at their existing slot destinations.
function collectIdleFarSubset(
  slotByHandle: Map<number, SquadSlot>,
  idleFar: readonly FormationMemberInfo[],
  subsetMembers: FormationMemberInfo[],
  destByHandle: Map<number, { x: number; y: number }>,
  emitted: Set<number>,
): void {
  for (const m of idleFar) {
    const s = slotByHandle.get(m.handle);
    if (s !== undefined) {
      subsetMembers.push(m);
      destByHandle.set(m.handle, { x: s.destX, y: s.destY });
      emitted.add(m.handle);
    }
  }
}

// Project missing members (e.g. reinforcements) into new slots, append them
// to squad.slots, and return per-class resolved emit goals.
function projectMissingMembers(
  deps: SquadsDeps,
  squad: Squad,
  memberInfos: readonly FormationMemberInfo[],
  missing: readonly FormationMemberInfo[],
  c: { x: number; y: number },
  goalX: number,
  goalY: number,
  cls: number,
  goalTier: ClearanceTier,
  reservedCells: ReadonlySet<number>,
  subsetMembers: FormationMemberInfo[],
  destByHandle: Map<number, { x: number; y: number }>,
  emitted: Set<number>,
): { fallback: EmitTargetByCls; targetByCls: Map<number, EmitTargetByCls> } {
  const res = projectSquadMembersWithProbe(
    deps,
    memberInfos,
    missing,
    c,
    goalX,
    goalY,
    cls,
    goalTier,
    squad.heading,
    reservedCells,
  );
  const fallback: EmitTargetByCls = {
    effX: res.effX,
    effY: res.effY,
    emitGx: res.emitGx,
    emitGy: res.emitGy,
  };
  for (const m of missing) {
    const off = res.offsets.get(m.handle) ?? { fwd: 0, right: 0 };
    const t = res.targetByCls.get(m.cls) ?? fallback;
    const dest = res.projected.get(m.handle) ?? { x: t.effX, y: t.effY };
    squad.slots?.push({
      handle: m.handle,
      fwd: off.fwd,
      right: off.right,
      destX: dest.x,
      destY: dest.y,
    });
    subsetMembers.push(m);
    destByHandle.set(m.handle, dest);
    emitted.add(m.handle);
  }
  if (squad.slots !== undefined) {
    squad.slotBaseline = Math.max(squad.slotBaseline ?? 0, squad.slots.length);
  }
  return { fallback, targetByCls: res.targetByCls };
}

// Persistent formation assignment + MoveIntent dedupe (ADR 0054).
// Returns the set of handles that received a MoveIntent on this tick.
export function ensureSquadSlotsAndEmitMove(
  ctx: SystemContext,
  deps: SquadsDeps,
  squad: Squad,
  memberInfos: readonly FormationMemberInfo[],
  c: { x: number; y: number },
  goalX: number,
  goalY: number,
  forceAll = false,
): Set<number> {
  const emitted = new Set<number>();
  if (memberInfos.length === 0) {
    return emitted;
  }

  const goalChanged =
    squad.lastGoal === undefined || goalX !== squad.lastGoal.x || goalY !== squad.lastGoal.y;
  const prevSlotCount = squad.slotBaseline ?? squad.slots?.length ?? 0;
  const significantAttrition =
    squad.slots !== undefined &&
    prevSlotCount > 0 &&
    (prevSlotCount - memberInfos.length) * ATTRITION_DENOMINATOR >=
      prevSlotCount * ATTRITION_NUMERATOR;
  const fullRebuild = forceAll || goalChanged || squad.slots === undefined || significantAttrition;

  const first = memberInfos[0];
  const cls = first?.cls ?? 0;
  const singleClass = memberInfos.every((m) => m.cls === cls);
  const goalTier = squadGoalTier(memberInfos);

  if (fullRebuild) {
    rebuildSquadSlots(ctx, deps, squad, memberInfos, c, goalX, goalY, cls, goalTier, emitted);
    return emitted;
  }

  const { slotByHandle, missing, idleFar, settled } = classifySquadMembers(
    ctx,
    deps,
    squad,
    memberInfos,
  );

  if (missing.length === 0 && idleFar.length === 0) {
    return emitted;
  }

  const reservedCells = reserveSettledCells(deps, slotByHandle, settled, idleFar);

  const subsetMembers: FormationMemberInfo[] = [];
  const destByHandle = new Map<number, { x: number; y: number }>();

  collectIdleFarSubset(slotByHandle, idleFar, subsetMembers, destByHandle, emitted);

  let fallback: EmitTargetByCls = {
    effX: goalX,
    effY: goalY,
    emitGx: Math.floor(goalX),
    emitGy: Math.floor(goalY),
  };
  let targetByCls = new Map<number, EmitTargetByCls>();
  if (missing.length > 0) {
    const emit = projectMissingMembers(
      deps,
      squad,
      memberInfos,
      missing,
      c,
      goalX,
      goalY,
      cls,
      goalTier,
      reservedCells,
      subsetMembers,
      destByHandle,
      emitted,
    );
    fallback = emit.fallback;
    targetByCls = emit.targetByCls;
  } else if (singleClass) {
    const snapped = resolveGoalCellWithFallback(
      deps.terrain,
      deps.pathing,
      cls,
      goalTier,
      goalX,
      goalY,
      memberInfos,
      c,
    );
    if (snapped !== null) {
      fallback = {
        effX: clearanceAnchorCenter(snapped.gx, snapped.tier),
        effY: clearanceAnchorCenter(snapped.gy, snapped.tier),
        emitGx: snapped.gx,
        emitGy: snapped.gy,
      };
    }
  } else {
    for (const g of groupByMoveClass(memberInfos)) {
      const snapped = resolveGoalCellWithFallback(
        deps.terrain,
        deps.pathing,
        g.cls,
        g.tier,
        goalX,
        goalY,
        g.members,
        g.c,
      );
      if (snapped !== null) {
        targetByCls.set(g.cls, {
          effX: clearanceAnchorCenter(snapped.gx, snapped.tier),
          effY: clearanceAnchorCenter(snapped.gy, snapped.tier),
          emitGx: snapped.gx,
          emitGy: snapped.gy,
        });
      }
    }
  }

  if (subsetMembers.length > 0) {
    emitMoveByClass(ctx, subsetMembers, destByHandle, targetByCls, fallback);
  }
  return emitted;
}
