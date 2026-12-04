// Content schemas and types for main-thread campaign scenarios, doctrine
// groups, modifier packs, projects, and audit mails (Contract B).
// Pure definitions with zero runtime side effects; excluded from sim-worker.
import { s } from '../core/index';
import type { ContentId, FactionId, Infer } from '../core/index';
import type { Registry } from './load';

export type MetaValidationResult<T> =
  { ok: true; value: T } | { ok: false; path: string; message: string };

interface ScenarioUnitPlacement {
  readonly unit: ContentId;
  readonly point: string;
  readonly count: number;
}

interface ScenarioStructurePlacement {
  readonly structure: ContentId;
  readonly point: string;
}

interface ScenarioFactionDef {
  readonly id: FactionId;
  readonly controller: 'local' | 'none' | 'director';
  readonly vision?: 'fog' | 'omniscient';
  readonly structures: readonly ScenarioStructurePlacement[];
  readonly units: readonly ScenarioUnitPlacement[];
  readonly stock?: Readonly<Record<string, number>>;
}

export interface ScenarioDef {
  readonly id: ContentId;
  readonly mapId: ContentId;
  readonly mode: ContentId;
  readonly titleKey: string;
  readonly descKey: string;
  readonly difficulty: 'standard' | 'elevated';
  readonly factions: readonly ScenarioFactionDef[];
  readonly relations: readonly {
    readonly a: FactionId;
    readonly b: FactionId;
    readonly relation: 'hostile' | 'allied' | 'neutral';
  }[];
  readonly neutralRuins?: readonly ScenarioStructurePlacement[];
}

type ModifierPackKind = 'doctrine' | 'directive' | 'border_bonus';

export interface DoctrineGroupDef {
  readonly id: ContentId;
  readonly titleKey: string;
}

type PackEffect =
  | {
      readonly kind: 'modifier';
      readonly target: 'player' | 'enemy' | 'all';
      readonly stat: ContentId;
      readonly op: 'add' | 'rate_bp' | 'mult_bp';
      readonly value: number;
      readonly tags?: readonly ContentId[];
    }
  | {
      readonly kind: 'unlock';
      readonly target: 'player';
      readonly unlockId: ContentId;
    }
  | {
      readonly kind: 'stock_delta';
      readonly target: 'player';
      readonly cargo: ContentId;
      readonly delta: number;
    }
  | {
      readonly kind: 'anchor_structure';
      readonly target: 'player';
      readonly point: string; // named map anchor; skipped safely if map lacks anchor
      readonly structure: ContentId;
    };

export interface ModifierPackDef {
  readonly id: ContentId;
  readonly kind: ModifierPackKind;
  readonly exclusiveGroup?: ContentId;
  readonly titleKey: string;
  readonly descKey: string;
  readonly effects: readonly PackEffect[];
}

interface ProjectSectorEdge {
  readonly targetScenarioId: ContentId;
  readonly borderBonusPackId?: ContentId; // granted to targetScenarioId once this sector is conquered
}

interface ProjectSectorNode {
  readonly scenarioId: ContentId;
  readonly isStart: boolean;
  readonly neighbors: readonly ProjectSectorEdge[];
}

interface CampaignProjectMails {
  readonly onboarding: ContentId;
  readonly sectorCleared: ContentId;
  readonly sectorFailed: ContentId;
  readonly sectorDraw: ContentId;
  readonly projectComplete: ContentId;
}

export interface CampaignProjectDef {
  readonly id: ContentId;
  readonly titleKey: string;
  readonly descKey: string;
  readonly sectors: readonly ProjectSectorNode[];
  readonly directivePool: readonly ContentId[]; // ModifierPackDef ids of kind 'directive'
  readonly mails: CampaignProjectMails;
  readonly completionRewardCredits: number;
  readonly sectorRewardCredits: number;
}

export interface AuditMailDef {
  readonly id: ContentId;
  readonly subjectKey: string;
  readonly bodyKey: string;
  readonly senderKey: string;
}

export interface MetaCatalog {
  scenarios: Registry<ScenarioDef>;
  doctrineGroups: Registry<DoctrineGroupDef>;
  modifierPacks: Registry<ModifierPackDef>;
  projects: Registry<CampaignProjectDef>;
  mails: Registry<AuditMailDef>;
}

