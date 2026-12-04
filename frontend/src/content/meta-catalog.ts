// Main-thread meta content catalog (Decision 2A): validates scenarios,
// doctrine groups, modifier packs, campaign projects, and audit mails against
// a loaded simulation ContentDb and registered StatDefs. Never imported by sim-worker.
import { getStatDef } from '../core/index';
import type { AnySchema, Infer } from '../core/index';
import { doctrineGroups, mails, modifierPacks, projects } from './frontline_td/meta-packs';
import { scenarios } from './frontline_td/scenarios';
import { indexRegistry, makeRegistry } from './load';
import type { ContentDb, ResolvedMap } from './load';
import {
  auditMailSchema,
  campaignProjectSchema,
  doctrineGroupSchema,
  scenarioSchema,
  validateModifierPack,
} from './meta-schema';
import type {
  AuditMailDef,
  CampaignProjectDef,
  DoctrineGroupDef,
  MetaCatalog,
  ModifierPackDef,
  ScenarioDef,
} from './meta-schema';

export interface MetaCatalogSource {
  readonly scenarios: readonly unknown[];
  readonly doctrineGroups: readonly unknown[];
  readonly modifierPacks: readonly unknown[];
  readonly projects: readonly unknown[];
  readonly mails: readonly unknown[];
}

export const META_CATALOG_CONTENT: MetaCatalogSource = {
  scenarios,
  doctrineGroups,
  modifierPacks,
  projects,
  mails,
};

