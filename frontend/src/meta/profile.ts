import { parseContentId } from '../core/index';
import type { ContentId } from '../core/index';
import type { ContentDb } from '../content/index';
import type { MetaCatalog } from '../content/meta';
import type { MatchOutcome } from '../protocol/index';
import { validateEquippedDoctrines } from './rules';

const PROFILE_SCHEMA_VERSION = 1;
export const CREDITS_CURRENCY_KEY = 'credits';
export const RESEARCH_CURRENCY_KEY = 'research';
export const PRACTICE_CURRENCY_KEY = 'practice';
export const MAX_MAIL_INBOX = 30;
export const MAX_SECTOR_HISTORY = 16;

const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface ScenarioRecord {
  readonly attempts: number;
  readonly wins: number;
  readonly bestTicks: number | null;
  readonly lastPlayedAt: string | null;
}

export interface MailInstanceV1 {
  readonly instanceId: string;
  readonly mailId: ContentId;
  readonly params?: Readonly<Record<string, string | number>>;
  readonly receivedAt: string;
  readonly read: boolean;
}

export interface DirectiveOfferV1 {
  readonly scenarioId: ContentId;
  readonly choices: readonly ContentId[];
}

export interface SectorOutcomeV1 {
  readonly scenarioId: ContentId;
  readonly outcome: MatchOutcome;
  readonly tick: number;
  readonly playedAt: string;
}

export interface ActiveCampaignV1 {
  readonly campaignId: string;
  readonly projectId: ContentId;
  readonly seed: number;
  readonly startedAt: string;
  readonly conqueredSectors: readonly ContentId[];
  readonly activeDirectives: readonly ContentId[];
  readonly pendingOffer: DirectiveOfferV1 | null;
  readonly sectorHistory: readonly SectorOutcomeV1[];
}

export interface ProfileStatsV1 {
  readonly matchesPlayed: number;
  readonly matchesWon: number;
  readonly campaignsCompleted: number;
  readonly totalTicksPlayed: number;
}

export interface PermanentProfileV1 {
  readonly simUnlocks: readonly ContentId[];
  readonly metaUnlocks: readonly ContentId[];
  readonly currencies: Readonly<Record<string, number>>;
  readonly equippedDoctrines: readonly ContentId[];
  readonly records: Readonly<Record<ContentId, ScenarioRecord>>;
  readonly mailInbox: readonly MailInstanceV1[];
  readonly stats: ProfileStatsV1;
}

export interface PlayerProfileV1 {
  readonly schemaVersion: 1;
  readonly permanent: PermanentProfileV1;
  readonly activeCampaign: ActiveCampaignV1 | null;
}

export interface DefaultProfileOptions {
  readonly initialProjectId?: ContentId;
  readonly starterMailId?: ContentId;
  readonly nowIso?: string;
  readonly campaignId?: string;
  readonly seed?: number;
}

export interface SanitizeProfileResult {
  readonly profile: PlayerProfileV1;
  readonly incompatibleFutureVersion?: number;
  readonly corrupted?: boolean;
  readonly sanitizedDroppedIds: boolean;
}

export interface ProfileSaveSummary {
  readonly activeProjectId: string | null;
  readonly conqueredCount: number;
  readonly matchesWon: number;
  readonly totalTicksPlayed: number;
}

interface DropTracker {
  dropped: boolean;
}

export function normalizeSeed(seed: number): number {
  return Number.isFinite(seed) ? Math.trunc(seed) >>> 0 : 0;
}

function nextMailSequence(inbox: readonly MailInstanceV1[]): number {
  let maxSeq = 0;
  for (const entry of inbox) {
    const idx = entry.instanceId.lastIndexOf(':');
    const tail = idx >= 0 ? Number(entry.instanceId.slice(idx + 1)) : 0;
    if (Number.isInteger(tail) && tail > maxSeq) maxSeq = tail;
  }
  return maxSeq + 1;
}

export function appendMailInstance(
  inbox: readonly MailInstanceV1[],
  mailId: ContentId,
  receivedAt: string,
  params?: Readonly<Record<string, string | number>>,
): MailInstanceV1[] {
  const used = new Set(inbox.map((m) => m.instanceId));
  let seq = nextMailSequence(inbox);
  let instanceId = `${mailId}:${receivedAt}:${seq}`;
  while (used.has(instanceId)) {
    seq += 1;
    instanceId = `${mailId}:${receivedAt}:${seq}`;
  }
  const hasParams = params !== undefined && Object.keys(params).length > 0;
  const next = [
    ...inbox,
    { instanceId, mailId, ...(hasParams ? { params } : {}), receivedAt, read: false },
  ];
  return next.length > MAX_MAIL_INBOX ? next.slice(next.length - MAX_MAIL_INBOX) : next;
}

