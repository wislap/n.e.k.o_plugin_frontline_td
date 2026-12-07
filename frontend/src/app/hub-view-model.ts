// Pure view-model projection, slot sanitization, and match-settlement helpers for AppRoot (ADR 0071).
import { useCameraStore } from '../client/camera-store';
import { useHubStageStore } from '../client/hub-stage-store';
import { buildMapPreview, type MapPreviewData } from '../client/map-preview';
import { useOverlayStore } from '../client/overlay-store';
import type { SimClient } from '../client/sim-client';
import { localName, type ContentDb, type ResolvedMap } from '../content/index';
import type { MetaCatalog, ModifierPackDef } from '../content/meta';
import { readChannel, type ContentId, type Snapshot } from '../core/index';
import {
  CREDITS_CURRENCY_KEY,
  PRACTICE_CURRENCY_KEY,
  RESEARCH_CURRENCY_KEY,
  isDoctrineUnlocked,
  resolveAvailableSectors,
  resolveBorderBonusesForSector,
  resolveDoctrineGroups,
  resolveFoundryNodes,
  settleMatch,
  type PlayerProfileV1,
  type SettleMatchResult,
} from '../meta/index';
import { MatchSummaryChannel, type MatchSetup } from '../protocol/index';
import type {
  HubDirectiveOfferView,
  HubDoctrineGroupView,
  HubFoundryNodeView,
  HubPackView,
  HubProjectOptionView,
  HubProjectView,
  HubSectorView,
  MailInstanceView,
} from '../ui/hub/index';

export {
  createFreshSlotProfile,
  createSandboxSlotProfile,
  projectSaveSlots,
  sanitizeLoadedSlot,
  startDefaultCampaign,
  startProjectCampaign,
  type HubSlotState,
  type LoadedSaveSlot,
  type SaveSlotPreset,
} from './hub-slot-helpers';

export interface MatchInputBridge {
  isWebglContextLost(): boolean;
  setWebglContextLost(lost: boolean): void;
  setOnRestart(fn: () => void): void;
  setOnCancelPointer(fn: () => void): void;
  setOnCancelDiveAutoResume(fn: () => void): void;
  triggerRestart(): void;
  cancelPointer(): void;
  cancelDiveAutoResume(): void;
}

export function isMatchScreenActive(): boolean {
  const { screen, transition } = useHubStageStore.getState();
  return screen === 'match' && transition.kind === 'idle';
}

export function isMatchEndedSnapshot(snapshot: Snapshot | null): boolean {
  return snapshot !== null && readChannel(snapshot, MatchSummaryChannel)?.ended === true;
}

export function isGameInputBlocked(bridge: MatchInputBridge, client: SimClient): boolean {
  return (
    !isMatchScreenActive() ||
    useOverlayStore.getState().hasInputBlocker() ||
    isMatchEndedSnapshot(client.snapshots().latest) ||
    bridge.isWebglContextLost()
  );
}

export function centerOnStart(setup: MatchSetup, map: ResolvedMap): void {
  const start = setup.factions[0]?.start?.units[0];
  useCameraStore
    .getState()
    .setCenter(
      start !== undefined ? { x: start.x, y: start.y } : { x: map.width / 2, y: map.height / 2 },
    );
}

export function buildMapPreviewCache(simDb: ContentDb): ReadonlyMap<ContentId, MapPreviewData> {
  return new Map(simDb.maps.list.map((m) => [m.id, buildMapPreview(m, simDb)]));
}

function toHubPackView(pack: ModifierPackDef, unlocked = true, canUnlock = false): HubPackView {
  return {
    id: pack.id,
    localName: localName(pack.id),
    kind: pack.kind,
    titleKey: pack.titleKey,
    descKey: pack.descKey,
    ...(pack.exclusiveGroup !== undefined ? { exclusiveGroup: pack.exclusiveGroup } : {}),
    ...(pack.unlockCostPractice !== undefined
      ? { unlockCostPractice: pack.unlockCostPractice }
      : {}),
    unlocked,
    canUnlock,
  };
}

function resolvePackDefs(metaCatalog: MetaCatalog, ids: readonly ContentId[]): ModifierPackDef[] {
  return ids.flatMap((id) => {
    const p = metaCatalog.modifierPacks.byId(id);
    return p !== undefined ? [p] : [];
  });
}

