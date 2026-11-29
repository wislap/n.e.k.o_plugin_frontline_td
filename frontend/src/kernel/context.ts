import {
  addComponent as bitecsAddComponent,
  addEntity,
  hasComponent,
  Not,
  query as bitecsQuery,
  removeComponent as bitecsRemoveComponent,
  removeEntity,
} from 'bitecs';
import type {
  CommandRejectedPayload,
  EntityHandle,
  EntityId,
  EventDef,
  FactionId,
  FactionModifierInput,
  FactionRelation,
  IntentDef,
  RngState,
  Serializable,
} from '../core/index';
import { COMMAND_REJECTED, matchesSubjectTags, packHandle } from '../core/index';
import type {
  ComponentRef,
  ComponentWriter,
  FieldArray,
  FieldMap,
  ReadonlyNumberArray,
} from './components';
import { Faction, SubjectTags } from './contracts';
import type { SimInternals, StatBucket } from './internals';
import {
  canonicalizeModifierEntries,
  canonicalizeTags,
  canonicalizeUnlocks,
  ensureComponent,
  ensureLayer,
  isAlive,
  isValid,
  layerArray,
  layerKey,
  rebuildActiveDomainStatMask,
  relationOf,
  resolve,
} from './internals';
import type { GridLayerRef, GridLayerWriter } from './layers';
import { allModifierSources, evaluateStat, statSources } from './stats';
import type { ModifierSource, StatRef } from './stats';
import { queueDespawn, queueSpawn } from './structural';
import type {
  FieldValues,
  ModifierDomainWriter,
  ReadView,
  SpawnInit,
  SystemContext,
  UnlockDomainWriter,
  WriteView,
} from './types';

function assertRunning(i: SimInternals): {
  systemId: string;
  phase: number;
  allowedReads: Set<string>;
  allowedEmits: Set<string>;
} {
  const state = i.runState;
  if (state === null) {
    throw new Error('this operation is only available while a system is running');
  }
  return state;
}

export function emitChannel(
  i: SimInternals,
  type: string,
  kind: 'event' | 'intent',
  payload: Serializable,
): void {
  let channel = i.channels.get(type);
  if (channel === undefined) {
    channel = { kind, seq: 0, entries: [], cursors: {}, readers: [] };
    i.channels.set(type, channel);
  }
  const phase = i.runState?.phase ?? -1;
  channel.seq += 1;
  channel.entries.push({ seq: channel.seq, tick: i.tick, phase, payload });
  if (kind === 'event') {
    i.tickEvents.push({ type, tick: i.tick, payload });
  }
}

function readChannel(i: SimInternals, type: string): Serializable[] {
  const state = assertRunning(i);
  if (!state.allowedReads.has(type)) {
    throw new Error(
      `system '${state.systemId}' reads channel '${type}' without declaring it in 'reads'`,
    );
  }
  const channel = i.channels.get(type);
  if (channel === undefined) {
    return [];
  }
  const cursor = channel.cursors[state.systemId] ?? 0;
  const visible = channel.entries.filter(
    (entry) => entry.seq > cursor && (entry.tick < i.tick || entry.phase < state.phase),
  );
  const last = visible[visible.length - 1];
  if (last !== undefined) {
    channel.cursors[state.systemId] = last.seq;
  }
  return visible.map((entry) => entry.payload);
}

function requireIssuedWriter(i: SimInternals, writer: ComponentWriter): void {
  if (!i.issuedWriters.has(writer)) {
    throw new Error(`writer for '${writer.ref.id}' was not issued by claimWriter`);
  }
}

function requireIssuedLayerWriter(i: SimInternals, writer: GridLayerWriter): void {
  if (!i.issuedLayerWriters.has(writer)) {
    throw new Error(`layer writer for '${writer.layer.id}' was not issued by claimLayerWriter`);
  }
}

function requireNotOnStart(i: SimInternals, op: string): void {
  if (i.inOnStart) {
    throw new Error(`ctx.${op} is not available inside an onStart hook`);
  }
}

