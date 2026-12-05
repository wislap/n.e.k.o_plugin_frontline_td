// Operational structure faction grants (ADR 0074): aggregates
// factionGrant unlocks and modifiers from all operational structures
// (excluding UnderConstruction and pending-despawn entities) into single-
// writer kernel domains. Runs only when structuralRevision() advances.
import type { ContentDb } from '../../../content/index';
import type { EntityId, FactionModifierInput } from '../../../core/index';
import { getStatDef } from '../../../core/index';
import type { SimBuilder, SystemContext } from '../../../kernel/index';
import { Faction, InWorld, OPERATIONAL_EXCLUDE } from '../../../kernel/index';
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
    for (const f of factions) {
      unlocksByFaction.set(Number(f), new Set());
      modsByFaction.set(Number(f), []);
    }

    const st = ctx.read(Structure);
    const fac = ctx.read(Faction);
    for (const id of ctx.query([Structure, Faction, InWorld], OPERATIONAL_EXCLUDE)) {
      if (ctx.isPendingDespawn(id as EntityId)) {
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
      if (uSet === undefined || mList === undefined) {
        continue;
      }
      for (const u of grant.unlocks) {
        uSet.add(u);
      }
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
