import type { ContentId } from '../core/index';
import { composeBaseScenarioSetup } from '../content/index';
import type {
  ContentDb,
  MetaCatalog,
  ModifierPackDef,
  ResolvedMap,
  ResolvedStructure,
  ScenarioDef,
} from '../content/index';
import { parseMatchSetup } from '../protocol/index';
import type { MatchSetup } from '../protocol/index';
import type { PlayerProfileV1 } from './profile';
import { resolveBorderBonusesForSector, validateEquippedDoctrines } from './rules';

const MAX_CARRY_IN_UNLOCKS = 512;
const MAX_CARRY_IN_MODIFIERS = 256;
const MAX_START_STRUCTURES = 64;

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function collectActiveModifierPacks(
  metaCatalog: MetaCatalog,
  scenario: ScenarioDef,
  profile: PlayerProfileV1,
): ModifierPackDef[] {
  const packs: ModifierPackDef[] = [];
  const seenIds = new Set<ContentId>();

  const pushPack = (pack: ModifierPackDef | undefined): void => {
    if (pack === undefined || seenIds.has(pack.id)) {
      return;
    }
    seenIds.add(pack.id);
    packs.push(pack);
  };

  const validatedDoctrines = validateEquippedDoctrines(
    profile.permanent.equippedDoctrines,
    metaCatalog,
  );
  for (const doctrineId of validatedDoctrines) {
    pushPack(metaCatalog.modifierPacks.byId(doctrineId));
  }

  const campaign = profile.activeCampaign;
  if (campaign !== null) {
    const project = metaCatalog.projects.byId(campaign.projectId);
    const scenarioInProject =
      project !== undefined && project.sectors.some((sector) => sector.scenarioId === scenario.id);
    if (project !== undefined && scenarioInProject) {
      for (const directiveId of campaign.activeDirectives) {
        const pack = metaCatalog.modifierPacks.byId(directiveId);
        if (pack !== undefined && pack.kind === 'directive') {
          pushPack(pack);
        }
      }
      const borderBonuses = resolveBorderBonusesForSector(
        project,
        scenario.id,
        campaign.conqueredSectors,
      );
      for (const bonusId of borderBonuses) {
        pushPack(metaCatalog.modifierPacks.byId(bonusId));
      }
    }
  }

  return packs;
}

function canPlaceAnchoredStructure(
  simDb: ContentDb,
  map: ResolvedMap,
  pt: { readonly x: number; readonly y: number },
  structureDef: ResolvedStructure,
  occupiedRects: readonly Rect[],
): boolean {
  const { w, h } = structureDef.footprint;
  if (w <= 0 || h <= 0 || pt.x < 0 || pt.y < 0 || pt.x + w > map.width || pt.y + h > map.height) {
    return false;
  }

  let baseHeight: number | null = null;
  let hasRequiredDeposit =
    structureDef.requiresDeposit === undefined || structureDef.requiresDeposit < 0;

  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) {
      const idx = (pt.y + dy) * map.width + (pt.x + dx);
      const surfaceIdx = map.grid.surfaces[idx];
      const surface = surfaceIdx !== undefined ? simDb.surfaces.byIndex(surfaceIdx) : undefined;
      if (surface === undefined || !surface.costs.some((cost) => cost >= 0)) {
        return false;
      }
      if ((map.grid.ramps[idx] ?? 0) !== 0) {
        return false;
      }
      const cellHeight = map.grid.heights[idx] ?? 0;
      if (baseHeight === null) {
        baseHeight = cellHeight;
      } else if (cellHeight !== baseHeight) {
        return false;
      }
      if (!hasRequiredDeposit && surface.deposit === structureDef.requiresDeposit) {
        hasRequiredDeposit = true;
      }
    }
  }

  if (!hasRequiredDeposit) {
    return false;
  }

  const rect: Rect = { x: pt.x, y: pt.y, w, h };
  return !occupiedRects.some((occupied) => rectsOverlap(rect, occupied));
}

function collectOccupiedRects(simDb: ContentDb, baseSetup: MatchSetup): Rect[] {
  const occupiedRects: Rect[] = [];
  for (const faction of baseSetup.factions) {
    for (const st of faction.start?.structures ?? []) {
      const def = simDb.structures.byId(st.structure);
      if (def !== undefined) {
        occupiedRects.push({ x: st.x, y: st.y, w: def.footprint.w, h: def.footprint.h });
      }
    }
  }
  for (const ruin of baseSetup.neutralRuins ?? []) {
    const def = simDb.structures.byId(ruin.structure);
    if (def !== undefined) {
      occupiedRects.push({ x: ruin.x, y: ruin.y, w: def.footprint.w, h: def.footprint.h });
    }
  }
  return occupiedRects;
}

