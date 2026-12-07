// Pure save-slot projection, sanitization, and fresh/sandbox campaign profile
// builders shared by main.tsx, hub-save-controller.ts, and hub-view-model.ts (ADR 0071).
import { localName, type ContentDb } from '../content/index';
import type { MetaCatalog } from '../content/meta';
import type { ContentId } from '../core/index';
import type { BackupRecord, SaveSlotInfo } from '../host/storage';
import {
  CREDITS_CURRENCY_KEY,
  PRACTICE_CURRENCY_KEY,
  RESEARCH_CURRENCY_KEY,
  createDefaultProfile,
  resolveDefaultProject,
  sanitizeProfile,
  startCampaign,
  type PlayerProfileV1,
} from '../meta/index';
import type { HubIncompatibleSaveWarning, HubReadOnlyReason } from '../ui/hub/index';

export interface HubSlotState {
  readonly activeSaveId: string | null;
  readonly saves: readonly SaveSlotInfo[];
  readonly corruptedSaveIds?: readonly string[] | undefined;
  readonly backupsBySaveId: Readonly<Record<string, readonly BackupRecord[]>>;
  readonly profile: PlayerProfileV1;
  readonly readOnlyReason: HubReadOnlyReason | null;
  readonly incompatibleSaveWarning?: HubIncompatibleSaveWarning | undefined;
  readonly needsPreMigrateBackup: boolean;
  readonly storageError: string | null;
}

export interface LoadedSaveSlot {
  readonly saveId: string;
  readonly profile: PlayerProfileV1;
  readonly readOnlyReason: HubReadOnlyReason | null;
  readonly warning: HubIncompatibleSaveWarning | undefined;
  readonly needsPreMigrateBackup: boolean;
  readonly backups: readonly BackupRecord[];
  readonly revision: number;
}

export type SaveSlotPreset = 'standard' | 'sandbox';

export function projectSaveSlots(
  saves: readonly SaveSlotInfo[],
  opts?: {
    readonly corruptedSaveIds?: readonly string[] | undefined;
    readonly activeSaveId?: string | null | undefined;
    readonly activeReadOnlyReason?: HubReadOnlyReason | null | undefined;
    readonly backupsBySaveId?: Readonly<Record<string, readonly BackupRecord[]>> | undefined;
  },
): {
  readonly saves: readonly SaveSlotInfo[];
  readonly corruptedSaveIds: readonly string[];
} {
  const corruptedSet = new Set<string>(opts?.corruptedSaveIds ?? []);
  for (const slot of saves) {
    if (slot.corrupted) {
      corruptedSet.add(slot.meta.saveId);
    }
  }
  if (
    opts?.activeReadOnlyReason === 'corrupted' &&
    opts.activeSaveId !== undefined &&
    opts.activeSaveId !== null
  ) {
    corruptedSet.add(opts.activeSaveId);
  }

  const seen = new Set<string>();
  const projected: SaveSlotInfo[] = saves.map((slot) => {
    seen.add(slot.meta.saveId);
    const corrupted = slot.corrupted || corruptedSet.has(slot.meta.saveId);
    return corrupted === slot.corrupted ? slot : { ...slot, corrupted };
  });

  for (const saveId of corruptedSet) {
    if (seen.has(saveId)) {
      continue;
    }
    const backups = opts?.backupsBySaveId?.[saveId] ?? [];
    projected.push({
      meta: {
        storageFormat: 1,
        saveId,
        displayName: saveId,
        revision: 0,
        createdAt: '',
        updatedAt: '',
        schemaVersion: 1,
        summary: {
          activeProjectId: null,
          conqueredCount: 0,
          matchesWon: 0,
          totalTicksPlayed: 0,
        },
      },
      backupCount: backups.length,
      corrupted: true,
    });
  }

  return {
    saves: projected,
    corruptedSaveIds: [...corruptedSet].sort(),
  };
}

export function createFreshSlotProfile(metaCatalog: MetaCatalog, nowIso: string): PlayerProfileV1 {
  const initialProject = resolveDefaultProject(metaCatalog);
  const onboardingId = initialProject?.mails.onboarding;
  const starterMailId =
    onboardingId !== undefined ? metaCatalog.mails.byId(onboardingId)?.id : undefined;
  return createDefaultProfile({
    ...(initialProject !== undefined ? { initialProjectId: initialProject.id } : {}),
    ...(starterMailId !== undefined ? { starterMailId } : {}),
    nowIso,
  });
}

