// Production module: one construction-phase system converts inputs into
// outputs inside the structure's own CargoStore via logistics intents.
// Recipes come from the structure kind's resolved producer profile.
import type { ContentDb, ResolvedStructure } from '../../../content/index';
import { TICKS_PER_SECOND, floorDiv, MILLI, toFactionId } from '../../../core/index';
import type { EntityId, FactionId } from '../../../core/index';
import type { SimModule, SystemContext } from '../../../kernel/index';
import { Faction, InWorld, OPERATIONAL_EXCLUDE, UnderConstruction } from '../../../kernel/index';
import { ConsumeIntent, DepositIntent, SLOT_EXPORT } from '../../logistics/protocol';
import { CARGO_SLOTS, CargoStore, sget } from '../../logistics/sim/index';
import type { CargoRead } from '../../logistics/sim/index';
import { Position } from '../../movement/sim/index';
import { SpawnIntent } from '../../units/protocol';
import {
  PRODUCTION_INSPECTOR_ID,
  ProductionSpeed,
  type ProductionInspection,
  type ProductionStateName,
} from '../protocol';
import { Producer } from './components';

// Total amount of a cargo across the store's slots.
function storeAmount(store: CargoRead, id: number, cargo: number): number {
  let total = 0;
  for (let i = 0; i < CARGO_SLOTS; i++) {
    if (sget(store, 'cargo', i, id) === cargo) {
      total += sget(store, 'amt', i, id);
    }
  }
  return total;
}

// True when some export slot can take the full output amount.
function hasExportRoom(store: CargoRead, id: number, cargo: number, milli: number): boolean {
  for (let i = 0; i < CARGO_SLOTS; i++) {
    if (
      sget(store, 'cargo', i, id) === cargo &&
      (sget(store, 'flags', i, id) & SLOT_EXPORT) !== 0 &&
      sget(store, 'amt', i, id) + milli <= sget(store, 'cap', i, id)
    ) {
      return true;
    }
  }
  return false;
}

// Scan unitOutput starting at `cycle % len` and pick the first unlocked unit.
function pickUnlockedUnit(
  db: ContentDb,
  ctx: SystemContext,
  faction: FactionId,
  unitOutput: readonly string[],
  cycle: number,
): { baseIdx: number; chosenIdx: number; offset: number; unitId: string } | null {
  const len = unitOutput.length;
  const baseIdx = cycle % len;
  for (let offset = 0; offset < len; offset++) {
    const chosenIdx = (baseIdx + offset) % len;
    const unitId = unitOutput[chosenIdx];
    const unitKind = unitId !== undefined ? db.units.byId(unitId) : undefined;
    if (unitId !== undefined && ctx.isUnlocked(faction, unitKind?.requiresUnlock)) {
      return { baseIdx, chosenIdx, offset, unitId };
    }
  }
  return null;
}

type ProducerRecipe = NonNullable<ResolvedStructure['producer']>;

function effectiveRecipeTicks(recipe: ProducerRecipe, tick: number): number {
  let timeTicks = recipe.timeTicks;
  if (recipe.ramp !== undefined) {
    for (const step of recipe.ramp) {
      if (step.atTicks <= tick) {
        timeTicks = step.timeTicks;
      }
    }
  }
  return timeTicks;
}

function hasRecipeIoReady(store: CargoRead, id: number, recipe: ProducerRecipe): boolean {
  return (
    recipe.inputs.every((input) => storeAmount(store, id, input.cargo) >= input.milli) &&
    recipe.outputs.every((output) => hasExportRoom(store, id, output.cargo, output.milli))
  );
}