// Inspector callbacks are read-only: every mutating context method throws.
function requireNotInspector(i: SimInternals, op: string): void {
  if (i.inInspector) {
    throw new Error(`ctx.${op} is not available inside an inspector callback`);
  }
}

function requireIssuedModifierDomain(i: SimInternals, writer: ModifierDomainWriter): void {
  if (!i.issuedModifierDomains.has(writer)) {
    throw new Error(
      `modifier domain writer for '${writer.id}' was not issued by claimModifierDomain`,
    );
  }
}

function requireIssuedUnlockDomain(i: SimInternals, writer: UnlockDomainWriter): void {
  if (!i.issuedUnlockDomains.has(writer)) {
    throw new Error(`unlock domain writer for '${writer.id}' was not issued by claimUnlockDomain`);
  }
}

function requireKnownFaction(i: SimInternals, faction: FactionId): void {
  if (!i.factionList.includes(faction)) {
    throw new Error(`unknown faction ${faction}`);
  }
}

const EMPTY_NUMBERS: readonly number[] = [];
const scratchMultBp: number[] = [];
const STAT_BASIS_POINTS_ONE = 10000;

function clampSafeInt(value: number): number {
  if (value > Number.MAX_SAFE_INTEGER) {
    return Number.MAX_SAFE_INTEGER;
  }
  if (value < -Number.MAX_SAFE_INTEGER) {
    return -Number.MAX_SAFE_INTEGER;
  }
  return value;
}

function computeStatBucket(
  i: SimInternals,
  faction: number,
  statId: string,
  subjectTags: readonly string[],
): StatBucket {
  let add = 0;
  let rateBp = 0;
  const multBp: number[] = [];
  for (const domainMap of i.modifierDomains.values()) {
    const entries = domainMap.get(faction);
    if (entries === undefined) {
      continue;
    }
    for (const entry of entries) {
      if (entry.stat !== statId) {
        continue;
      }
      if (!matchesSubjectTags(entry.tags, subjectTags)) {
        continue;
      }
      if (entry.op === 'add') {
        add += entry.value;
      } else if (entry.op === 'rate_bp') {
        rateBp += entry.value;
      } else {
        multBp.push(entry.value);
      }
    }
  }
  return { add, rateBp: clampSafeInt(rateBp), multBp };
}

function getStatBucket(
  i: SimInternals,
  faction: number,
  stat: StatRef,
  rawId: number,
  subjectTags: readonly string[],
): StatBucket {
  if (faction >>> 0 >= 65536) {
    return computeStatBucket(i, faction, stat.id, subjectTags);
  }
  const tagSetId = rawId >= 0 && rawId < i.tagSets.length ? rawId : 0;
  const key = (stat.index * 65536 + tagSetId) * 65536 + faction;
  const cached = i.statBucketCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const bucket = computeStatBucket(i, faction, stat.id, subjectTags);
  i.statBucketCache.set(key, bucket);
  return bucket;
}

