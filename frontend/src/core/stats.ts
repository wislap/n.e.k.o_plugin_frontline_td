import { parseContentId } from './content-id';
import {
  evaluateCurveMulBp,
  evaluateCurveOffset,
  validateCurveSpec,
  type CurveSpec,
} from './curves';
import { BASIS_POINTS_ONE } from './int';
import { defineSnapshotChannel, readChannel, type Snapshot } from './messages';

// Supported modifier operations in the three-stage stat evaluation pipeline.
export type ModifierOp = 'add' | 'rate_bp' | 'mult_bp';

// Quantization mode applied after clamping at Stage 4 of stat evaluation.
type StatQuantize = 'none' | 'floor' | 'round' | 'ceil';

// Optional configuration for registering a stat definition via defineStat.
interface StatSpec {
  readonly curve?: CurveSpec;
  readonly min?: number;
  readonly max?: number;
  readonly quantize?: StatQuantize;
}

// Registered immutable stat definition with curve, clamp bounds, and quantize mode.
export interface StatDef {
  readonly kind: 'stat';
  readonly index: number;
  readonly id: string;
  readonly curve: CurveSpec;
  readonly min: number | undefined;
  readonly max: number | undefined;
  readonly quantize: StatQuantize;
}

// Input shape for faction-level modifiers from MatchSetup or modifier domain writers.
export interface FactionModifierInput {
  readonly stat: string;
  readonly op: ModifierOp;
  readonly value: number;
  readonly source: string;
  readonly tags?: readonly string[] | undefined;
  readonly visibility?: 'all' | 'faction' | undefined;
}

// Canonicalized faction-level modifier entry stored per domain and exposed in snapshots.
export interface FactionModifierEntry {
  readonly domain: string;
  readonly stat: string;
  readonly op: ModifierOp;
  readonly value: number;
  readonly source: string;
  readonly tags: readonly string[];
  readonly visibility: 'all' | 'faction';
}

// Observer-filtered faction modifier snapshot channel payload.
export interface FactionModifiersSnapshot {
  readonly epoch: number;
  readonly byFaction: Readonly<Record<number, readonly FactionModifierEntry[]>>;
}

// Observer-scoped faction unlock snapshot channel payload.
export interface FactionUnlocksSnapshot {
  readonly epoch: number;
  readonly unlocks: readonly string[];
}

// Built-in kernel snapshot channel carrying active faction modifiers visible to the observer.
export const FactionModifiersChannel = defineSnapshotChannel<FactionModifiersSnapshot>(
  'frontline_td:kernel.faction_modifiers',
);

// Built-in kernel snapshot channel carrying unlocked content ids for the observer faction.
export const FactionUnlocksChannel = defineSnapshotChannel<FactionUnlocksSnapshot>(
  'frontline_td:kernel.faction_unlocks',
);

const STAT_REGISTRY = new Map<string, StatDef>();
let nextStatIndex = 0;
const DEFAULT_STAT_CURVE: CurveSpec = { kind: 'linear', mode: 'mul' };
const EMPTY_MULT_BP: readonly number[] = [];
const MAX_SAFE_MUL_NUM = Number.MAX_SAFE_INTEGER - BASIS_POINTS_ONE;
const FRAC_SCALE = 9_007_199_254_740_992n;
const FRAC_SCALE_NUM = 9_007_199_254_740_992;

// Register a stat definition; throws on invalid or duplicate stat id.
export function defineStat(id: string, spec?: StatSpec): StatDef {
  if (parseContentId(id) === null) {
    throw new Error(`invalid stat id '${id}'`);
  }
  if (STAT_REGISTRY.has(id)) {
    throw new Error(`duplicate stat id '${id}'`);
  }
  const curve = spec?.curve ?? DEFAULT_STAT_CURVE;
  validateCurveSpec(curve);
  const min = spec?.min;
  const max = spec?.max;
  if (min !== undefined && !Number.isFinite(min)) {
    throw new RangeError(`stat '${id}' has non-finite min (${min})`);
  }
  if (max !== undefined && !Number.isFinite(max)) {
    throw new RangeError(`stat '${id}' has non-finite max (${max})`);
  }
  if (min !== undefined && max !== undefined && min > max) {
    throw new RangeError(`stat '${id}' has min (${min}) > max (${max})`);
  }
  const def: StatDef = {
    kind: 'stat',
    index: nextStatIndex++,
    id,
    curve,
    min,
    max,
    quantize: spec?.quantize ?? 'none',
  };
  STAT_REGISTRY.set(id, def);
  return def;
}