const NON_EMPTY_KEY_RE = /\S/;
const MODIFIER_PACK_KINDS = ['doctrine', 'directive', 'border_bonus'] as const;

const scenarioUnitPlacementSchema = s.object({
  unit: s.contentId(),
  point: s.string({ maxLength: 64, pattern: NON_EMPTY_KEY_RE }),
  count: s.int({ min: 1, max: 1024 }),
});

const scenarioStructurePlacementSchema = s.object({
  structure: s.contentId(),
  point: s.string({ maxLength: 64, pattern: NON_EMPTY_KEY_RE }),
});

const scenarioFactionSchema = s.object({
  id: s.factionId(),
  controller: s.enumOf(['local', 'none', 'director'] as const),
  vision: s.optional(s.enumOf(['fog', 'omniscient'] as const)),
  structures: s.array(scenarioStructurePlacementSchema, { maxLength: 64 }),
  units: s.array(scenarioUnitPlacementSchema, { maxLength: 64 }),
  stock: s.optional(s.record(s.int({ min: 0 }), { maxLength: 64 })),
});

const scenarioRelationSchema = s.object({
  a: s.factionId(),
  b: s.factionId(),
  relation: s.enumOf(['hostile', 'allied', 'neutral'] as const),
});

export const scenarioSchema = s.object({
  id: s.contentId(),
  mapId: s.contentId(),
  mode: s.contentId(),
  titleKey: s.string({ maxLength: 128, pattern: NON_EMPTY_KEY_RE }),
  descKey: s.string({ maxLength: 128, pattern: NON_EMPTY_KEY_RE }),
  difficulty: s.enumOf(['standard', 'elevated'] as const),
  factions: s.array(scenarioFactionSchema, { maxLength: 16 }),
  relations: s.array(scenarioRelationSchema, { maxLength: 256 }),
  neutralRuins: s.optional(s.array(scenarioStructurePlacementSchema, { maxLength: 64 })),
});

export const doctrineGroupSchema = s.object({
  id: s.contentId(),
  titleKey: s.string({ maxLength: 128, pattern: NON_EMPTY_KEY_RE }),
});

const modifierEffectSchema = s.object({
  kind: s.literal('modifier'),
  target: s.enumOf(['player', 'enemy', 'all'] as const),
  stat: s.contentId(),
  op: s.enumOf(['add', 'rate_bp', 'mult_bp'] as const),
  value: s.int({ min: -1_000_000_000, max: 1_000_000_000 }),
  tags: s.optional(s.array(s.contentId(), { maxLength: 32 })),
});

const unlockEffectSchema = s.object({
  kind: s.literal('unlock'),
  target: s.literal('player'),
  unlockId: s.contentId(),
});

const stockDeltaEffectSchema = s.object({
  kind: s.literal('stock_delta'),
  target: s.literal('player'),
  cargo: s.contentId(),
  delta: s.int({ min: -1_000_000, max: 1_000_000 }),
});

const anchorStructureEffectSchema = s.object({
  kind: s.literal('anchor_structure'),
  target: s.literal('player'),
  point: s.string({ maxLength: 64, pattern: NON_EMPTY_KEY_RE }),
  structure: s.contentId(),
});

const modifierPackHeaderSchema = s.object({
  id: s.contentId(),
  kind: s.enumOf(MODIFIER_PACK_KINDS),
  exclusiveGroup: s.optional(s.contentId()),
  titleKey: s.string({ maxLength: 128, pattern: NON_EMPTY_KEY_RE }),
  descKey: s.string({ maxLength: 128, pattern: NON_EMPTY_KEY_RE }),
});

const PACK_KEYS = new Set(['id', 'kind', 'exclusiveGroup', 'titleKey', 'descKey', 'effects']);