export function createDefaultProfile(opts?: DefaultProfileOptions): PlayerProfileV1 {
  const nowIso = opts?.nowIso ?? '';
  return {
    schemaVersion: PROFILE_SCHEMA_VERSION,
    permanent: {
      simUnlocks: [],
      metaUnlocks: [],
      currencies: {
        [CREDITS_CURRENCY_KEY]: 0,
        [RESEARCH_CURRENCY_KEY]: 0,
        [PRACTICE_CURRENCY_KEY]: 0,
      },
      equippedDoctrines: [],
      records: {},
      mailInbox: opts?.starterMailId ? appendMailInstance([], opts.starterMailId, nowIso) : [],
      stats: { matchesPlayed: 0, matchesWon: 0, campaignsCompleted: 0, totalTicksPlayed: 0 },
    },
    activeCampaign: opts?.initialProjectId
      ? {
          campaignId: opts.campaignId ?? 'campaign_1',
          projectId: opts.initialProjectId,
          seed: normalizeSeed(opts.seed ?? 1),
          startedAt: nowIso,
          conqueredSectors: [],
          activeDirectives: [],
          pendingOffer: null,
          sectorHistory: [],
        }
      : null,
  };
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const toNonNegInt = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : fallback;

const isSafeKey = (key: string): boolean =>
  !FORBIDDEN_RECORD_KEYS.has(key) && key.trim().length > 0 && key.length <= 64;

function collectValidUnlockSets(
  simDb: ContentDb,
  metaCatalog: MetaCatalog,
): { readonly sim: Set<string>; readonly meta: Set<string> } {
  const sim = new Set<string>([
    ...simDb.structures.list.flatMap((s) => (s.requiresUnlock ? [s.requiresUnlock] : [])),
    ...simDb.units.list.flatMap((u) => (u.requiresUnlock ? [u.requiresUnlock] : [])),
  ]);
  const meta = new Set<string>([
    ...metaCatalog.modifierPacks.list.map((p) => p.id),
    ...metaCatalog.projects.list.map((p) => p.id),
    ...metaCatalog.scenarios.list.map((s) => s.id),
  ]);
  return { sim, meta };
}

function collectValidatedIds(
  raw: unknown,
  isValid: (id: string) => boolean,
  tracker: DropTracker,
  sortOutput = false,
): ContentId[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<ContentId>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    if (parseContentId(item) === null || !isValid(item)) {
      tracker.dropped = true;
      continue;
    }
    unique.add(item as ContentId);
  }
  const arr = [...unique];
  return sortOutput ? arr.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) : arr;
}

