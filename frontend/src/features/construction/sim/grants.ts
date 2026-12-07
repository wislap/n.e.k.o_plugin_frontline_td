// Operational structure faction grants (ADR 0074): aggregates factionGrant
// unlocks and modifiers from all powered, operational structures (excluding
// UnderConstruction, PowerOffline/depleted lifeline energy, pending-demolish,
// and pending-despawn entities) into single-writer kernel domains.
// Design decision (unique aura per structure kind):
// factionGrant.modifiers are deduplicated by (faction, kind.id) so stacking
// multiple identical facilities (e.g. multiple tactical_radar) provides
// redundancy and wider local sight coverage rather than unbounded global
// range/vision modifier stacking.
import type { ContentDb, ResolvedStructure } from '../../../content/index';
import type { EntityHandle, EntityId, FactionModifierInput } from '../../../core/index';
import { getStatDef } from '../../../core/index';
import type { SimBuilder, SystemContext } from '../../../kernel/index';
import { Faction, InWorld, OPERATIONAL_EXCLUDE } from '../../../kernel/index';
import { isEntityPowerOffline } from '../../logistics/sim/index';
import { ConstructionCompleted } from '../protocol';
import { Structure } from './components';
import type { ConstructionEnv } from './env';

function structureHasLifelineEnergy(kind: ResolvedStructure, energyIdx: number): boolean {
  if (energyIdx < 0) {
    return false;
  }
  return (kind.stores ?? []).some(
    (s) => s.cargo === energyIdx && s.cls === 0 && !s.export && s.capacityMilli > 0,
  );
}

export function registerStructureGrants(
  builder: SimBuilder,
  env: ConstructionEnv,
  db: ContentDb,
): (ctx: SystemContext) => void {
  const modDomain = builder.claimModifierDomain('frontline_td:construction.structure_grants');
  const unlockDomain = builder.claimUnlockDomain('frontline_td:construction.structure_grants');
  const energyIdx = db.cargos.byId('frontline_td:energy')?.index ?? -1;
  let lastStructuralRev = -1;

  function applyGrants(
    ctx: SystemContext,
    extraCompleted: readonly { eid: EntityId; kind: ResolvedStructure; faction: number }[] = [],
  ): void {
    const factions = ctx.factions();
    const unlocksByFaction = new Map<number, Set<string>>();
    const modsByFaction = new Map<number, FactionModifierInput[]>();
    const seenModKindsByFaction = new Map<number, Set<string>>();
    for (const f of factions) {
      const fNum = Number(f);
      unlocksByFaction.set(fNum, new Set());
      modsByFaction.set(fNum, []);
      seenModKindsByFaction.set(fNum, new Set());
    }

    const recordGrant = (fNum: number, kind: ResolvedStructure): void => {
      const grant = kind.factionGrant;
      if (grant === undefined) {
        return;
      }
      const uSet = unlocksByFaction.get(fNum);
      const mList = modsByFaction.get(fNum);
      const seenKinds = seenModKindsByFaction.get(fNum);
      if (uSet === undefined || mList === undefined || seenKinds === undefined) {
        return;
      }
      for (const u of grant.unlocks) {
        uSet.add(u);
      }
      if (!seenKinds.has(kind.id)) {
        seenKinds.add(kind.id);
        for (const mod of grant.modifiers) {
          if (getStatDef(mod.stat) === undefined) {
            continue;
          }
          mList.push({
            stat: mod.stat,
            op: mod.op,
            value: mod.value,
            source: kind.id,
            ...(mod.tags !== undefined ? { tags: [...mod.tags] } : {}),
            // Default faction-private so enemy fogged facilities never leak
            // construction, blackout, or destruction via FactionModifiersChannel.
            visibility: mod.visibility ?? 'faction',
          });
        }
      }
    };

    const st = ctx.read(Structure);
    const fac = ctx.read(Faction);
    for (const id of ctx.query([Structure, Faction, InWorld], OPERATIONAL_EXCLUDE)) {
      const eid = id as EntityId;
      if (
        ctx.isPendingDespawn(eid) ||
        env.pendingDespawn.has(id) ||
        env.pendingDemolish.has(id) ||
        isEntityPowerOffline(ctx, eid, energyIdx)
      ) {
        continue;
      }
      const kind = db.structures.byIndex(st.kind[id] ?? 0);
      if (kind !== undefined) {
        recordGrant(fac.id[id] ?? 0, kind);
      }
    }

    for (const entry of extraCompleted) {
      if (
        ctx.isPendingDespawn(entry.eid) ||
        env.pendingDespawn.has(entry.eid) ||
        env.pendingDemolish.has(entry.eid)
      ) {
        continue;
      }
      recordGrant(entry.faction, entry.kind);
    }

    for (const f of factions) {
      const fNum = Number(f);
      const unlocks = [...(unlocksByFaction.get(fNum) ?? [])].sort((a, b) =>
        a < b ? -1 : a > b ? 1 : 0,
      );
      const mods = modsByFaction.get(fNum) ?? [];
      ctx.setUnlockDomain(unlockDomain, f, unlocks);
      ctx.setModifierDomain(modDomain, f, mods);
    }
    lastStructuralRev = ctx.structuralRevision();
  }

  // Called only after accepted structural mutations inside command handlers
  // (e.g. CancelCommand starting demolition) so same-tick follow-up commands
  // observe revoked grants immediately without mutating on rejected commands.
  function syncGrantsNow(ctx: SystemContext): void {
    applyGrants(ctx);
  }

  // Command-phase sync: catches starting structures at tick 0 and any
  // structural changes applied at tick end (or external test mutations).
  builder.system({
    id: 'frontline_td:construction.sync_grants',
    phase: 'command',
    run(ctx) {
      if (ctx.structuralRevision() !== lastStructuralRev) {
        applyGrants(ctx);
      }
    },
  });

  // Capture-fog sync (registered before construction.tick_state and vision.recompute):
  // immediately revokes grants from structures destroyed in cleanup, cancelled/
  // demolishing this tick, or blacked out in logistics, and immediately activates
  // newly completed unpowered grant structures so vision.recompute, end-of-tick
  // snapshots, and next-tick commands (Place/Activate/UpgradeLinks) see zero lag.
  builder.system({
    id: 'frontline_td:construction.sync_grants_post',
    phase: 'capture_fog',
    reads: [ConstructionCompleted],
    run(ctx) {
      const extraCompleted: { eid: EntityId; kind: ResolvedStructure; faction: number }[] = [];
      for (const ev of ctx.read(ConstructionCompleted)) {
        const kind = db.structures.byIndex(ev.kind);
        if (
          kind === undefined ||
          kind.factionGrant === undefined ||
          structureHasLifelineEnergy(kind, energyIdx)
        ) {
          continue;
        }
        const eid = ctx.resolve(ev.handle as EntityHandle);
        if (eid !== null) {
          extraCompleted.push({ eid, kind, faction: ev.issuer });
        }
      }
      applyGrants(ctx, extraCompleted);
    },
  });

  return syncGrantsNow;
}
