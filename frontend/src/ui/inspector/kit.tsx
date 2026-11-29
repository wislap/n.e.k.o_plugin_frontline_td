// Shared inspector kit (ADR 0062 step 3): the action row, the modifiers
// tag section and small helpers every subject view reuses, plus the
// panel's CSS module so moved views keep identical class names.
import { useTranslation } from 'react-i18next';
import {
  evaluateCurveMulBp,
  evaluateCurveOffset,
  getStatDef,
  type Inspection,
  type InspectionModifierEntry,
  type StatDef,
} from '../../core/index';
import { ActionButton, cx } from '../kit/index';
import styles from './InspectorPanel.module.css';

export const inspectorStyles = styles;

export interface InspectorActionContext {
  isPinned: boolean;
  canActivate: boolean;
  canDemolish: boolean;
  hasConfirm: boolean;
  onActivate: () => void;
  onDemolish: () => void;
  onConfirmDemolish: () => void;
}

export function hpValueText(hpBp: number, maxHp: number): string {
  return maxHp > 0 ? `${Math.ceil((hpBp * maxHp) / 10000)}/${maxHp}` : `${Math.round(hpBp / 100)}%`;
}

export function InspectorActions({
  actions,
  showActivate,
  showDemolish,
}: {
  actions: InspectorActionContext;
  showActivate: boolean;
  showDemolish: boolean;
}) {
  const { t } = useTranslation();
  if (!actions.isPinned || (!showActivate && !showDemolish && !actions.hasConfirm)) {
    return null;
  }
  return (
    <div className={styles['actionsRow']}>
      {showActivate && (
        <ActionButton size="sm" variant="primary" kbd="G" onClick={actions.onActivate}>
          {t('inspector.activate_action')}
        </ActionButton>
      )}
      {actions.hasConfirm ? (
        <ActionButton size="sm" variant="danger" kbd="C" onClick={actions.onConfirmDemolish}>
          {t('inspector.confirm_demolish_btn')}
        </ActionButton>
      ) : (
        showDemolish && (
          <ActionButton size="sm" variant="default" kbd="C" onClick={actions.onDemolish}>
            {t('inspector.demolish_action')}
          </ActionButton>
        )
      )}
    </div>
  );
}

const INVERSE_STATS = new Set([
  'combat.damage_taken',
  'combat.weapon_shot_cost',
  'logistics.supply_upkeep',
  'construction.build_cost',
  'assault.director_breather',
  'damage_taken',
  'weapon_shot_cost',
  'supply_upkeep',
  'build_cost',
  'director_breather',
]);

type BadgeTone = 'ok' | 'warn' | 'neutral';

function localStatKey(stat: string): string {
  const sep = stat.indexOf(':');
  return sep >= 0 ? stat.slice(sep + 1) : stat;
}

function isInverseStat(stat: string): boolean {
  return INVERSE_STATS.has(localStatKey(stat));
}

function modifierTone(value: number, inverse: boolean): BadgeTone {
  if (value === 0) return 'neutral';
  const beneficial = inverse ? value < 0 : value > 0;
  return beneficial ? 'ok' : 'warn';
}

function toneClass(tone: BadgeTone): string | undefined {
  if (tone === 'ok') return styles['tagOk'];
  if (tone === 'warn') return styles['tagWarn'];
  return undefined;
}

function formatRateBp(bp: number): string {
  if (bp === 0) {
    return '+0%';
  }
  const sign = bp > 0 ? '+' : '-';
  const absTenths = Math.round(Math.abs(bp) / 10);
  if (absTenths === 0) {
    const twoDecimals = (Math.abs(bp) / 100).toFixed(2);
    return twoDecimals === '0.00' ? `${sign}${Math.abs(bp)}bp` : `${sign}${twoDecimals}%`;
  }
  const tenths = absTenths / 10;
  const numStr = Number.isInteger(tenths) ? String(tenths) : tenths.toFixed(1);
  return `${sign}${numStr}%`;
}

function formatMultBp(bp: number): string {
  const pct = Math.max(0, Math.round((10000 + bp) / 100));
  return `×${pct}%`;
}

function formatModifierValue(op: InspectionModifierEntry['op'], value: number): string {
  switch (op) {
    case 'add':
      return `${value >= 0 ? '+' : ''}${value}`;
    case 'rate_bp':
      return formatRateBp(value);
    case 'mult_bp':
      return formatMultBp(value);
  }
}