function buildDoctrineGroups(
  metaCatalog: MetaCatalog,
  profile: PlayerProfileV1,
): HubDoctrineGroupView[] {
  const practicePoints = profile.permanent.currencies[PRACTICE_CURRENCY_KEY] ?? 0;
  return resolveDoctrineGroups(
    metaCatalog,
    profile.permanent.equippedDoctrines,
    profile.permanent.metaUnlocks,
  ).map((group) => ({
    groupId: group.groupId,
    titleKey: group.titleKey,
    equippedId: group.equippedId,
    options: group.options.map((opt) => {
      const unlocked = isDoctrineUnlocked(profile, opt);
      const cost = opt.unlockCostPractice ?? 0;
      return toHubPackView(opt, unlocked, !unlocked && practicePoints >= cost);
    }),
  }));
}

function buildFoundryNodeViews(
  metaCatalog: MetaCatalog,
  profile: PlayerProfileV1,
): HubFoundryNodeView[] {
  return resolveFoundryNodes(profile, metaCatalog).map((entry) => ({
    id: entry.node.id,
    unlockId: entry.node.unlockId,
    branch: entry.node.branch,
    titleKey: entry.node.titleKey,
    descKey: entry.node.descKey,
    costResearch: entry.node.costResearch,
    status: entry.status,
    prerequisiteTitleKeys: entry.node.prerequisites.flatMap((pid) => {
      const pNode = metaCatalog.foundryNodes.byId(pid);
      return pNode !== undefined ? [pNode.titleKey] : [];
    }),
    grantsStructureKey:
      entry.node.grantsStructureId !== undefined
        ? `structure.${localName(entry.node.grantsStructureId)}`
        : null,
    grantsUnitKey:
      entry.node.grantsUnitId !== undefined ? `unit.${localName(entry.node.grantsUnitId)}` : null,
  }));
}

function buildAvailableProjects(
  metaCatalog: MetaCatalog,
  activeProjectId: ContentId | null,
): HubProjectOptionView[] {
  return metaCatalog.projects.list.map((p) => {
    const sectorCount = p.sectors.length;
    const sectorRewardResearch = p.sectorRewardResearch ?? 0;
    const sectorRewardPractice = p.sectorRewardPractice ?? 0;
    const completionRewardResearch = p.completionRewardResearch ?? 0;
    const completionRewardPractice = p.completionRewardPractice ?? 0;
    return {
      id: p.id,
      titleKey: p.titleKey,
      descKey: p.descKey,
      tier: p.tier ?? (sectorCount <= 1 ? 'single_sector' : 'multi_sector'),
      sectorCount,
      sectorTitleKeys: p.sectors.flatMap((sec) => {
        const sc = metaCatalog.scenarios.byId(sec.scenarioId);
        return sc !== undefined ? [sc.titleKey] : [];
      }),
      kpiCount: p.kpis?.length ?? 0,
      kpis: (p.kpis ?? []).map((kpi) => ({
        id: kpi.id,
        titleKey: kpi.titleKey,
        descKey: kpi.descKey,
        threshold: kpi.threshold,
        rewardCredits: kpi.rewardCredits,
        rewardResearch: kpi.rewardResearch,
        rewardPractice: kpi.rewardPractice,
      })),
      sectorRewardCredits: p.sectorRewardCredits,
      sectorRewardResearch,
      sectorRewardPractice,
      completionRewardCredits: p.completionRewardCredits,
      completionRewardResearch,
      completionRewardPractice,
      totalBaseCredits: sectorCount * p.sectorRewardCredits + p.completionRewardCredits,
      totalBaseResearch: sectorCount * sectorRewardResearch + completionRewardResearch,
      totalBasePractice: sectorCount * sectorRewardPractice + completionRewardPractice,
      active: activeProjectId === p.id,
    };
  });
}

function buildMailViews(metaCatalog: MetaCatalog, profile: PlayerProfileV1): MailInstanceView[] {
  const entries: { readonly index: number; readonly mail: MailInstanceView }[] = [];
  profile.permanent.mailInbox.forEach((entry, index) => {
    const def = metaCatalog.mails.byId(entry.mailId);
    if (def === undefined) return;
    entries.push({
      index,
      mail: {
        instanceId: entry.instanceId,
        mailId: entry.mailId,
        subjectKey: def.subjectKey,
        bodyKey: def.bodyKey,
        senderKey: def.senderKey,
        ...(entry.params !== undefined ? { params: entry.params } : {}),
        read: entry.read,
        receivedAt: entry.receivedAt,
      },
    });
  });
  entries.sort((a, b) =>
    a.mail.receivedAt !== b.mail.receivedAt
      ? a.mail.receivedAt > b.mail.receivedAt
        ? -1
        : 1
      : b.index - a.index,
  );
  return entries.map((e) => e.mail);
}