function validatePackEffect(value: unknown, index: number): MetaValidationResult<PackEffect> {
  const path = `$.effects[${index}]`;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, path, message: 'expected an object' };
  }
  const kind = (value as { kind?: unknown }).kind;
  switch (kind) {
    case 'modifier': {
      const res = s.validate(modifierEffectSchema, value);
      if (!res.ok) {
        return { ok: false, path: `${path}${res.path.slice(1)}`, message: res.message };
      }
      if (res.value.tags !== undefined && res.value.tags.length === 0) {
        return { ok: false, path: `${path}.tags`, message: 'tags array must be non-empty' };
      }
      return {
        ok: true,
        value: {
          kind: res.value.kind,
          target: res.value.target,
          stat: res.value.stat,
          op: res.value.op,
          value: res.value.value,
          ...(res.value.tags !== undefined ? { tags: res.value.tags } : {}),
        },
      };
    }
    case 'unlock': {
      const res = s.validate(unlockEffectSchema, value);
      return res.ok
        ? res
        : { ok: false, path: `${path}${res.path.slice(1)}`, message: res.message };
    }
    case 'stock_delta': {
      const res = s.validate(stockDeltaEffectSchema, value);
      return res.ok
        ? res
        : { ok: false, path: `${path}${res.path.slice(1)}`, message: res.message };
    }
    case 'anchor_structure': {
      const res = s.validate(anchorStructureEffectSchema, value);
      return res.ok
        ? res
        : { ok: false, path: `${path}${res.path.slice(1)}`, message: res.message };
    }
    default:
      return {
        ok: false,
        path: `${path}.kind`,
        message: 'must be one of modifier, unlock, stock_delta, anchor_structure',
      };
  }
}

export function validateModifierPack(value: unknown): MetaValidationResult<ModifierPackDef> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, path: '$', message: 'expected an object' };
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!PACK_KEYS.has(key)) {
      return { ok: false, path: `$.${key}`, message: 'unknown key' };
    }
  }
  const headerCandidate: Record<string, unknown> = {};
  for (const key of ['id', 'kind', 'exclusiveGroup', 'titleKey', 'descKey']) {
    if (key in record && record[key] !== undefined) {
      headerCandidate[key] = record[key];
    }
  }
  const headerResult = s.validate(modifierPackHeaderSchema, headerCandidate);
  if (!headerResult.ok) {
    return headerResult;
  }
  if (!('effects' in record)) {
    return { ok: false, path: '$.effects', message: 'missing required key' };
  }
  const rawEffects = record['effects'];
  if (!Array.isArray(rawEffects)) {
    return { ok: false, path: '$.effects', message: 'expected an array' };
  }
  if (rawEffects.length > 32) {
    return { ok: false, path: '$.effects', message: 'length must be <= 32' };
  }
  const effects: PackEffect[] = [];
  for (let i = 0; i < rawEffects.length; i++) {
    const effResult = validatePackEffect(rawEffects[i], i);
    if (!effResult.ok) {
      return effResult;
    }
    effects.push(effResult.value);
  }
  const header: Infer<typeof modifierPackHeaderSchema> = headerResult.value;
  return {
    ok: true,
    value: {
      id: header.id,
      kind: header.kind,
      ...(header.exclusiveGroup !== undefined ? { exclusiveGroup: header.exclusiveGroup } : {}),
      titleKey: header.titleKey,
      descKey: header.descKey,
      effects,
    },
  };
}

const projectSectorEdgeSchema = s.object({
  targetScenarioId: s.contentId(),
  borderBonusPackId: s.optional(s.contentId()),
});

const projectSectorNodeSchema = s.object({
  scenarioId: s.contentId(),
  isStart: s.bool(),
  neighbors: s.array(projectSectorEdgeSchema, { maxLength: 32 }),
});

const campaignProjectMailsSchema = s.object({
  onboarding: s.contentId(),
  sectorCleared: s.contentId(),
  sectorFailed: s.contentId(),
  sectorDraw: s.contentId(),
  projectComplete: s.contentId(),
});

export const campaignProjectSchema = s.object({
  id: s.contentId(),
  titleKey: s.string({ maxLength: 128, pattern: NON_EMPTY_KEY_RE }),
  descKey: s.string({ maxLength: 128, pattern: NON_EMPTY_KEY_RE }),
  sectors: s.array(projectSectorNodeSchema, { maxLength: 64 }),
  directivePool: s.array(s.contentId(), { maxLength: 64 }),
  mails: campaignProjectMailsSchema,
  completionRewardCredits: s.int({ min: 0, max: 1_000_000 }),
  sectorRewardCredits: s.int({ min: 0, max: 1_000_000 }),
});

export const auditMailSchema = s.object({
  id: s.contentId(),
  subjectKey: s.string({ maxLength: 128, pattern: NON_EMPTY_KEY_RE }),
  bodyKey: s.string({ maxLength: 128, pattern: NON_EMPTY_KEY_RE }),
  senderKey: s.string({ maxLength: 128, pattern: NON_EMPTY_KEY_RE }),
});