function computeEffectiveMultPct(curveMulBp: number, multBps: readonly number[]): number {
  let num = BigInt(curveMulBp);
  let den = 1n;
  for (const m of multBps) {
    const factor = 10000 + Math.trunc(m);
    if (factor <= 0) {
      return 0;
    }
    num *= BigInt(factor);
    den *= 10000n;
  }
  return Math.max(0, Number((num + den * 50n) / (den * 100n)));
}

function computeGroupSummary(
  entries: readonly InspectionModifierEntry[],
  statDef: StatDef | undefined,
  inverse: boolean,
): { text: string; tone: BadgeTone } {
  let addSum = 0;
  let rateBpSum = 0;
  const multBps: number[] = [];
  for (const e of entries) {
    if (e.op === 'add') addSum += e.value;
    else if (e.op === 'rate_bp') rateBpSum += e.value;
    else multBps.push(e.value);
  }
  const curve = statDef?.curve;
  const mode = curve?.mode ?? 'mul';
  const parts: string[] = [];

  if (mode === 'offset') {
    const totalAdd = addSum + evaluateCurveOffset(curve, rateBpSum);
    if (totalAdd !== 0 || multBps.length === 0) {
      parts.push(`${totalAdd >= 0 ? '+' : ''}${totalAdd}`);
    }
    if (multBps.length > 0) {
      parts.push(`×${computeEffectiveMultPct(10000, multBps)}%`);
    }
    const netSign = totalAdd !== 0 ? totalAdd : computeEffectiveMultPct(10000, multBps) - 100;
    return { text: parts.join(' '), tone: modifierTone(netSign, inverse) };
  }

  const curveMulBp = evaluateCurveMulBp(curve, rateBpSum);
  const hasMul = rateBpSum !== 0 || multBps.length > 0;
  if (addSum !== 0) {
    parts.push(`${addSum >= 0 ? '+' : ''}${addSum}`);
  }
  const effPct = computeEffectiveMultPct(curveMulBp, multBps);
  if (hasMul || addSum === 0) {
    parts.push(`×${effPct}%`);
  }
  let tone: BadgeTone;
  if (!hasMul) {
    tone = modifierTone(addSum, inverse);
  } else if (addSum === 0) {
    tone = modifierTone(effPct - 100, inverse);
  } else {
    const addTone = modifierTone(addSum, inverse);
    const mulTone = modifierTone(effPct - 100, inverse);
    tone = addTone === mulTone ? addTone : mulTone === 'neutral' ? addTone : 'neutral';
  }
  return { text: parts.join(' '), tone };
}

export function ModifiersSection({ modifiers }: { modifiers: Inspection['modifiers'] }) {
  const { t } = useTranslation();
  if (modifiers.length === 0) return null;

  const groups: { stat: string; entries: InspectionModifierEntry[] }[] = [];
  const byStat = new Map<string, InspectionModifierEntry[]>();
  for (const m of modifiers) {
    let list = byStat.get(m.stat);
    if (list === undefined) {
      list = [];
      byStat.set(m.stat, list);
      groups.push({ stat: m.stat, entries: list });
    }
    list.push(m);
  }

  return (
    <div className={styles['section']}>
      {groups.map((group) => {
        const statDef = getStatDef(group.stat);
        const statKey = localStatKey(group.stat);
        const inverse = isInverseStat(group.stat);
        const isNonlinear = statDef !== undefined && statDef.curve.kind !== 'linear';
        const showSummary = group.entries.length > 1 || isNonlinear;
        const summary = showSummary ? computeGroupSummary(group.entries, statDef, inverse) : null;

        return (
          <div key={group.stat} className={styles['modGroup']}>
            <div className={styles['modHeader']}>
              <span className={styles['modStatLabel']}>
                {t(`stat.${statKey}`, { defaultValue: statKey })}
              </span>
              {summary !== null && (
                <span className={styles['modSummary']}>
                  {isNonlinear && (
                    <span className={styles['tag']}>
                      {t(`mod_curve.${statDef.curve.kind}`, { defaultValue: statDef.curve.kind })}
                    </span>
                  )}
                  <span className={cx(styles['tag'], toneClass(summary.tone))}>{summary.text}</span>
                </span>
              )}
            </div>
            <div className={styles['tagRow']}>
              {group.entries.map((m, i) => {
                const source = m.source.split('.').pop() ?? m.source;
                const sourceLabel = t(`mod.${source}`, { defaultValue: source });
                const val = formatModifierValue(m.op, m.value);
                const tone = toneClass(modifierTone(m.value, inverse));
                const scopePrefix = m.scope === 'faction' ? `${t('mod_scope.faction')} · ` : '';
                return (
                  <span key={i} className={cx(styles['tag'], tone)}>
                    {`${scopePrefix}${sourceLabel} ${val}`}
                  </span>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