// Read-only economic rate summary across all active producers of a faction.
export function collectActiveProductionRates(
  db: ContentDb,
  ctx: SystemContext,
  faction: number,
  prodRate: number[],
  consRate: number[],
): void {
  const prodR = ctx.read(Producer);
  const store = ctx.read(CargoStore);
  const fac = ctx.read(Faction);
  const targetFaction = toFactionId(faction);
  for (const id of ctx.query([Producer, InWorld, CargoStore, Faction], OPERATIONAL_EXCLUDE)) {
    const eid = id as EntityId;
    if ((fac.id[id] ?? 0) !== faction || ctx.isPendingDespawn(eid)) {
      continue;
    }
    const kind = db.structures.byIndex(prodR.kind[id] ?? 0);
    const recipe = kind?.producer;
    if (recipe === undefined) {
      continue;
    }
    const timeTicks = effectiveRecipeTicks(recipe, ctx.tick);
    if (timeTicks <= 0) {
      continue;
    }
    const stepWork = ctx.stat(ProductionSpeed, eid, MILLI);
    if (stepWork <= 0) {
      continue;
    }
    const total = timeTicks * MILLI;
    const progress = prodR.progress[id] ?? 0;
    const cycle = prodR.cycle[id] ?? 0;
    const unitReady =
      recipe.unitOutput === undefined ||
      recipe.unitOutput.length === 0 ||
      pickUnlockedUnit(db, ctx, targetFaction, recipe.unitOutput, cycle) !== null;
    const active =
      (progress > 0 && progress < total) ||
      (progress === 0 && unitReady && hasRecipeIoReady(store, id, recipe));
    if (!active) {
      continue;
    }
    // production.craft resets progress to 0 on completion (discarding overflow)
    // and completes at most 1 craft per tick, so real cadence is ceil(total / stepWork).
    const ticksPerCraft = Math.max(1, -floorDiv(-total, stepWork));
    for (const input of recipe.inputs) {
      const idx = input.cargo;
      if (idx >= 0 && idx < consRate.length) {
        consRate[idx] =
          (consRate[idx] ?? 0) +
          floorDiv(input.milli * TICKS_PER_SECOND * 2 + ticksPerCraft, ticksPerCraft * 2);
      }
    }
    for (const output of recipe.outputs) {
      const idx = output.cargo;
      if (idx >= 0 && idx < prodRate.length) {
        prodRate[idx] =
          (prodRate[idx] ?? 0) +
          floorDiv(output.milli * TICKS_PER_SECOND * 2 + ticksPerCraft, ticksPerCraft * 2);
      }
    }
  }
}