export function composeMatchSetup(
  simDb: ContentDb,
  metaCatalog: MetaCatalog,
  scenario: ScenarioDef,
  profile: PlayerProfileV1,
  options: { readonly seed: number },
): MatchSetup {
  const baseSetup = composeBaseScenarioSetup(simDb, scenario, options.seed);
  const map = simDb.maps.byId(scenario.mapId);
  if (map === undefined) {
    throw new Error(`scenario '${scenario.id}' references unknown map '${scenario.mapId}'`);
  }

  const activePacks = collectActiveModifierPacks(metaCatalog, scenario, profile);
  const localFaction = scenario.factions.find((f) => f.controller === 'local');
  const enemyFactionIds = new Set<number>();
  if (localFaction !== undefined) {
    for (const rel of scenario.relations) {
      if (rel.relation !== 'hostile') {
        continue;
      }
      if (Number(rel.a) === Number(localFaction.id)) {
        enemyFactionIds.add(Number(rel.b));
      } else if (Number(rel.b) === Number(localFaction.id)) {
        enemyFactionIds.add(Number(rel.a));
      }
    }
  }

  const occupiedRects = collectOccupiedRects(simDb, baseSetup);
  const playerUnlocks = new Set<ContentId>(profile.permanent.simUnlocks);
  const stockDeltas = new Map<ContentId, number>();
  const anchorCandidates: { readonly point: string; readonly structure: ContentId }[] = [];

  for (const pack of activePacks) {
    for (const effect of pack.effects) {
      if (effect.kind === 'unlock') {
        playerUnlocks.add(effect.unlockId);
      } else if (effect.kind === 'stock_delta') {
        const prev = stockDeltas.get(effect.cargo) ?? 0;
        stockDeltas.set(effect.cargo, prev + Math.trunc(effect.delta));
      } else if (effect.kind === 'anchor_structure') {
        anchorCandidates.push({ point: effect.point, structure: effect.structure });
      }
    }
  }

  const sortedPlayerUnlocks = [...playerUnlocks]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_CARRY_IN_UNLOCKS);

  const factions: MatchSetup['factions'][number][] = baseSetup.factions.map((faction) => {
    const isLocal = faction.controller === 'local';
    const isEnemy = enemyFactionIds.has(Number(faction.id));

    const modifiers: NonNullable<MatchSetup['factions'][number]['carryIn']['modifiers']>[number][] =
      [];
    for (const pack of activePacks) {
      for (const effect of pack.effects) {
        if (effect.kind !== 'modifier' || modifiers.length >= MAX_CARRY_IN_MODIFIERS) {
          continue;
        }
        const applies =
          effect.target === 'all' ||
          (effect.target === 'player' && isLocal) ||
          (effect.target === 'enemy' && isEnemy);
        if (!applies) {
          continue;
        }
        modifiers.push({
          stat: effect.stat,
          op: effect.op,
          value: Math.trunc(effect.value),
          source: pack.id,
          ...(effect.tags !== undefined && effect.tags.length > 0
            ? { tags: [...effect.tags] }
            : {}),
        });
      }
    }

    const startStructures = [...(faction.start?.structures ?? [])];
    if (isLocal) {
      for (const candidate of anchorCandidates) {
        if (startStructures.length >= MAX_START_STRUCTURES) {
          break;
        }
        const pt = map.points[candidate.point];
        const structureDef = simDb.structures.byId(candidate.structure);
        if (
          pt === undefined ||
          structureDef === undefined ||
          !canPlaceAnchoredStructure(simDb, map, pt, structureDef, occupiedRects)
        ) {
          continue;
        }
        occupiedRects.push({
          x: pt.x,
          y: pt.y,
          w: structureDef.footprint.w,
          h: structureDef.footprint.h,
        });
        startStructures.push({ structure: candidate.structure, x: pt.x, y: pt.y });
      }
    }

    const startUnits = [...(faction.start?.units ?? [])];
    const stock: Record<string, number> = { ...(faction.start?.stock ?? {}) };
    if (isLocal) {
      for (const [cargoId, delta] of stockDeltas) {
        if (simDb.cargos.byId(cargoId) === undefined) {
          continue;
        }
        const hasExisting = Object.prototype.hasOwnProperty.call(stock, cargoId);
        if (!hasExisting && delta <= 0) {
          continue;
        }
        stock[cargoId] = Math.max(0, (stock[cargoId] ?? 0) + delta);
      }
    }

    const hasStock = Object.keys(stock).length > 0;
    const hasStart = startUnits.length > 0 || startStructures.length > 0 || hasStock;

    return {
      ...faction,
      carryIn: {
        unlocks: isLocal ? sortedPlayerUnlocks : [],
        ...(modifiers.length > 0 ? { modifiers } : {}),
      },
      ...(hasStart
        ? {
            start: {
              units: startUnits,
              ...(startStructures.length > 0 ? { structures: startStructures } : {}),
              ...(hasStock ? { stock } : {}),
            },
          }
        : {}),
    };
  });

  const setup: MatchSetup = {
    ...baseSetup,
    factions,
  };

  const validated = parseMatchSetup(setup);
  if (!validated.ok) {
    throw new Error(`composed match setup is invalid: ${validated.errors.join('; ')}`);
  }
  return validated.setup;
}