interface OccupiedRect {
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

function indexValidatedModifierPacks(raw: readonly unknown[], errors: string[]): ModifierPackDef[] {
  const parsed: ModifierPackDef[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const result = validateModifierPack(entry);
    if (!result.ok) {
      errors.push(`modifierPacks${result.path.slice(1)}: ${result.message}`);
      continue;
    }
    if (seen.has(result.value.id)) {
      errors.push(`modifierPacks: duplicate id '${result.value.id}'`);
      continue;
    }
    seen.add(result.value.id);
    parsed.push(result.value);
  }
  return parsed.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

interface ScenarioCheckCtx {
  readonly scenarioId: string;
  readonly map: ResolvedMap | undefined;
  readonly simDb: ContentDb;
  readonly groundCls: number;
  readonly occupied: OccupiedRect[];
  readonly errors: string[];
}

function validatePlacedFootprint(
  ctx: ScenarioCheckCtx,
  label: string,
  pt: { readonly x: number; readonly y: number },
  footprint: { readonly w: number; readonly h: number },
): void {
  const { scenarioId, map, simDb, groundCls, occupied, errors } = ctx;
  if (map === undefined) return;
  if (pt.x < 0 || pt.y < 0 || pt.x + footprint.w > map.width || pt.y + footprint.h > map.height) {
    errors.push(`scenarios: '${scenarioId}' ${label} footprint is outside map '${map.id}'`);
    return;
  }
  let h0 = -1;
  let terrainFailed = false;
  let rampFailed = false;
  let unevenFailed = false;
  for (let dy = 0; dy < footprint.h; dy += 1) {
    for (let dx = 0; dx < footprint.w; dx += 1) {
      const idx = (pt.y + dy) * map.width + (pt.x + dx);
      const surface = simDb.surfaces.byIndex(map.grid.surfaces[idx] ?? 0);
      const cost = surface?.costs[groundCls] ?? -1;
      const visual = surface?.visual;
      const passable =
        surface !== undefined &&
        cost >= 0 &&
        visual !== 'shallow_water' &&
        visual !== 'deep_water' &&
        visual !== 'rock';
      if (!passable) terrainFailed = true;
      if ((map.grid.ramps[idx] ?? 0) !== 0) rampFailed = true;
      const ch = map.grid.heights[idx] ?? 0;
      if (h0 < 0) h0 = ch;
      else if (ch !== h0) unevenFailed = true;
    }
  }
  if (terrainFailed) errors.push(`scenarios: '${scenarioId}' ${label} sits on impassable terrain`);
  if (rampFailed) errors.push(`scenarios: '${scenarioId}' ${label} overlaps a terrain ramp`);
  if (unevenFailed) errors.push(`scenarios: '${scenarioId}' ${label} spans uneven terrain height`);
  const rect: OccupiedRect = { label, x: pt.x, y: pt.y, w: footprint.w, h: footprint.h };
  for (const prev of occupied) {
    const overlaps =
      rect.x < prev.x + prev.w &&
      rect.x + rect.w > prev.x &&
      rect.y < prev.y + prev.h &&
      rect.y + rect.h > prev.y;
    if (overlaps) errors.push(`scenarios: '${scenarioId}' ${label} overlaps ${prev.label}`);
  }
  occupied.push(rect);
}

function checkPointedStructure(
  ctx: ScenarioCheckCtx,
  ownerLabel: string,
  structureId: string,
  pointName: string,
  requireCapture: boolean,
): void {
  const { scenarioId, map, simDb, errors } = ctx;
  const def = simDb.structures.byId(structureId);
  if (def === undefined) {
    errors.push(`scenarios: '${scenarioId}' ${ownerLabel} unknown structure '${structureId}'`);
  } else if (requireCapture && def.capture === undefined) {
    errors.push(
      `scenarios: '${scenarioId}' neutral ruin '${structureId}' must declare capture profile`,
    );
  }
  if (map === undefined) return;
  const pt = map.points[pointName];
  if (pt === undefined) {
    errors.push(`scenarios: '${scenarioId}' missing point '${pointName}' on map '${map.id}'`);
  } else if (def !== undefined) {
    validatePlacedFootprint(
      ctx,
      `${ownerLabel} '${structureId}' at '${pointName}'`,
      pt,
      def.footprint,
    );
  }
}

function validateScenarios(
  scenariosList: readonly ScenarioDef[],
  simDb: ContentDb,
  errors: string[],
): void {
  const groundCls =
    simDb.movementClasses.byId('frontline_td:ground')?.index ??
    simDb.movementClasses.list[0]?.index ??
    0;

  for (const scenario of scenariosList) {
    const map = simDb.maps.byId(scenario.mapId);
    if (map === undefined)
      errors.push(`scenarios: '${scenario.id}' unknown map '${scenario.mapId}'`);
    if (scenario.factions.length === 0)
      errors.push(`scenarios: '${scenario.id}' must define at least one faction`);

    const factionIds = new Set<number>();
    const ctx: ScenarioCheckCtx = {
      scenarioId: scenario.id,
      map,
      simDb,
      groundCls,
      occupied: [],
      errors,
    };
    let localCount = 0;
    let hasDirector = false;

    for (const faction of scenario.factions) {
      if (factionIds.has(faction.id))
        errors.push(`scenarios: '${scenario.id}' duplicate faction ${faction.id}`);
      factionIds.add(faction.id);
      if (faction.controller === 'local') localCount += 1;
      if (faction.controller === 'director') hasDirector = true;

      for (const st of faction.structures) {
        checkPointedStructure(ctx, `faction ${faction.id}`, st.structure, st.point, false);
      }
      for (const unit of faction.units) {
        if (simDb.units.byId(unit.unit) === undefined) {
          errors.push(`scenarios: '${scenario.id}' unknown unit '${unit.unit}'`);
        }
        const pt = map?.points[unit.point];
        if (map !== undefined && pt === undefined) {
          errors.push(
            `scenarios: '${scenario.id}' missing point '${unit.point}' on map '${map.id}'`,
          );
        } else if (map !== undefined && pt !== undefined) {
          if (pt.x < 0 || pt.y < 0 || pt.x >= map.width || pt.y >= map.height) {
            errors.push(`scenarios: '${scenario.id}' unit point '${unit.point}' is outside map`);
          }
        }
      }
      for (const cargoId of Object.keys(faction.stock ?? {})) {
        if (simDb.cargos.byId(cargoId) === undefined) {
          errors.push(`scenarios: '${scenario.id}' stock unknown cargo '${cargoId}'`);
        }
      }
    }

    if (localCount > 1) errors.push(`scenarios: '${scenario.id}' has multiple 'local' factions`);
    if (
      hasDirector &&
      map !== undefined &&
      !Object.prototype.hasOwnProperty.call(map.points, 'enemy_rally')
    ) {
      errors.push(
        `scenarios: '${scenario.id}' has 'director' faction so map '${map.id}' needs 'enemy_rally'`,
      );
    }

    const relationPairs = new Set<string>();
    for (const rel of scenario.relations) {
      if (!factionIds.has(rel.a) || !factionIds.has(rel.b) || rel.a === rel.b) {
        errors.push(`scenarios: '${scenario.id}' invalid relation (${rel.a}, ${rel.b})`);
        continue;
      }
      const pairKey = Number(rel.a) <= Number(rel.b) ? `${rel.a}:${rel.b}` : `${rel.b}:${rel.a}`;
      if (relationPairs.has(pairKey))
        errors.push(`scenarios: '${scenario.id}' duplicate relation (${rel.a}, ${rel.b})`);
      relationPairs.add(pairKey);
    }

    for (const ruin of scenario.neutralRuins ?? []) {
      checkPointedStructure(ctx, 'neutralRuins', ruin.structure, ruin.point, true);
    }
  }
}

function validateModifierPacks(
  packs: readonly ModifierPackDef[],
  groups: readonly DoctrineGroupDef[],
  simDb: ContentDb,
  errors: string[],
): void {
  const groupIds = new Set<string>(groups.map((g) => g.id));
  const validUnlockIds = new Set<string>();
  for (const st of simDb.structures.list) {
    if (st.requiresUnlock !== undefined) validUnlockIds.add(st.requiresUnlock);
  }
  for (const u of simDb.units.list) {
    if (u.requiresUnlock !== undefined) validUnlockIds.add(u.requiresUnlock);
  }

  for (const pack of packs) {
    if (pack.kind === 'doctrine') {
      if (pack.exclusiveGroup === undefined) {
        errors.push(`modifierPacks: doctrine '${pack.id}' must declare exclusiveGroup`);
      } else if (!groupIds.has(pack.exclusiveGroup)) {
        errors.push(
          `modifierPacks: doctrine '${pack.id}' unknown exclusiveGroup '${pack.exclusiveGroup}'`,
        );
      }
    } else if (pack.exclusiveGroup !== undefined) {
      errors.push(`modifierPacks: ${pack.kind} '${pack.id}' must not declare exclusiveGroup`);
    }

    for (const effect of pack.effects) {
      switch (effect.kind) {
        case 'modifier':
          if (getStatDef(effect.stat) === undefined) {
            errors.push(`modifierPacks: '${pack.id}' unknown stat '${effect.stat}'`);
          }
          if (effect.tags !== undefined && effect.tags.length === 0) {
            errors.push(`modifierPacks: '${pack.id}' modifier tags must be non-empty`);
          }
          break;
        case 'unlock':
          if (!validUnlockIds.has(effect.unlockId)) {
            errors.push(
              `modifierPacks: '${pack.id}' unlockId '${effect.unlockId}' has no requiresUnlock`,
            );
          }
          break;
        case 'stock_delta':
          if (simDb.cargos.byId(effect.cargo) === undefined) {
            errors.push(`modifierPacks: '${pack.id}' unknown cargo '${effect.cargo}'`);
          }
          break;
        case 'anchor_structure':
          if (simDb.structures.byId(effect.structure) === undefined) {
            errors.push(`modifierPacks: '${pack.id}' unknown structure '${effect.structure}'`);
          }
          break;
      }
    }
  }
}

function validateProjects(
  projectsList: readonly CampaignProjectDef[],
  scenariosList: readonly ScenarioDef[],
  packs: readonly ModifierPackDef[],
  mailsList: readonly AuditMailDef[],
  errors: string[],
): void {
  const scenarioIds = new Set<string>(scenariosList.map((sc) => sc.id));
  const packById = new Map<string, ModifierPackDef>(packs.map((p) => [p.id, p]));
  const mailIds = new Set<string>(mailsList.map((m) => m.id));

  for (const project of projectsList) {
    if (project.sectors.length === 0) {
      errors.push(`projects: '${project.id}' must define at least one sector`);
      continue;
    }
    const sectorById = new Map<string, CampaignProjectDef['sectors'][number]>();
    const startIds: string[] = [];
    for (const sector of project.sectors) {
      if (!scenarioIds.has(sector.scenarioId))
        errors.push(`projects: '${project.id}' unknown scenario '${sector.scenarioId}'`);
      if (sectorById.has(sector.scenarioId))
        errors.push(`projects: '${project.id}' duplicate sector '${sector.scenarioId}'`);
      else sectorById.set(sector.scenarioId, sector);
      if (sector.isStart) startIds.push(sector.scenarioId);
    }
    if (startIds.length === 0)
      errors.push(`projects: '${project.id}' must have at least one isStart sector`);

    for (const sector of project.sectors) {
      const seenNeighbors = new Set<string>();
      for (const edge of sector.neighbors) {
        if (edge.targetScenarioId === sector.scenarioId) {
          errors.push(`projects: '${project.id}' sector '${sector.scenarioId}' self-neighbor`);
        } else if (!sectorById.has(edge.targetScenarioId)) {
          errors.push(`projects: '${project.id}' unknown neighbor '${edge.targetScenarioId}'`);
        }
        if (seenNeighbors.has(edge.targetScenarioId)) {
          errors.push(`projects: '${project.id}' duplicate edge to '${edge.targetScenarioId}'`);
        }
        seenNeighbors.add(edge.targetScenarioId);
        if (edge.borderBonusPackId !== undefined) {
          const bonus = packById.get(edge.borderBonusPackId);
          if (bonus === undefined)
            errors.push(
              `projects: '${project.id}' unknown borderBonusPackId '${edge.borderBonusPackId}'`,
            );
          else if (bonus.kind !== 'border_bonus')
            errors.push(
              `projects: '${project.id}' borderBonusPackId '${edge.borderBonusPackId}' must be 'border_bonus'`,
            );
        }
      }
    }

    if (startIds.length > 0) {
      const visited = new Set<string>(startIds);
      const queue = [...startIds];
      while (queue.length > 0) {
        const cur = queue.shift();
        const node = cur !== undefined ? sectorById.get(cur) : undefined;
        if (node === undefined) continue;
        for (const edge of node.neighbors) {
          if (sectorById.has(edge.targetScenarioId) && !visited.has(edge.targetScenarioId)) {
            visited.add(edge.targetScenarioId);
            queue.push(edge.targetScenarioId);
          }
        }
      }
      for (const sector of project.sectors) {
        if (!visited.has(sector.scenarioId))
          errors.push(
            `projects: '${project.id}' sector '${sector.scenarioId}' is unreachable from isStart`,
          );
      }
    }

    const seenDirectives = new Set<string>();
    for (const directiveId of project.directivePool) {
      if (seenDirectives.has(directiveId))
        errors.push(`projects: '${project.id}' duplicate directive '${directiveId}'`);
      seenDirectives.add(directiveId);
      const directive = packById.get(directiveId);
      if (directive === undefined)
        errors.push(`projects: '${project.id}' unknown directive '${directiveId}'`);
      else if (directive.kind !== 'directive')
        errors.push(`projects: '${project.id}' '${directiveId}' must have kind 'directive'`);
    }

    const m = project.mails;
    for (const mailId of [
      m.onboarding,
      m.sectorCleared,
      m.sectorFailed,
      m.sectorDraw,
      m.projectComplete,
    ]) {
      if (!mailIds.has(mailId)) errors.push(`projects: '${project.id}' unknown mail '${mailId}'`);
    }
  }
}

export function loadMetaCatalog(
  simDb: ContentDb,
  source: MetaCatalogSource = META_CATALOG_CONTENT,
): MetaCatalog {
  const errors: string[] = [];
  const idx = <S extends AnySchema>(name: string, schema: S, raw: readonly unknown[]): Infer<S>[] =>
    indexRegistry(name, schema, raw, errors, '');

  const scenarioEntries = idx('scenarios', scenarioSchema, source.scenarios) as ScenarioDef[];
  const groupEntries = idx(
    'doctrineGroups',
    doctrineGroupSchema,
    source.doctrineGroups,
  ) as DoctrineGroupDef[];
  const packEntries = indexValidatedModifierPacks(source.modifierPacks, errors);
  const projectEntries = idx(
    'projects',
    campaignProjectSchema,
    source.projects,
  ) as CampaignProjectDef[];
  const mailEntries = idx('mails', auditMailSchema, source.mails) as AuditMailDef[];

  validateScenarios(scenarioEntries, simDb, errors);
  validateModifierPacks(packEntries, groupEntries, simDb, errors);
  validateProjects(projectEntries, scenarioEntries, packEntries, mailEntries, errors);

  if (errors.length > 0) {
    throw new Error(`meta catalog load failed:\n${errors.map((e) => `  - ${e}`).join('\n')}`);
  }

  return {
    scenarios: makeRegistry(scenarioEntries),
    doctrineGroups: makeRegistry(groupEntries),
    modifierPacks: makeRegistry(packEntries),
    projects: makeRegistry(projectEntries),
    mails: makeRegistry(mailEntries),
  };
}
