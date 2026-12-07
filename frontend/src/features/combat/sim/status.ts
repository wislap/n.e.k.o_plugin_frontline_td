// Combat status effects (ADR 0074): entity-level modifiers for slow and
// armor_shred backed by StatusTimers and kernel scheduled expiration
// effects (ADR 0021). Refreshing a debuff extends its timer without
// premature removal by earlier scheduled effect entries.
import type { EntityHandle, EntityId } from '../../../core/index';
import { defineModifier } from '../../../kernel/index';
import type { ComponentWriter, SystemContext } from '../../../kernel/index';
import { ConsumeIntent } from '../../logistics/protocol';
import { CargoStore } from '../../logistics/sim/index';
import { MoveSpeed } from '../../movement/protocol';
import { DamageTaken, STATUS_ARMOR_SHRED, STATUS_SLOW, type DamagePayload } from '../protocol';
import { StatusTimers } from './components';

export const STATUS_EXPIRE_EFFECT = 'frontline_td:combat.status_expire';

export const StatusSlowModifier = defineModifier(
  'frontline_td:combat.status_slow',
  MoveSpeed,
  'mult_bp',
);

export const StatusArmorShredModifier = defineModifier(
  'frontline_td:combat.status_armor_shred',
  DamageTaken,
  'rate_bp',
);

export interface StatusWriters {
  timers: ComponentWriter<{ slowUntil: 'u32'; shredUntil: 'u32' }>;
  slow: ComponentWriter<{ value: 'i32' }>;
  shred: ComponentWriter<{ value: 'i32' }>;
}

interface PendingTimerState {
  slowUntil: number;
  shredUntil: number;
}

// Tracks status components removed at the start of resolve by status_expire
// so a same-tick re-application cleanly queues addComponent instead of
// mutating a component about to be removed at tick end.
export interface ResolveStatusScratch {
  removedSlow: Set<number>;
  removedShred: Set<number>;
  pendingTimers: Map<number, PendingTimerState>;
  pendingSlow: Map<number, number>;
  pendingShred: Map<number, number>;
}

export function createResolveStatusScratch(): ResolveStatusScratch {
  return {
    removedSlow: new Set(),
    removedShred: new Set(),
    pendingTimers: new Map(),
    pendingSlow: new Map(),
    pendingShred: new Map(),
  };
}

function applyHitStatus(
  ctx: SystemContext,
  writers: StatusWriters,
  scratch: ResolveStatusScratch,
  id: EntityId,
  handle: EntityHandle,
  kind: number,
  valueBp: number,
  durationTicks: number,
): void {
  if (durationTicks <= 0 || valueBp <= 0) {
    return;
  }
  if (kind !== STATUS_SLOW && kind !== STATUS_ARMOR_SHRED) {
    return;
  }
  const until = ctx.tick + durationTicks;
  const hasTimers = ctx.has(StatusTimers, id);
  const timersR = ctx.read(StatusTimers);
  const prevPending = scratch.pendingTimers.get(id);
  let slowUntil = prevPending?.slowUntil ?? (hasTimers ? (timersR.slowUntil[id] ?? 0) : 0);
  let shredUntil = prevPending?.shredUntil ?? (hasTimers ? (timersR.shredUntil[id] ?? 0) : 0);
  const prevUntil = kind === STATUS_SLOW ? slowUntil : shredUntil;

  if (kind === STATUS_SLOW) {
    slowUntil = Math.max(slowUntil, until);
    const modVal = -Math.min(10000, Math.max(0, valueBp));
    if (ctx.has(StatusSlowModifier, id) && !scratch.removedSlow.has(id)) {
      const prevVal = ctx.read(StatusSlowModifier).value[id] ?? 0;
      ctx.write(writers.slow).value[id] = Math.min(prevVal, modVal);
    } else {
      const prevPendingVal = scratch.pendingSlow.get(id);
      const nextVal = prevPendingVal !== undefined ? Math.min(prevPendingVal, modVal) : modVal;
      scratch.pendingSlow.set(id, nextVal);
      ctx.addComponent(writers.slow, handle, { value: nextVal });
    }
  } else {
    shredUntil = Math.max(shredUntil, until);
    const modVal = Math.max(0, valueBp);
    if (ctx.has(StatusArmorShredModifier, id) && !scratch.removedShred.has(id)) {
      const prevVal = ctx.read(StatusArmorShredModifier).value[id] ?? 0;
      ctx.write(writers.shred).value[id] = Math.max(prevVal, modVal);
    } else {
      const prevPendingVal = scratch.pendingShred.get(id);
      const nextVal = prevPendingVal !== undefined ? Math.max(prevPendingVal, modVal) : modVal;
      scratch.pendingShred.set(id, nextVal);
      ctx.addComponent(writers.shred, handle, { value: nextVal });
    }
  }

  if (hasTimers) {
    const tW = ctx.write(writers.timers);
    tW.slowUntil[id] = slowUntil;
    tW.shredUntil[id] = shredUntil;
  } else {
    scratch.pendingTimers.set(id, { slowUntil, shredUntil });
    ctx.addComponent(writers.timers, handle, { slowUntil, shredUntil });
  }

  const nextUntil = kind === STATUS_SLOW ? slowUntil : shredUntil;
  if (nextUntil > prevUntil) {
    ctx.schedule(STATUS_EXPIRE_EFFECT, durationTicks, { kind }, [handle]);
  }
}