export function buildHubViewModel(
  simDb: ContentDb,
  metaCatalog: MetaCatalog,
  profile: PlayerProfileV1,
  selectedScenarioId: ContentId | null,
  previewsByMapId: ReadonlyMap<ContentId, MapPreviewData>,
) {
  const campaign = profile.activeCampaign;
  const project = campaign !== null ? metaCatalog.projects.byId(campaign.projectId) : undefined;
  let activeProject: HubProjectView | null = null;
  const sectors: HubSectorView[] = [];
  let activeDirectives: HubPackView[] = [];
  let pendingOffer: HubDirectiveOfferView | null = null;

  if (campaign !== null && project !== undefined) {
    const available = resolveAvailableSectors(project, campaign.conqueredSectors);
    const unlockedSet = new Set<ContentId>(available.unlocked);
    const conqueredSet = new Set<ContentId>(available.conquered);
    activeProject = {
      projectId: project.id,
      titleKey: project.titleKey,
      descKey: project.descKey,
      tier: project.tier ?? (project.sectors.length <= 1 ? 'single_sector' : 'multi_sector'),
      conqueredCount: available.conquered.length,
      totalSectors: project.sectors.length,
      completed: available.completed,
      sectorRewardCredits: project.sectorRewardCredits,
      completionRewardCredits: project.completionRewardCredits,
      kpis: (project.kpis ?? []).map((kpi) => ({
        id: kpi.id,
        titleKey: kpi.titleKey,
        descKey: kpi.descKey,
        threshold: kpi.threshold,
        rewardCredits: kpi.rewardCredits,
        rewardResearch: kpi.rewardResearch,
        rewardPractice: kpi.rewardPractice,
      })),
    };
    for (const node of project.sectors) {
      const scenario = metaCatalog.scenarios.byId(node.scenarioId);
      if (scenario === undefined) continue;
      const map = simDb.maps.byId(scenario.mapId);
      const unlocked = unlockedSet.has(scenario.id);
      const record = profile.permanent.records[scenario.id];
      const borderBonusDefs = resolvePackDefs(
        metaCatalog,
        resolveBorderBonusesForSector(project, scenario.id, campaign.conqueredSectors),
      );
      const activeAnchors = new Set<string>();
      for (const pack of borderBonusDefs) {
        for (const effect of pack.effects) {
          if (effect.kind === 'anchor_structure') activeAnchors.add(effect.point);
        }
      }
      const preview =
        map !== undefined
          ? activeAnchors.size > 0
            ? buildMapPreview(map, simDb, { activeAnchors })
            : (previewsByMapId.get(scenario.mapId) ?? buildMapPreview(map, simDb))
          : { width: 1, height: 1, pixels: new Uint8ClampedArray(4), points: [] };
      sectors.push({
        scenarioId: scenario.id,
        localName: localName(scenario.id).replace(/^sector_/, ''),
        titleKey: scenario.titleKey,
        descKey: scenario.descKey,
        difficulty: scenario.difficulty,
        preview,
        unlocked,
        conquered: conqueredSet.has(scenario.id),
        ...(!unlocked ? { lockedReasonKey: 'hub.sector.locked' } : {}),
        borderBonuses: borderBonusDefs.map((p) => toHubPackView(p)),
        ...(record !== undefined
          ? {
              record: { attempts: record.attempts, wins: record.wins, bestTicks: record.bestTicks },
            }
          : {}),
      });
    }
    activeDirectives = resolvePackDefs(metaCatalog, campaign.activeDirectives).map((p) =>
      toHubPackView(p),
    );
    if (campaign.pendingOffer !== null) {
      const choices = resolvePackDefs(metaCatalog, campaign.pendingOffer.choices).map((p) =>
        toHubPackView(p),
      );
      if (choices.length > 0) {
        pendingOffer = { scenarioId: campaign.pendingOffer.scenarioId, choices };
      }
    }
  }

  const mails = buildMailViews(metaCatalog, profile);
  const resolvedSelection =
    selectedScenarioId !== null && sectors.some((s) => s.scenarioId === selectedScenarioId)
      ? selectedScenarioId
      : (sectors.find((s) => s.unlocked && !s.conquered)?.scenarioId ??
        sectors.find((s) => s.unlocked)?.scenarioId ??
        sectors[0]?.scenarioId ??
        null);
  return {
    activeProject,
    availableProjects: buildAvailableProjects(metaCatalog, project?.id ?? null),
    credits: profile.permanent.currencies[CREDITS_CURRENCY_KEY] ?? 0,
    researchPoints: profile.permanent.currencies[RESEARCH_CURRENCY_KEY] ?? 0,
    practicePoints: profile.permanent.currencies[PRACTICE_CURRENCY_KEY] ?? 0,
    foundryNodes: buildFoundryNodeViews(metaCatalog, profile),
    sectors,
    selectedScenarioId: resolvedSelection,
    activeDirectives,
    doctrineGroups: buildDoctrineGroups(metaCatalog, profile),
    pendingOffer,
    mails,
    unreadMailCount: mails.reduce((acc, m) => acc + (m.read ? 0 : 1), 0),
  };
}