export function createContext(i: SimInternals): SystemContext {
  function read<F extends FieldMap>(ref: ComponentRef<F>): ReadView<F>;
  function read<P extends Serializable>(def: EventDef<P> | IntentDef<P>): P[];
  function read(arg: ComponentRef | EventDef<never> | IntentDef<never>): unknown {
    requireNotOnStart(i, 'read');
    const candidate = arg as { kind?: string; type?: string };
    if (candidate.kind === 'event' || candidate.kind === 'intent') {
      requireNotInspector(i, 'read');
      return readChannel(i, candidate.type ?? '');
    }
    const ref = arg as ComponentRef;
    const storage = ensureComponent(i, ref);
    return storage.fields;
  }

  const ctx: SystemContext = {
    get tick() {
      return i.tick as SystemContext['tick'];
    },

    read,

    write<F extends FieldMap>(writer: ComponentWriter<F>): WriteView<F> {
      requireNotInspector(i, 'write');
      requireIssuedWriter(i, writer);
      const storage = ensureComponent(i, writer.ref);
      return storage.fields as unknown as WriteView<F>;
    },

    has<F extends FieldMap>(ref: ComponentRef<F>, id: EntityId): boolean {
      ensureComponent(i, ref);
      return hasComponent(i.world, id, ref);
    },

    resolve(handle: EntityHandle): EntityId | null {
      return resolve(i, handle);
    },

    handleOf(id: EntityId): EntityHandle | null {
      if (!isAlive(i, id)) {
        return null;
      }
      return packHandle(id, i.generations[id] ?? 0);
    },

    isValid(handle: EntityHandle): boolean {
      return isValid(i, handle);
    },

    spawn(init: SpawnInit): EntityHandle {
      requireNotInspector(i, 'spawn');
      return queueSpawn(i, init, () => addEntity(i.world));
    },

    despawn(handle: EntityHandle): void {
      requireNotInspector(i, 'despawn');
      queueDespawn(i, handle);
    },

    addComponent<F extends FieldMap>(
      writer: ComponentWriter<F>,
      handle: EntityHandle,
      values?: Partial<FieldValues<F>>,
    ): void {
      requireNotInspector(i, 'addComponent');
      requireIssuedWriter(i, writer);
      i.structural.push({ kind: 'add', writer, handle, values });
    },

    removeComponent<F extends FieldMap>(writer: ComponentWriter<F>, handle: EntityHandle): void {
      requireNotInspector(i, 'removeComponent');
      requireIssuedWriter(i, writer);
      i.structural.push({ kind: 'remove', writer, handle });
    },

    query(
      include: readonly ComponentRef[],
      exclude: readonly ComponentRef[] = [],
    ): Readonly<Uint32Array> {
      if (include.length === 0) {
        throw new Error('kernel queries require at least one positive component');
      }
      const key =
        include
          .map((ref) => ref.id)
          .sort()
          .join(',') +
        '!' +
        exclude
          .map((ref) => ref.id)
          .sort()
          .join(',');
      const cached = i.queryCache.get(key);
      if (cached !== undefined) {
        return cached;
      }
      for (const ref of [...include, ...exclude]) {
        ensureComponent(i, ref);
      }
      const terms = [...include, ...exclude.map((ref) => Not(ref))];
      const result = bitecsQuery(i.world, terms);
      const ids = new Uint32Array(result.length);
      for (let index = 0; index < result.length; index++) {
        ids[index] = result[index] ?? 0;
      }
      ids.sort();
      i.queryCache.set(key, ids);
      return ids;
    },

    emit<P extends Serializable>(def: EventDef<P> | IntentDef<P>, payload: P): void {
      requireNotOnStart(i, 'emit');
      requireNotInspector(i, 'emit');
      const state = assertRunning(i);
      if (!state.allowedEmits.has(def.type) || i.emitDefs.get(def.type) !== def) {
        throw new Error(
          `system '${state.systemId}' emits channel '${def.type}' without declaring it in 'emits'`,
        );
      }
      emitChannel(i, def.type, def.kind, payload);
    },

    schedule(
      type: string,
      delayTicks: number,
      params: Serializable,
      handles: readonly EntityHandle[],
    ): void {
      requireNotOnStart(i, 'schedule');
      requireNotInspector(i, 'schedule');
      if (!i.effects.has(type)) {
        throw new Error(`no effect handler registered for '${type}'`);
      }
      if (!Number.isSafeInteger(delayTicks) || delayTicks < 1) {
        throw new RangeError(`schedule delayTicks must be an integer >= 1, got ${delayTicks}`);
      }
      const effect = i.effects.get(type);
      if (effect === undefined) {
        return;
      }
      i.scheduleSeq += 1;
      i.scheduled.push({
        dueTick: i.tick + delayTicks,
        phase: effect.phase,
        seq: i.scheduleSeq,
        type,
        params,
        handles: [...handles],
      });
      i.scheduled.sort((a, b) => a.dueTick - b.dueTick || a.phase - b.phase || a.seq - b.seq);
    },

    rng(id: string): RngState {
      const state = i.rngStreams.get(id);
      if (state === undefined) {
        throw new Error(`undeclared rng stream '${id}'`);
      }
      return state;
    },

    factions(): readonly FactionId[] {
      return i.factionList;
    },

    relation(a: FactionId, b: FactionId): FactionRelation {
      return relationOf(i, a, b);
    },

    isHostile(a: FactionId, b: FactionId): boolean {
      return relationOf(i, a, b) === 'hostile';
    },

    layer(ref: GridLayerRef, faction?: FactionId): ReadonlyNumberArray {
      return layerArray(i, ref, faction);
    },

    writeLayer(writer: GridLayerWriter, faction?: FactionId): FieldArray {
      requireIssuedLayerWriter(i, writer);
      const array = layerArray(i, writer.layer, faction);
      ensureLayer(i, writer.layer);
      i.changedLayers.add(layerKey(writer.layer, faction));
      return array;
    },

    reject(reason: string): void {
      requireNotOnStart(i, 'reject');
      requireNotInspector(i, 'reject');
      const issuer = i.commandIssuer;
      if (issuer === undefined) {
        throw new Error('ctx.reject is only available inside a command handler');
      }
      const payload: CommandRejectedPayload = {
        type: i.commandType ?? '',
        issuer,
        reason,
      };
      emitChannel(i, COMMAND_REJECTED.type, 'event', payload);
    },

    ownedBy(handle: EntityHandle, faction: FactionId): boolean {
      const id = resolve(i, handle);
      if (id === null) {
        return false;
      }
      if (!hasComponent(i.world, id, Faction)) {
        return false;
      }
      const storage = i.storages.get(Faction);
      if (storage === undefined) {
        return false;
      }
      return storage.fields['id']?.[id] === faction;
    },

    internTags(tags: readonly string[]): number {
      requireNotInspector(i, 'internTags');
      const canonical = canonicalizeTags(tags);
      if (canonical.length === 0) {
        return 0;
      }
      const key = canonical.join('\0');
      const existing = i.tagSetMap.get(key);
      if (existing !== undefined) {
        return existing;
      }
      const id = i.tagSets.length;
      if (id >= 65536) {
        throw new RangeError('tag set table capacity exceeded (u16 max 65535)');
      }
      i.tagSets.push(canonical);
      i.tagSetMap.set(key, id);
      return id;
    },

    tagsOf(id: EntityId): readonly string[] {
      const storage = i.storages.get(SubjectTags);
      if (storage === undefined || !hasComponent(i.world, id, SubjectTags)) {
        return i.tagSets[0] ?? [];
      }
      const tagSetId = storage.fields['id']?.[id] ?? 0;
      return i.tagSets[tagSetId] ?? i.tagSets[0] ?? [];
    },

    setModifierDomain(
      writer: ModifierDomainWriter,
      faction: FactionId,
      entries: readonly FactionModifierInput[],
    ): void {
      requireNotInspector(i, 'setModifierDomain');
      requireIssuedModifierDomain(i, writer);
      requireKnownFaction(i, faction);
      const canonical = canonicalizeModifierEntries(writer.id, entries, true);
      let domainMap = i.modifierDomains.get(writer.id);
      if (canonical.length === 0) {
        if (domainMap !== undefined) {
          domainMap.delete(faction);
          if (domainMap.size === 0) {
            i.modifierDomains.delete(writer.id);
          }
        }
      } else {
        if (domainMap === undefined) {
          domainMap = new Map();
          i.modifierDomains.set(writer.id, domainMap);
        }
        domainMap.set(faction, canonical);
      }
      i.modifierEpoch += 1;
      i.statBucketCache.clear();
      rebuildActiveDomainStatMask(i);
      i.factionModifiersSnapshotCache.clear();
    },

    clearModifierDomain(writer: ModifierDomainWriter, faction?: FactionId): void {
      requireNotInspector(i, 'clearModifierDomain');
      requireIssuedModifierDomain(i, writer);
      if (faction !== undefined) {
        requireKnownFaction(i, faction);
        const domainMap = i.modifierDomains.get(writer.id);
        if (domainMap !== undefined) {
          domainMap.delete(faction);
          if (domainMap.size === 0) {
            i.modifierDomains.delete(writer.id);
          }
        }
      } else {
        i.modifierDomains.delete(writer.id);
      }
      i.modifierEpoch += 1;
      i.statBucketCache.clear();
      rebuildActiveDomainStatMask(i);
      i.factionModifiersSnapshotCache.clear();
    },

    setUnlockDomain(
      writer: UnlockDomainWriter,
      faction: FactionId,
      unlockedIds: readonly string[],
    ): void {
      requireNotInspector(i, 'setUnlockDomain');
      requireIssuedUnlockDomain(i, writer);
      requireKnownFaction(i, faction);
      const canonical = canonicalizeUnlocks(unlockedIds);
      let domainMap = i.unlockDomains.get(writer.id);
      if (canonical.length === 0) {
        if (domainMap !== undefined) {
          domainMap.delete(faction);
          if (domainMap.size === 0) {
            i.unlockDomains.delete(writer.id);
          }
        }
      } else {
        if (domainMap === undefined) {
          domainMap = new Map();
          i.unlockDomains.set(writer.id, domainMap);
        }
        domainMap.set(faction, canonical);
      }
      i.unlockEpoch += 1;
      i.factionUnlocksSnapshotCache.clear();
    },

    isUnlocked(faction: FactionId, unlockId: string | undefined): boolean {
      if (unlockId === undefined) {
        return true;
      }
      for (const domainMap of i.unlockDomains.values()) {
        const ids = domainMap.get(faction);
        if (ids !== undefined && ids.includes(unlockId)) {
          return true;
        }
      }
      return false;
    },

    modifierEpoch(): number {
      return i.modifierEpoch;
    },

    factionStat(faction: FactionId, stat: StatRef, base: number, tags?: readonly string[]): number {
      const canonical = canonicalizeTags(tags);
      if (canonical.length === 0) {
        const bucket = getStatBucket(i, faction, stat, 0, i.tagSets[0] ?? []);
        return evaluateStat(stat, base, bucket.add, bucket.rateBp, bucket.multBp);
      }
      const tagSetId = i.tagSetMap.get(canonical.join('\0'));
      const bucket =
        tagSetId !== undefined
          ? getStatBucket(i, faction, stat, tagSetId, i.tagSets[tagSetId] ?? canonical)
          : computeStatBucket(i, faction, stat.id, canonical);
      return evaluateStat(stat, base, bucket.add, bucket.rateBp, bucket.multBp);
    },

    stat(stat: StatRef, id: EntityId, base: number): number {
      requireNotOnStart(i, 'stat');
      let add = 0;
      let rateBp = 0;
      let bucketMultBp: readonly number[] = EMPTY_NUMBERS;
      if (i.hasAnyDomainModifiers && i.activeDomainStatMask[stat.index] === 1) {
        const factionStorage = i.storages.get(Faction);
        const hasFaction = factionStorage !== undefined && hasComponent(i.world, id, Faction);
        const faction = hasFaction ? (factionStorage.fields['id']?.[id] ?? -1) : -1;
        if (hasFaction && faction >= 0) {
          const tagStorage = i.storages.get(SubjectTags);
          const tagSetId =
            tagStorage !== undefined && hasComponent(i.world, id, SubjectTags)
              ? (tagStorage.fields['id']?.[id] ?? 0)
              : 0;
          const subjectTags = i.tagSets[tagSetId] ?? i.tagSets[0] ?? [];
          const bucket = getStatBucket(i, faction, stat, tagSetId, subjectTags);
          add = bucket.add;
          rateBp = bucket.rateBp;
          if (bucket.multBp.length > 0) {
            bucketMultBp = bucket.multBp;
          }
        }
      }
      let multBp: readonly number[] = bucketMultBp;
      const sources = statSources(stat);
      for (let k = 0; k < sources.length; k++) {
        const source = sources[k];
        if (source === undefined) {
          continue;
        }
        const storage = i.storages.get(source);
        if (storage === undefined || !hasComponent(i.world, id, source)) {
          continue;
        }
        const value = storage.fields['value']?.[id] ?? 0;
        if (source.op === 'add') {
          add += value;
        } else if (source.op === 'rate_bp') {
          rateBp += value;
        } else {
          if (multBp === bucketMultBp) {
            scratchMultBp.length = 0;
            for (let m = 0; m < bucketMultBp.length; m++) {
              const mv = bucketMultBp[m];
              if (mv !== undefined) {
                scratchMultBp.push(mv);
              }
            }
            multBp = scratchMultBp;
          }
          scratchMultBp.push(value);
        }
      }
      rateBp = clampSafeInt(rateBp);
      if (add === 0 && rateBp === 0 && multBp.length === 0 && stat.quantize === 'none') {
        let clamped =
          (stat.curve.mode ?? 'mul') === 'mul' && !Number.isSafeInteger(base)
            ? (base * STAT_BASIS_POINTS_ONE) / STAT_BASIS_POINTS_ONE
            : base;
        if (stat.min !== undefined && clamped < stat.min) {
          clamped = stat.min;
        }
        if (stat.max !== undefined && clamped > stat.max) {
          clamped = stat.max;
        }
        return clamped === 0 ? 0 : clamped;
      }
      const result = evaluateStat(stat, base, add, rateBp, multBp);
      if (multBp === scratchMultBp) {
        scratchMultBp.length = 0;
      }
      return result;
    },

    hasEntityModifier(stat: StatRef, id: EntityId): boolean {
      if (!isAlive(i, id)) {
        return false;
      }
      const refs = statSources(stat);
      if (refs.length === 0) {
        return false;
      }
      for (let k = 0; k < refs.length; k++) {
        const ref = refs[k];
        if (ref === undefined) {
          continue;
        }
        const storage = i.storages.get(ref);
        if (storage !== undefined && hasComponent(i.world, id, ref)) {
          return true;
        }
      }
      return false;
    },

    modifiersOf(id: EntityId): readonly ModifierSource[] {
      requireNotOnStart(i, 'modifiersOf');
      const out: ModifierSource[] = [];
      for (const source of allModifierSources()) {
        const storage = i.storages.get(source);
        if (storage === undefined || !hasComponent(i.world, id, source)) {
          continue;
        }
        out.push({
          stat: source.stat.id,
          source: source.id,
          op: source.op,
          value: storage.fields['value']?.[id] ?? 0,
          scope: 'entity',
        });
      }
      const factionStorage = i.storages.get(Faction);
      if (factionStorage !== undefined && hasComponent(i.world, id, Faction)) {
        const faction = factionStorage.fields['id']?.[id] ?? -1;
        const tagStorage = i.storages.get(SubjectTags);
        const tagSetId =
          tagStorage !== undefined && hasComponent(i.world, id, SubjectTags)
            ? (tagStorage.fields['id']?.[id] ?? 0)
            : 0;
        const subjectTags = i.tagSets[tagSetId] ?? i.tagSets[0] ?? [];
        for (const domainMap of i.modifierDomains.values()) {
          const entries = domainMap.get(faction);
          if (entries === undefined) {
            continue;
          }
          for (const entry of entries) {
            if (!matchesSubjectTags(entry.tags, subjectTags)) {
              continue;
            }
            out.push({
              stat: entry.stat,
              source: entry.source,
              op: entry.op,
              value: entry.value,
              scope: 'faction',
            });
          }
        }
      }
      out.sort((a, b) =>
        a.stat < b.stat
          ? -1
          : a.stat > b.stat
            ? 1
            : a.source < b.source
              ? -1
              : a.source > b.source
                ? 1
                : (a.scope ?? '') < (b.scope ?? '')
                  ? -1
                  : (a.scope ?? '') > (b.scope ?? '')
                    ? 1
                    : a.op < b.op
                      ? -1
                      : a.op > b.op
                        ? 1
                        : a.value - b.value,
      );
      return out;
    },
  };
  return ctx;
}

export function structuralDeps(i: SimInternals): {
  removeEntityFromIndex: (id: number) => void;
  addMembership: (id: number, ref: ComponentRef) => void;
  removeMembership: (id: number, ref: ComponentRef) => void;
} {
  return {
    removeEntityFromIndex: (id) => {
      removeEntity(i.world, id);
    },
    addMembership: (id, ref) => {
      bitecsAddComponent(i.world, id, ref);
    },
    removeMembership: (id, ref) => {
      bitecsRemoveComponent(i.world, id, ref);
    },
  };
}