export function expireHitStatus(
  ctx: SystemContext,
  writers: StatusWriters,
  scratch: ResolveStatusScratch,
  params: unknown,
  handles: readonly EntityHandle[],
): void {
  const kind = (params as { kind?: number } | null)?.kind ?? 0;
  const timersR = ctx.read(StatusTimers);
  const timersW = ctx.write(writers.timers);
  for (const h of handles) {
    const id = ctx.resolve(h);
    if (id === null || ctx.isPendingDespawn(id) || !ctx.has(StatusTimers, id)) {
      continue;
    }
    if (kind === STATUS_SLOW) {
      const until = timersR.slowUntil[id] ?? 0;
      if (until > 0 && ctx.tick >= until) {
        timersW.slowUntil[id] = 0;
        if (ctx.has(StatusSlowModifier, id)) {
          ctx.removeComponent(writers.slow, h);
          scratch.removedSlow.add(id);
        }
      }
    } else if (kind === STATUS_ARMOR_SHRED) {
      const until = timersR.shredUntil[id] ?? 0;
      if (until > 0 && ctx.tick >= until) {
        timersW.shredUntil[id] = 0;
        if (ctx.has(StatusArmorShredModifier, id)) {
          ctx.removeComponent(writers.shred, h);
          scratch.removedShred.add(id);
        }
      }
    }
  }
}

export interface DeferredHitEffect {
  id: EntityId;
  handle: EntityHandle;
  p: DamagePayload;
}

// Apply hit statuses and energy drain after all same-tick damage resolves so
// same-tick StatusArmorShredModifier upgrades never leak across hits and targets
// killed by a later hit never schedule zombie STATUS_EXPIRE_EFFECT entries.
export function applyDeferredHitEffects(
  ctx: SystemContext,
  writers: StatusWriters,
  scratch: ResolveStatusScratch,
  effects: readonly DeferredHitEffect[],
  died: ReadonlySet<number>,
  energyCargo: number | undefined,
): void {
  for (const eff of effects) {
    if (died.has(eff.id) || ctx.isPendingDespawn(eff.id)) {
      continue;
    }
    if ((eff.p.statusKind ?? 0) > 0) {
      applyHitStatus(
        ctx,
        writers,
        scratch,
        eff.id,
        eff.handle,
        eff.p.statusKind ?? 0,
        eff.p.statusValueBp ?? 0,
        eff.p.statusTicks ?? 0,
      );
    }
    const drain = eff.p.energyDrainMilli ?? 0;
    if (drain > 0 && energyCargo !== undefined && ctx.has(CargoStore, eff.id)) {
      ctx.emit(ConsumeIntent, {
        handle: Number(eff.handle),
        cargo: energyCargo,
        amount: drain,
        source: 'combat',
      });
    }
  }
}
