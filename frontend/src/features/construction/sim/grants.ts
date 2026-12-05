// Operational structure faction grants (ADR 0074): aggregates
// factionGrant unlocks and modifiers from all powered, operational structures
// (excluding UnderConstruction, PowerOutModifier, and pending-despawn entities)
// into single-writer kernel domains. Runs only when structuralRevision() advances.
// Design decision (同型设施唯一光环 / unique aura per structure kind):
// factionGrant.modifiers are deduplicated by (faction, kind.id) so stacking
// multiple identical facilities (e.g. multiple tactical_radar) provides
// redundancy and wider local sight coverage rather than unbounded global
// range/vision modifier stacking.
import type { ContentDb } from '../../../content/index';
import type { EntityId, FactionModifierInput } from '../../../core/index';
import { getStatDef } from '../../../core/index';
import type { SimBuilder, SystemContext } from '../../../kernel/index';
import { Faction, InWorld, OPERATIONAL_EXCLUDE } from '../../../kernel/index';
import { PowerOutModifier } from '../../logistics/sim/index';
import { Structure } from './components';

export function registerStructureGrants(
  builder: SimBuilder,
  db: ContentDb,
): (ctx: SystemContext) => void {
  const modDomain = builder.claimModifierDomain('frontline_td:construction.structure_grants');
  const unlockDomain = builder.claimUnlockDomain('frontline_td:construction.structure_grants');
  let lastStructuralRev = -1;

  function syncGrants(ctx: SystemContext): void {
    const rev = ctx.structuralRevision();
    if (rev === lastStructuralRev) {
      return;
    }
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

    const st = ctx.read(Structure);
    const fac = ctx.read(Faction);
    for (const id of ctx.query([Structure, Faction, InWorld], OPERATIONAL_EXCLUDE)) {
      const eid = id as EntityId;
      if (ctx.isPendingDespawn(eid) || ctx.has(PowerOutModifier, eid)) {
        continue;
      }
      const kind = db.structures.byIndex(st.kind[id] ?? 0);
      const grant = kind?.factionGrant;
      if (kind === undefined || grant === undefined) {
        continue;
      }
      const fNum = fac.id[id] ?? 0;
      const uSet = unlocksByFaction.get(fNum);
      const mList = modsByFaction.get(fNum);
      const seenKinds = seenModKindsByFaction.get(fNum);
      if (uSet === undefined || mList === undefined || seenKinds === undefined) {
        continue;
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
            ...(mod.visibility !== undefined ? { visibility: mod.visibility } : {}),
          });
        }
      }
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
    lastStructuralRev = rev;
  }

  // Run in command phase (after any due commands, before director/orders/
  // movement/combat/logistics/construction/production) so grants from
  // starting or newly finished/destroyed structures take effect immediately.
  builder.system({
    id: 'frontline_td:construction.sync_grants',
    phase: 'command',
    run: syncGrants,
  });

  return syncGrants;
}