function sanitizeCurrencies(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {
    [CREDITS_CURRENCY_KEY]: 0,
    [RESEARCH_CURRENCY_KEY]: 0,
    [PRACTICE_CURRENCY_KEY]: 0,
  };
  if (!isPlainObject(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (isSafeKey(key)) out[key] = toNonNegInt(value, 0);
  }
  return out;
}

function sanitizeRecords(
  raw: unknown,
  metaCatalog: MetaCatalog,
  tracker: DropTracker,
): Record<ContentId, ScenarioRecord> {
  const out: Record<ContentId, ScenarioRecord> = {};
  if (!isPlainObject(raw)) return out;
  for (const [scenarioId, entry] of Object.entries(raw)) {
    if (FORBIDDEN_RECORD_KEYS.has(scenarioId)) continue;
    if (metaCatalog.scenarios.byId(scenarioId) === undefined) {
      tracker.dropped = true;
      continue;
    }
    if (!isPlainObject(entry)) continue;
    const wins = toNonNegInt(entry['wins'], 0);
    const rawBest = entry['bestTicks'];
    out[scenarioId as ContentId] = {
      attempts: Math.max(wins, toNonNegInt(entry['attempts'], 0)),
      wins,
      bestTicks:
        wins > 0 && typeof rawBest === 'number' && Number.isFinite(rawBest) && rawBest >= 0
          ? Math.trunc(rawBest)
          : null,
      lastPlayedAt: typeof entry['lastPlayedAt'] === 'string' ? entry['lastPlayedAt'] : null,
    };
  }
  return out;
}

function sanitizeMailInbox(
  raw: unknown,
  metaCatalog: MetaCatalog,
  tracker: DropTracker,
): MailInstanceV1[] {
  if (!Array.isArray(raw)) return [];
  const out: MailInstanceV1[] = [];
  const seenIds = new Set<string>();
  for (const entry of raw) {
    if (!isPlainObject(entry) || typeof entry['mailId'] !== 'string') continue;
    if (metaCatalog.mails.byId(entry['mailId']) === undefined) {
      tracker.dropped = true;
      continue;
    }
    const instanceId = entry['instanceId'];
    if (typeof instanceId !== 'string' || instanceId.trim().length === 0 || seenIds.has(instanceId))
      continue;
    seenIds.add(instanceId);
    const rawParams = entry['params'];
    const params: Record<string, string | number> = {};
    if (isPlainObject(rawParams)) {
      for (const [k, v] of Object.entries(rawParams)) {
        if (
          isSafeKey(k) &&
          (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)))
        ) {
          params[k] = v;
        }
      }
    }
    out.push({
      instanceId,
      mailId: entry['mailId'] as ContentId,
      ...(Object.keys(params).length > 0 ? { params } : {}),
      receivedAt: typeof entry['receivedAt'] === 'string' ? entry['receivedAt'] : '',
      read: entry['read'] === true,
    });
  }
  return out.length > MAX_MAIL_INBOX ? out.slice(out.length - MAX_MAIL_INBOX) : out;
}

function sanitizeActiveCampaign(
  raw: unknown,
  metaCatalog: MetaCatalog,
  tracker: DropTracker,
): ActiveCampaignV1 | null {
  if (!isPlainObject(raw) || typeof raw['projectId'] !== 'string') return null;
  const project = metaCatalog.projects.byId(raw['projectId']);
  if (project === undefined) {
    tracker.dropped = true;
    return null;
  }

  const sectorIds = new Set<string>(project.sectors.map((s) => s.scenarioId));
  const isDirective = (id: string): boolean =>
    metaCatalog.modifierPacks.byId(id)?.kind === 'directive';
  const conqueredSectors = collectValidatedIds(
    raw['conqueredSectors'],
    (id) => sectorIds.has(id),
    tracker,
  );
  const activeDirectives = collectValidatedIds(raw['activeDirectives'], isDirective, tracker);
  const activeSet = new Set<ContentId>(activeDirectives);

  let pendingOffer: DirectiveOfferV1 | null = null;
  const rawOffer = raw['pendingOffer'];
  if (isPlainObject(rawOffer) && typeof rawOffer['scenarioId'] === 'string') {
    if (!sectorIds.has(rawOffer['scenarioId'])) {
      tracker.dropped = true;
    } else {
      const choices = collectValidatedIds(rawOffer['choices'], isDirective, tracker).filter(
        (id) => !activeSet.has(id),
      );
      if (choices.length > 0)
        pendingOffer = { scenarioId: rawOffer['scenarioId'] as ContentId, choices };
    }
  }

  const sectorHistory: SectorOutcomeV1[] = [];
  if (Array.isArray(raw['sectorHistory'])) {
    for (const item of raw['sectorHistory']) {
      if (!isPlainObject(item) || typeof item['scenarioId'] !== 'string') continue;
      if (metaCatalog.scenarios.byId(item['scenarioId']) === undefined) {
        tracker.dropped = true;
        continue;
      }
      const o = item['outcome'];
      if (o !== 'victory' && o !== 'defeat' && o !== 'draw') continue;
      sectorHistory.push({
        scenarioId: item['scenarioId'] as ContentId,
        outcome: o,
        tick: toNonNegInt(item['tick'], 0),
        playedAt: typeof item['playedAt'] === 'string' ? item['playedAt'] : '',
      });
    }
  }

  const cid = raw['campaignId'];
  return {
    campaignId: typeof cid === 'string' && cid.length > 0 ? cid : 'campaign_1',
    projectId: project.id,
    seed: normalizeSeed(typeof raw['seed'] === 'number' ? raw['seed'] : 1),
    startedAt: typeof raw['startedAt'] === 'string' ? raw['startedAt'] : '',
    conqueredSectors,
    activeDirectives,
    pendingOffer,
    sectorHistory:
      sectorHistory.length > MAX_SECTOR_HISTORY
        ? sectorHistory.slice(sectorHistory.length - MAX_SECTOR_HISTORY)
        : sectorHistory,
  };
}