export function createSandboxSlotProfile(
  metaCatalog: MetaCatalog,
  nowIso: string,
): PlayerProfileV1 {
  const base = createFreshSlotProfile(metaCatalog, nowIso);
  const simUnlocks = [...new Set(metaCatalog.foundryNodes.list.map((n) => n.unlockId))].sort(
    (a, b) => (a < b ? -1 : a > b ? 1 : 0),
  );
  const metaUnlocks = [
    ...new Set(
      metaCatalog.modifierPacks.list
        .filter((p) => p.kind === 'doctrine' && (p.unlockCostPractice ?? 0) > 0)
        .map((p) => p.id),
    ),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const sandboxBase: PlayerProfileV1 = {
    ...base,
    permanent: {
      ...base.permanent,
      simUnlocks,
      metaUnlocks,
      currencies: {
        [CREDITS_CURRENCY_KEY]: 2000,
        [RESEARCH_CURRENCY_KEY]: 500,
        [PRACTICE_CURRENCY_KEY]: 500,
      },
    },
  };

  const starBelt =
    metaCatalog.projects.list.find((p) => localName(p.id) === 'project_star_belt') ??
    resolveDefaultProject(metaCatalog);
  if (starBelt === undefined) return sandboxBase;

  const onboardingMailId = metaCatalog.mails.byId(starBelt.mails.onboarding)?.id;
  const alreadyHasOnboardingMail =
    onboardingMailId !== undefined &&
    sandboxBase.permanent.mailInbox.some((m) => m.mailId === onboardingMailId);
  const started = startCampaign(sandboxBase, metaCatalog, {
    projectId: starBelt.id,
    campaignId: `sandbox_${Date.now()}`,
    seed: 1,
    startedAt: nowIso,
    ...(onboardingMailId !== undefined && !alreadyHasOnboardingMail ? { onboardingMailId } : {}),
  });
  if (started.activeCampaign === null) return started;
  const conqueredSectors = starBelt.sectors.slice(0, -1).map((s) => s.scenarioId);
  return {
    ...started,
    activeCampaign: { ...started.activeCampaign, conqueredSectors },
  };
}

export function startProjectCampaign(
  profile: PlayerProfileV1,
  metaCatalog: MetaCatalog,
  projectId: ContentId,
  nowIso: string,
  seed: number,
): PlayerProfileV1 {
  const project = metaCatalog.projects.byId(projectId);
  if (project === undefined) return profile;
  const onboardingMailId = metaCatalog.mails.byId(project.mails.onboarding)?.id;
  return startCampaign(profile, metaCatalog, {
    projectId: project.id,
    campaignId: `campaign_${Date.now()}`,
    seed,
    startedAt: nowIso,
    ...(onboardingMailId !== undefined ? { onboardingMailId } : {}),
  });
}

export function startDefaultCampaign(
  profile: PlayerProfileV1,
  metaCatalog: MetaCatalog,
  nowIso: string,
  seed: number,
): PlayerProfileV1 {
  const project = resolveDefaultProject(metaCatalog);
  if (project === undefined) return profile;
  return startProjectCampaign(profile, metaCatalog, project.id, nowIso, seed);
}

export function sanitizeLoadedSlot(
  saveId: string,
  rawProfile: unknown,
  corrupted: boolean,
  backups: readonly BackupRecord[],
  simDb: ContentDb,
  metaCatalog: MetaCatalog,
  revision = 0,
  metaSchemaVersion?: number,
): LoadedSaveSlot {
  const mk = (
    profile: PlayerProfileV1,
    readOnlyReason: HubReadOnlyReason | null,
    warning: HubIncompatibleSaveWarning | undefined,
    needsPreMigrateBackup: boolean,
  ): LoadedSaveSlot => ({
    saveId,
    profile,
    readOnlyReason,
    warning,
    needsPreMigrateBackup,
    backups,
    revision,
  });

  if (corrupted) return mk(createDefaultProfile(), 'corrupted', undefined, false);
  const res = sanitizeProfile(rawProfile, simDb, metaCatalog);
  if (res.incompatibleFutureVersion !== undefined) {
    return mk(
      res.profile,
      'future_version',
      { saveId, version: res.incompatibleFutureVersion },
      false,
    );
  }
  if (metaSchemaVersion !== undefined && metaSchemaVersion > 1) {
    return mk(
      createDefaultProfile(),
      'future_version',
      { saveId, version: metaSchemaVersion },
      false,
    );
  }
  if (res.corrupted === true) return mk(res.profile, 'corrupted', undefined, false);
  return mk(res.profile, null, undefined, res.sanitizedDroppedIds);
}
