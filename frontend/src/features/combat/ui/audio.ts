// Combat audio contribution (ADR 0062, ADR 0085): maps self-contained
// CombatShot, CombatImpacted, and CombatDied events via ContentDb audio hints.
import type { AudioContributionDef, AudioCueId } from '../../../client/audio-contributions';
import type { ContentDb } from '../../../content/index';
import { MILLI, readChannel, type Snapshot } from '../../../core/index';
import { StructuresChannel } from '../../construction/protocol';
import { DenseUnitsChannel } from '../../units/protocol';
import type { WeaponFireSound } from '../content';
import {
  CombatDied,
  CombatImpacted,
  CombatShot,
  DELIVERY_BALLISTIC,
  DELIVERY_HOMING,
  DELIVERY_INSTANT,
  DOMAIN_AIR,
  STATUS_SLOW,
  type DiedPayload,
  type ImpactPayload,
  type ShotPayload,
} from '../protocol';

function cueForFireSound(fire: WeaponFireSound): AudioCueId {
  switch (fire) {
    case 'heavy':
      return 'weapon.heavy.fire';
    case 'drone':
      return 'weapon.drone.fire';
    case 'bio':
      return 'weapon.bio.fire';
    case 'cryo':
      return 'weapon.cryo.fire';
    case 'missile':
      return 'weapon.missile.fire';
    case 'mortar':
      return 'weapon.mortar.fire';
    case 'kinetic':
      return 'weapon.kinetic.fire';
  }
}

function fallbackFireCue(p: ShotPayload): AudioCueId {
  if (p.delivery === DELIVERY_BALLISTIC) return 'weapon.mortar.fire';
  if (p.delivery === DELIVERY_HOMING) return 'weapon.missile.fire';
  if (p.statusKind === STATUS_SLOW) return 'weapon.cryo.fire';
  if (p.srcAir === true) return 'weapon.drone.fire';
  return 'weapon.kinetic.fire';
}

function buildHandleFireCueMap(
  db: ContentDb,
  snapshot: Parameters<typeof readChannel>[0],
): Map<number, AudioCueId> {
  const map = new Map<number, AudioCueId>();
  const structures = readChannel(snapshot, StructuresChannel);
  if (structures !== null) {
    for (let i = 0; i < structures.handles.length; i++) {
      const handle = structures.handles[i];
      const kindIdx = structures.kind[i];
      if (handle === undefined || kindIdx === undefined) continue;
      const fire = db.structures.byIndex(kindIdx)?.weapon?.audio.fire;
      if (fire !== undefined) {
        map.set(handle, cueForFireSound(fire));
      }
    }
  }
  const units = readChannel(snapshot, DenseUnitsChannel);
  if (units !== null) {
    for (let i = 0; i < units.handles.length; i++) {
      const handle = units.handles[i];
      const kindIdx = units.kind[i];
      if (handle === undefined || kindIdx === undefined) continue;
      const fire = db.units.byIndex(kindIdx)?.weapon?.audio.fire;
      if (fire !== undefined) {
        map.set(handle, cueForFireSound(fire));
      }
    }
  }
  return map;
}

// Creates the combat client audio contribution mapping shots, impacts, and entity deaths.
export function createCombatAudioContribution(db: ContentDb): AudioContributionDef {
  let prevSnapshot: Snapshot | null = null;
  return {
    id: 'frontline_td:combat.audio',
    order: 10,
    reset() {
      prevSnapshot = null;
    },
    onTick(ctx) {
      let handleFireCues: Map<number, AudioCueId> | null = null;
      let prevFireCues: Map<number, AudioCueId> | null = null;
      for (const ev of ctx.events) {
        if (ev.type === CombatShot.type) {
          const p = ev.payload as ShotPayload;
          handleFireCues ??= buildHandleFireCueMap(db, ctx.snapshot);
          let cue = handleFireCues.get(p.from);
          if (cue === undefined && prevSnapshot !== null) {
            prevFireCues ??= buildHandleFireCueMap(db, prevSnapshot);
            cue = prevFireCues.get(p.from);
          }
          ctx.emitWorld(cue ?? fallbackFireCue(p), p.x0, p.y0);
          if (
            (p.delivery ?? DELIVERY_INSTANT) === DELIVERY_INSTANT &&
            !ctx.isPointVisible(p.x0, p.y0) &&
            ctx.isPointVisible(p.x1, p.y1)
          ) {
            ctx.emitWorld('impact.kinetic', p.x1, p.y1);
          }
        } else if (ev.type === CombatImpacted.type) {
          const p = ev.payload as ImpactPayload;
          const cue: AudioCueId =
            p.delivery === DELIVERY_BALLISTIC || (p.aoeRadius ?? 0) > 0
              ? 'impact.explosive'
              : 'impact.kinetic';
          ctx.emitWorld(cue, p.x, p.y);
        } else if (ev.type === CombatDied.type) {
          const p = ev.payload as DiedPayload;
          const cue: AudioCueId = p.isStructure
            ? 'entity.structure_collapse'
            : p.domain === DOMAIN_AIR || p.maxHp >= 100 * MILLI
              ? 'entity.heavy_destroy'
              : 'entity.unit_destroy';
          ctx.emitWorld(cue, p.x, p.y, { ownFaction: p.faction === ctx.observer });
        }
      }
      prevSnapshot = ctx.snapshot;
    },
  };
}