export function applyMatchSettlement(
  profile: PlayerProfileV1,
  metaCatalog: MetaCatalog,
  scenarioId: ContentId,
  snapshot: Snapshot | null,
  nowIso: string,
  offerSeed: number,
): SettleMatchResult | null {
  if (snapshot === null) return null;
  const summary = readChannel(snapshot, MatchSummaryChannel);
  if (summary === null || !summary.ended) return null;
  return settleMatch(profile, metaCatalog, { scenarioId, summary, nowIso, offerSeed });
}

export function buildHubTerrainData(
  simDb: ContentDb,
  metaCatalog: MetaCatalog,
  selectedScenarioId: ContentId | null,
  fallbackScenarioId: ContentId | null,
): {
  readonly width: number;
  readonly height: number;
  readonly heights: Uint8Array;
  readonly ramps: Uint8Array;
  readonly surfaces: Uint8Array;
  readonly markers: readonly {
    readonly x: number;
    readonly y: number;
    readonly kind: 'hq' | 'enemy' | 'outpost' | 'rally' | 'ruin';
  }[];
} | null {
  const scenarioId = selectedScenarioId ?? fallbackScenarioId;
  const scenario =
    (scenarioId !== null ? metaCatalog.scenarios.byId(scenarioId) : undefined) ??
    metaCatalog.scenarios.list[0];
  const map = scenario !== undefined ? simDb.maps.byId(scenario.mapId) : undefined;
  if (map === undefined) return null;
  const { width, height, heights, ramps, surfaces: rawSurfaces } = map.grid;

  const surfaces = new Uint8Array(width * height);
  for (let i = 0; i < rawSurfaces.length; i += 1) {
    const surfaceDef = simDb.surfaces.byIndex(rawSurfaces[i] ?? 0);
    const visual = surfaceDef?.visual;
    if (visual === 'deep_water') surfaces[i] = 1;
    else if (visual === 'shallow_water') surfaces[i] = 2;
    else if (visual === 'forest') surfaces[i] = 3;
    else if (visual === 'rock') surfaces[i] = 4;
    else if (visual === 'ore' || surfaceDef?.deposit !== undefined) surfaces[i] = 5;
    else surfaces[i] = 0;
  }

  const markers: {
    readonly x: number;
    readonly y: number;
    readonly kind: 'hq' | 'enemy' | 'outpost' | 'rally' | 'ruin';
  }[] = [];
  for (const [name, pt] of Object.entries(map.points)) {
    if (name === 'player_start') {
      markers.push({ x: pt.x, y: pt.y, kind: 'hq' });
    } else if (name === 'enemy_rally') {
      markers.push({ x: pt.x, y: pt.y, kind: 'rally' });
    } else if (name.startsWith('enemy_')) {
      markers.push({ x: pt.x, y: pt.y, kind: 'enemy' });
    } else if (name.startsWith('outpost_')) {
      markers.push({ x: pt.x, y: pt.y, kind: 'outpost' });
    } else if (name.startsWith('ruin_')) {
      markers.push({ x: pt.x, y: pt.y, kind: 'ruin' });
    }
  }

  return {
    width,
    height,
    heights,
    ramps,
    surfaces,
    markers,
  };
}

export function countEquippedCorps(groups: readonly HubDoctrineGroupView[]): {
  readonly aero: number;
  readonly combat: number;
  readonly logistics: number;
} {
  let aero = 0;
  let combat = 0;
  let logistics = 0;
  for (const group of groups) {
    if (group.equippedId === null) continue;
    const name = localName(group.groupId);
    if (name.includes('aero')) aero += 1;
    else if (name.includes('combat')) combat += 1;
    else if (name.includes('logistics')) logistics += 1;
  }
  return { aero, combat, logistics };
}