export function createProductionModule(db: ContentDb): SimModule {
  return {
    id: 'frontline_td:production',
    install(builder) {
      const producerW = builder.claimWriter(Producer);
      builder.bindStat(
        ProductionSpeed,
        (ctx, id) => ctx.has(Producer, id) && !ctx.has(UnderConstruction, id),
      );

      // Per tick: idle producers check inputs and output room, emit
      // ConsumeIntent and start; running producers count up and emit
      // DepositIntent when done.
      builder.system({
        id: 'frontline_td:production.craft',
        phase: 'construction',
        emits: [ConsumeIntent, DepositIntent, SpawnIntent],
        run(ctx) {
          const prod = ctx.write(producerW);
          const prodR = ctx.read(Producer);
          const store = ctx.read(CargoStore);
          const pos = ctx.read(Position);
          const fac = ctx.read(Faction);
          for (const id of ctx.query(
            [Producer, InWorld, CargoStore, Faction],
            OPERATIONAL_EXCLUDE,
          )) {
            if (ctx.isPendingDespawn(id as EntityId)) {
              continue;
            }
            const kind = db.structures.byIndex(prodR.kind[id] ?? 0);
            const recipe = kind?.producer;
            const handle = ctx.handleOf(id as EntityId);
            if (recipe === undefined || handle === null || kind === undefined) {
              continue;
            }
            const timeTicks = effectiveRecipeTicks(recipe, ctx.tick);
            const total = timeTicks * MILLI;
            const progress = prodR.progress[id] ?? 0;
            const stepWork = ctx.stat(ProductionSpeed, id as EntityId, MILLI);
            let next: number;
            if (progress === 0) {
              const unitOutput = recipe.unitOutput;
              let picked: ReturnType<typeof pickUnlockedUnit> = null;
              if (unitOutput !== undefined && unitOutput.length > 0) {
                picked = pickUnlockedUnit(
                  db,
                  ctx,
                  toFactionId(fac.id[id] ?? 0),
                  unitOutput,
                  prodR.cycle[id] ?? 0,
                );
                if (picked === null) {
                  continue;
                }
              }
              if (!hasRecipeIoReady(store, id, recipe) || stepWork <= 0) {
                continue;
              }
              if (picked !== null && picked.offset > 0) {
                prod.cycle[id] = picked.chosenIdx;
              }
              for (const input of recipe.inputs) {
                ctx.emit(ConsumeIntent, {
                  handle: Number(handle),
                  cargo: input.cargo,
                  amount: input.milli,
                  source: 'production',
                });
              }
              next = Math.min(total, stepWork);
            } else {
              if (stepWork <= 0) {
                continue;
              }
              next = progress + stepWork;
            }
            if (next >= total) {
              const canExport = recipe.outputs.every((output) =>
                hasExportRoom(store, id, output.cargo, output.milli),
              );
              if (!canExport) {
                prod.progress[id] = total;
                continue;
              }
              for (const output of recipe.outputs) {
                ctx.emit(DepositIntent, {
                  handle: Number(handle),
                  cargo: output.cargo,
                  amount: output.milli,
                });
              }
              // Unit recipes emit a spawn intent per cycle; the exit
              // point is the structure's bottom-edge centre and the
              // units module spirals out from there.
              const unitOutput = recipe.unitOutput;
              if (unitOutput !== undefined && unitOutput.length > 0) {
                const currentIdx = (prod.cycle[id] ?? 0) % unitOutput.length;
                const nextIdx = (currentIdx + 1) % unitOutput.length;
                ctx.emit(SpawnIntent, {
                  faction: fac.id[id] ?? 0,
                  kind: unitOutput[currentIdx] as string,
                  x: pos.x[id] ?? 0,
                  y: (pos.y[id] ?? 0) + kind.footprint.h / 2 + 0.5,
                  source: Number(handle),
                });
                prod.cycle[id] = nextIdx;
              }
              prod.progress[id] = 0;
            } else {
              prod.progress[id] = next;
            }
          }
        },
      });

      // Inspector: producing / waiting for inputs (which) / output full.
      builder.inspector(PRODUCTION_INSPECTOR_ID, (ctx, id) => {
        if (!ctx.has(Producer, id)) {
          return null;
        }
        const prodR = ctx.read(Producer);
        const store = ctx.read(CargoStore);
        const fac = ctx.read(Faction);
        const kind = db.structures.byIndex(prodR.kind[id] ?? 0);
        const recipe = kind?.producer;
        if (recipe === undefined) {
          return null;
        }
        const timeTicks = effectiveRecipeTicks(recipe, ctx.tick);
        const progress = prodR.progress[id] ?? 0;
        const unitOutput = recipe.unitOutput;
        let nextUnit: string | undefined;
        if (unitOutput !== undefined && unitOutput.length > 0) {
          const baseIdx = (prodR.cycle[id] ?? 0) % unitOutput.length;
          if (progress === 0) {
            const faction = ctx.has(Faction, id) ? toFactionId(fac.id[id] ?? 0) : toFactionId(0);
            const picked = pickUnlockedUnit(db, ctx, faction, unitOutput, prodR.cycle[id] ?? 0);
            if (picked === null) {
              const baseNext = unitOutput[baseIdx];
              return {
                state: 'locked',
                progress: 0,
                total: timeTicks,
                missing: [],
                full: [],
                ...(baseNext !== undefined ? { nextUnit: baseNext } : {}),
              } satisfies ProductionInspection;
            }
            nextUnit = picked.unitId;
          } else {
            nextUnit = unitOutput[baseIdx];
          }
        }
        const missing = recipe.inputs
          .filter((input) => storeAmount(store, id, input.cargo) < input.milli)
          .map((input) => input.cargo);
        const full = recipe.outputs
          .filter((output) => !hasExportRoom(store, id, output.cargo, output.milli))
          .map((output) => output.cargo);
        const totalMilli = timeTicks * MILLI;
        const state: ProductionStateName =
          progress >= totalMilli && full.length > 0
            ? 'output_full'
            : progress > 0
              ? 'producing'
              : missing.length > 0
                ? 'waiting_inputs'
                : full.length > 0
                  ? 'output_full'
                  : 'ready';
        const base = {
          state,
          progress: Math.min(timeTicks, floorDiv(progress, MILLI)),
          total: timeTicks,
          missing,
          full,
        };
        if (nextUnit !== undefined) {
          return { ...base, nextUnit } satisfies ProductionInspection;
        }
        return base satisfies ProductionInspection;
      });
    },
  };
}
