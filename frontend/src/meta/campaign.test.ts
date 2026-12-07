import { describe, expect, it } from 'vitest';
import { loadContent } from '../content/index';
import { loadMetaCatalog } from '../content/meta';
import { toFactionId } from '../core/index';
import type { MatchSummary } from '../protocol/index';
import { settleMatch, startCampaign } from './campaign';
import { createDefaultProfile } from './profile';

function makeSummary(winner: number, tick: number): MatchSummary {
  const f = {
    unitsAlive: 0,
    structuresAlive: 0,
    wavesLaunched: 0,
    capturesCompleted: 0,
    constructionsCompleted: 0,
    roadSegmentsCompleted: 0,
    lowestCoreHpBp: 0,
    powerOutEntityTicks: 0,
    interceptedCycles: 0,
    peakUnitsAlive: 0,
    stock: {},
    lossesByTag: {},
    capturesByTag: {},
  };
  return {
    ended: true,
    winner,
    tick: tick as MatchSummary['tick'],
    factions: [
      { ...f, faction: toFactionId(1), unitsAlive: 5, structuresAlive: 1, lowestCoreHpBp: 9000 },
      { ...f, faction: toFactionId(2), wavesLaunched: 2 },
    ],
  };
}

describe('meta/campaign settleMatch replay mails', () => {
  it('suppresses sectorFailed and sectorDraw audit mails when replaying an already-conquered sector', () => {
    const simDb = loadContent();
    const meta = loadMetaCatalog(simDb);
    const project = meta.projects.list.find(
      (p) => p.sectors.some((s) => s.isStart) && p.sectors.some((s) => !s.isStart),
    );
    if (project === undefined) {
      throw new Error('multi-sector project with locked sector missing');
    }
    const startSector = project.sectors.find((s) => s.isStart);
    const lockedSector = project.sectors.find((s) => !s.isStart);
    if (startSector === undefined || lockedSector === undefined) {
      throw new Error('project sectors missing');
    }

    let profile = startCampaign(createDefaultProfile(), meta, {
      projectId: project.id,
      campaignId: 'replay_mail_test',
      seed: 7,
      startedAt: 't0',
    });

    // Losing/drawing a locked sector must not emit audit failure mail.
    const lockedCount = profile.permanent.mailInbox.length;
    profile = settleMatch(profile, meta, {
      scenarioId: lockedSector.scenarioId,
      summary: makeSummary(2, 100),
      nowIso: 't1',
      offerSeed: 1,
    }).profile;
    expect(profile.permanent.mailInbox).toHaveLength(lockedCount);

    // First-time defeat/draw on an unlocked unconquered sector still emits failure/draw mail.
    profile = settleMatch(profile, meta, {
      scenarioId: startSector.scenarioId,
      summary: makeSummary(2, 120),
      nowIso: 't2',
      offerSeed: 2,
    }).profile;
    expect(profile.permanent.mailInbox.at(-1)?.mailId).toBe(project.mails.sectorFailed);

    profile = settleMatch(profile, meta, {
      scenarioId: startSector.scenarioId,
      summary: makeSummary(-1, 130),
      nowIso: 't3',
      offerSeed: 3,
    }).profile;
    expect(profile.permanent.mailInbox.at(-1)?.mailId).toBe(project.mails.sectorDraw);

    // Conquer the start sector.
    profile = settleMatch(profile, meta, {
      scenarioId: startSector.scenarioId,
      summary: makeSummary(1, 180),
      nowIso: 't4',
      offerSeed: 4,
    }).profile;
    expect(profile.activeCampaign?.conqueredSectors).toContain(startSector.scenarioId);
    const inboxAfterConquer = profile.permanent.mailInbox.length;

    // Replaying the conquered sector and losing must NOT emit sectorFailed mail.
    const replayDefeat = settleMatch(profile, meta, {
      scenarioId: startSector.scenarioId,
      summary: makeSummary(2, 200),
      nowIso: 't5',
      offerSeed: 5,
    });
    profile = replayDefeat.profile;
    expect(replayDefeat.outcome).toBe('defeat');
    expect(profile.permanent.mailInbox).toHaveLength(inboxAfterConquer);

    // Replaying the conquered sector and drawing must NOT emit sectorDraw mail.
    const replayDraw = settleMatch(profile, meta, {
      scenarioId: startSector.scenarioId,
      summary: makeSummary(-1, 210),
      nowIso: 't6',
      offerSeed: 6,
    });
    profile = replayDraw.profile;
    expect(replayDraw.outcome).toBe('draw');
    expect(profile.permanent.mailInbox).toHaveLength(inboxAfterConquer);
  });
});