// Look up a registered stat definition by id.
export function getStatDef(id: string): StatDef | undefined {
  return STAT_REGISTRY.get(id);
}

// Return all registered stat definitions sorted ascending by id.
export function allStatDefs(): readonly StatDef[] {
  return [...STAT_REGISTRY.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function floorDivBig(a: bigint, b: bigint): bigint {
  return a >= 0n ? a / b : -((-a + b - 1n) / b);
}

function quantizeNumber(value: number, quantize: StatQuantize): number {
  switch (quantize) {
    case 'none':
      return normalizeZero(value);
    case 'floor':
      return normalizeZero(Math.floor(value));
    case 'round':
      return normalizeZero(Math.round(value));
    case 'ceil':
      return normalizeZero(Math.ceil(value));
  }
}

function clampAndQuantizeFloat(value: number, stat: StatDef): number {
  let clamped = value;
  if (stat.min !== undefined && clamped < stat.min) {
    clamped = stat.min;
  }
  if (stat.max !== undefined && clamped > stat.max) {
    clamped = stat.max;
  }
  if (stat.quantize === 'none') {
    return clamped === 0 ? 0 : clamped;
  }
  return quantizeNumber(clamped, stat.quantize);
}

function finalizeSafeMul(totalNum: number, stat: StatDef): number {
  const q = Math.floor(totalNum / BASIS_POINTS_ONE);
  const rem = totalNum - q * BASIS_POINTS_ONE;
  const floatVal = rem === 0 ? q : q + rem / BASIS_POINTS_ONE;

  if (stat.min !== undefined) {
    if (Number.isSafeInteger(stat.min)) {
      if (q < stat.min) {
        return quantizeNumber(stat.min, stat.quantize);
      }
    } else if (floatVal < stat.min) {
      return quantizeNumber(stat.min, stat.quantize);
    }
  }
  if (stat.max !== undefined) {
    if (Number.isSafeInteger(stat.max)) {
      if (q > stat.max || (q === stat.max && rem > 0)) {
        return quantizeNumber(stat.max, stat.quantize);
      }
    } else if (floatVal > stat.max) {
      return quantizeNumber(stat.max, stat.quantize);
    }
  }

  switch (stat.quantize) {
    case 'none':
      return normalizeZero(floatVal);
    case 'floor':
      return normalizeZero(q);
    case 'ceil':
      return normalizeZero(rem === 0 ? q : q + 1);
    case 'round':
      return normalizeZero(2 * rem >= BASIS_POINTS_ONE ? q + 1 : q);
  }
}

function finalizeRational(totalNum: bigint, totalDen: bigint, stat: StatDef): number {
  const q = floorDivBig(totalNum, totalDen);
  const rem = totalNum - q * totalDen;
  const floatVal =
    rem === 0n ? Number(q) : Number(q) + Number((rem * FRAC_SCALE) / totalDen) / FRAC_SCALE_NUM;

  if (stat.min !== undefined) {
    if (Number.isSafeInteger(stat.min)) {
      if (totalNum < BigInt(stat.min) * totalDen) {
        return quantizeNumber(stat.min, stat.quantize);
      }
    } else if (floatVal < stat.min) {
      return quantizeNumber(stat.min, stat.quantize);
    }
  }
  if (stat.max !== undefined) {
    if (Number.isSafeInteger(stat.max)) {
      if (totalNum > BigInt(stat.max) * totalDen) {
        return quantizeNumber(stat.max, stat.quantize);
      }
    } else if (floatVal > stat.max) {
      return quantizeNumber(stat.max, stat.quantize);
    }
  }

  switch (stat.quantize) {
    case 'none':
      return normalizeZero(floatVal);
    case 'floor':
      return normalizeZero(Number(q));
    case 'ceil':
      return normalizeZero(rem === 0n ? Number(q) : Number(q + 1n));
    case 'round':
      return normalizeZero(2n * rem >= totalDen ? Number(q + 1n) : Number(q));
  }
}

// Evaluate a stat through the 4-stage pipeline: add -> curve(rateBp) -> BigInt mult_bp -> clamp/quantize.
export function evaluateStat(
  stat: StatDef,
  base: number,
  add: number,
  rateBp: number,
  multBpList: readonly number[],
): number {
  if (add === 0 && rateBp === 0 && multBpList.length === 0) {
    const val =
      (stat.curve.mode ?? 'mul') === 'mul' && !Number.isSafeInteger(base)
        ? (base * BASIS_POINTS_ONE) / BASIS_POINTS_ONE
        : base;
    return clampAndQuantizeFloat(val, stat);
  }

  // Stage 1: additive base offset.
  const basePlusAdd = base + add;

  // Stage 2: single stat-owned response curve on rateBp.
  const mode = stat.curve.mode ?? 'mul';
  const mulBp = mode === 'mul' ? evaluateCurveMulBp(stat.curve, rateBp) : 0;

  // Stage 3: order-independent commutative BigInt product of (1 + m / 10000).
  if (multBpList.length === 0) {
    if (mode === 'mul' && Number.isSafeInteger(basePlusAdd)) {
      const totalNum = basePlusAdd * mulBp;
      if (Number.isSafeInteger(mulBp) && Math.abs(totalNum) <= MAX_SAFE_MUL_NUM) {
        return finalizeSafeMul(totalNum, stat);
      }
      return finalizeRational(BigInt(basePlusAdd) * BigInt(mulBp), BigInt(BASIS_POINTS_ONE), stat);
    }
    const curved =
      mode === 'offset'
        ? basePlusAdd + evaluateCurveOffset(stat.curve, rateBp)
        : (basePlusAdd * mulBp) / BASIS_POINTS_ONE;
    return clampAndQuantizeFloat(curved, stat);
  }

  const curved =
    mode === 'offset'
      ? basePlusAdd + evaluateCurveOffset(stat.curve, rateBp)
      : (basePlusAdd * mulBp) / BASIS_POINTS_ONE;

  let num = 1n;
  let den = 1n;
  for (const m of multBpList) {
    const truncated = Math.trunc(m);
    if (truncated === 0) {
      continue;
    }
    const factor = BASIS_POINTS_ONE + truncated;
    if (factor <= 0) {
      return clampAndQuantizeFloat(0, stat);
    }
    num *= BigInt(factor);
    den *= BigInt(BASIS_POINTS_ONE);
  }

  if (mode === 'mul' && Number.isSafeInteger(basePlusAdd)) {
    return finalizeRational(
      BigInt(basePlusAdd) * BigInt(mulBp) * num,
      BigInt(BASIS_POINTS_ONE) * den,
      stat,
    );
  }
  if (den === 1n) {
    return clampAndQuantizeFloat(curved, stat);
  }
  if (Number.isSafeInteger(curved)) {
    return finalizeRational(BigInt(curved) * num, den, stat);
  }
  const absCurved = Math.abs(curved);
  const scale = absCurved <= 9_000_000 ? 1_000_000_000 : absCurved <= 9_000_000_000 ? 1_000_000 : 1;
  return finalizeRational(BigInt(Math.round(curved * scale)) * num, BigInt(scale) * den, stat);
}

// Check whether subjectTags satisfies all requiredTags (empty requiredTags always matches).
export function matchesSubjectTags(
  requiredTags: readonly string[] | undefined,
  subjectTags: readonly string[] | undefined,
): boolean {
  if (requiredTags === undefined || requiredTags.length === 0) {
    return true;
  }
  if (subjectTags === undefined || subjectTags.length === 0) {
    return false;
  }
  for (const tag of requiredTags) {
    if (!subjectTags.includes(tag)) {
      return false;
    }
  }
  return true;
}

// Evaluate a faction's stat from a snapshot's FactionModifiersChannel, matching optional subjectTags.
export function snapshotFactionStat(
  snapshot: Snapshot | null | undefined,
  faction: number,
  stat: StatDef,
  base: number,
  subjectTags?: readonly string[],
): number {
  const data = readChannel(snapshot, FactionModifiersChannel);
  const entries = data?.byFaction[faction];
  if (entries === undefined || entries.length === 0) {
    return evaluateStat(stat, base, 0, 0, EMPTY_MULT_BP);
  }
  let add = 0;
  let rateBp = 0;
  const multBp: number[] = [];
  for (const entry of entries) {
    if (entry.stat !== stat.id) {
      continue;
    }
    if (!matchesSubjectTags(entry.tags, subjectTags)) {
      continue;
    }
    switch (entry.op) {
      case 'add':
        add += entry.value;
        break;
      case 'rate_bp':
        rateBp += entry.value;
        break;
      case 'mult_bp':
        multBp.push(entry.value);
        break;
    }
  }
  return evaluateStat(stat, base, add, rateBp, multBp);
}

// Check whether content gated by requiresUnlock is unlocked in the snapshot's FactionUnlocksChannel.
export function isContentUnlocked(
  snapshot: Snapshot | null | undefined,
  requiresUnlock: string | undefined,
): boolean {
  if (requiresUnlock === undefined) {
    return true;
  }
  const data = readChannel(snapshot, FactionUnlocksChannel);
  if (data === null) {
    return false;
  }
  return data.unlocks.includes(requiresUnlock);
}