function inspectSchemaVersion(
  rawVersion: unknown,
): { readonly kind: 'v1' | 'corrupted' } | { readonly kind: 'future'; readonly version: number } {
  if (rawVersion === PROFILE_SCHEMA_VERSION) return { kind: 'v1' };
  const parsed =
    typeof rawVersion === 'number'
      ? rawVersion
      : typeof rawVersion === 'string' && /^\d+(\.\d+)?$/.test(rawVersion.trim())
        ? Number(rawVersion.trim())
        : Number.NaN;
  return Number.isFinite(parsed) && parsed > PROFILE_SCHEMA_VERSION
    ? { kind: 'future', version: parsed }
    : { kind: 'corrupted' };
}

export function sanitizeProfile(
  raw: unknown,
  simDb: ContentDb,
  metaCatalog: MetaCatalog,
): SanitizeProfileResult {
  if (!isPlainObject(raw)) {
    return { profile: createDefaultProfile(), corrupted: true, sanitizedDroppedIds: false };
  }
  const versionCheck = inspectSchemaVersion(raw['schemaVersion']);
  if (versionCheck.kind === 'future') {
    return {
      profile: createDefaultProfile(),
      incompatibleFutureVersion: versionCheck.version,
      sanitizedDroppedIds: false,
    };
  }
  if (versionCheck.kind === 'corrupted') {
    return { profile: createDefaultProfile(), corrupted: true, sanitizedDroppedIds: false };
  }

  if (!isPlainObject(raw['permanent'])) {
    return { profile: createDefaultProfile(), corrupted: true, sanitizedDroppedIds: false };
  }
  const rawPerm = raw['permanent'];
  const rawStats = isPlainObject(rawPerm['stats']) ? rawPerm['stats'] : {};
  const tracker: DropTracker = { dropped: false };
  const unlockSets = collectValidUnlockSets(simDb, metaCatalog);
  const matchesWon = toNonNegInt(rawStats['matchesWon'], 0);
  const metaUnlocks = collectValidatedIds(
    rawPerm['metaUnlocks'],
    (id) => unlockSets.meta.has(id),
    tracker,
    true,
  );
  const metaUnlockSet = new Set<ContentId>(metaUnlocks);
  const doctrineCandidates = collectValidatedIds(
    rawPerm['equippedDoctrines'],
    (id) => {
      const pack = metaCatalog.modifierPacks.byId(id);
      if (pack?.kind !== 'doctrine') return false;
      const unlockCost = pack.unlockCostPractice ?? 0;
      return unlockCost <= 0 || metaUnlockSet.has(pack.id);
    },
    tracker,
  );

  return {
    profile: {
      schemaVersion: PROFILE_SCHEMA_VERSION,
      permanent: {
        simUnlocks: collectValidatedIds(
          rawPerm['simUnlocks'],
          (id) => unlockSets.sim.has(id),
          tracker,
          true,
        ),
        metaUnlocks,
        currencies: sanitizeCurrencies(rawPerm['currencies']),
        equippedDoctrines: validateEquippedDoctrines(doctrineCandidates, metaCatalog, metaUnlocks),
        records: sanitizeRecords(rawPerm['records'], metaCatalog, tracker),
        mailInbox: sanitizeMailInbox(rawPerm['mailInbox'], metaCatalog, tracker),
        stats: {
          matchesPlayed: Math.max(matchesWon, toNonNegInt(rawStats['matchesPlayed'], 0)),
          matchesWon,
          campaignsCompleted: toNonNegInt(rawStats['campaignsCompleted'], 0),
          totalTicksPlayed: toNonNegInt(rawStats['totalTicksPlayed'], 0),
        },
      },
      activeCampaign: sanitizeActiveCampaign(raw['activeCampaign'], metaCatalog, tracker),
    },
    sanitizedDroppedIds: tracker.dropped,
  };
}

export function buildSaveSummary(profile: PlayerProfileV1): ProfileSaveSummary {
  return {
    activeProjectId: profile.activeCampaign?.projectId ?? null,
    conqueredCount: profile.activeCampaign?.conqueredSectors.length ?? 0,
    matchesWon: profile.permanent.stats.matchesWon,
    totalTicksPlayed: profile.permanent.stats.totalTicksPlayed,
  };
}
