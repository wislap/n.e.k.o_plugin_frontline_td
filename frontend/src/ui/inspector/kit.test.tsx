import type { TFunction } from 'i18next';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { defineStat } from '../../core/index';
import en from '../../i18n/locales/en.json';
import zhCN from '../../i18n/locales/zh-CN.json';
import { ModifiersSection, resolveModifierSourceLabel } from './kit';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

const MilliStat = defineStat('frontline_td:test.kit.milli_stat', {
  displayUnit: 'milli',
});

const InverseCurvedStat = defineStat('frontline_td:test.kit.inverse_curved', {
  curve: { kind: 'hyperbolic', capBp: 20000, halfAtBp: 10000 },
  lowerIsBetter: true,
  displayUnit: 'ticks',
});

describe('ModifiersSection formatRateBp precision', () => {
  it('formats sub-0.5% and sub-0.05% non-zero rate_bp values without collapsing to +0% or -0%', () => {
    const html = renderToStaticMarkup(
      <ModifiersSection
        modifiers={[
          {
            stat: 'frontline_td:combat.fire_rate',
            source: 'test.tiny_pos',
            op: 'rate_bp',
            value: 25,
          },
          {
            stat: 'frontline_td:combat.fire_rate',
            source: 'test.tiny_neg',
            op: 'rate_bp',
            value: -25,
          },
          {
            stat: 'frontline_td:combat.fire_rate',
            source: 'test.half_neg',
            op: 'rate_bp',
            value: -5,
          },
          {
            stat: 'frontline_td:combat.fire_rate',
            source: 'test.micro_pos',
            op: 'rate_bp',
            value: 4,
          },
          {
            stat: 'frontline_td:combat.fire_rate',
            source: 'test.micro_neg',
            op: 'rate_bp',
            value: -3,
          },
        ]}
      />,
    );

    expect(html).toContain('+0.3%');
    expect(html).toContain('-0.3%');
    expect(html).toContain('-0.1%');
    expect(html).toContain('+0.04%');
    expect(html).toContain('-0.03%');
    expect(html).not.toContain('+0%');
    expect(html).not.toContain('-0%');
  });

  it('keeps zero rate_bp neutral as +0%', () => {
    const html = renderToStaticMarkup(
      <ModifiersSection
        modifiers={[
          { stat: 'frontline_td:combat.fire_rate', source: 'test.zero', op: 'rate_bp', value: 0 },
        ]}
      />,
    );

    expect(html).toContain('+0%');
    expect(html).not.toMatch(/tagOk|tagWarn/);
  });

  it('strips pack prefix for dotless source keys and honors StatDef displayUnit and lowerIsBetter', () => {
    const html = renderToStaticMarkup(
      <ModifiersSection
        modifiers={[
          {
            stat: MilliStat.id,
            source: 'frontline_td:overclock',
            op: 'add',
            value: 1500,
          },
          {
            stat: InverseCurvedStat.id,
            source: 'frontline_td:tech.cooldown_cut',
            op: 'rate_bp',
            value: -10000,
            scope: 'faction',
          },
          {
            stat: InverseCurvedStat.id,
            source: 'frontline_td:tech.delay',
            op: 'add',
            value: 10,
          },
        ]}
      />,
    );

    expect(html).toContain('mod.overclock +1.5');
    expect(html).not.toContain('frontline_td:overclock');
    expect(html).toContain('mod.cooldown_cut -100%');
    expect(html).toContain('mod.delay +0.5s');
    expect(html).toContain('mod_scope.faction');
    expect(html).toContain('mod_curve.hyperbolic');
    expect(html).toMatch(/class="[^"]*tagOk[^"]*"[^>]*>[^<]*mod\.overclock \+1\.5/);
    expect(html).toMatch(/class="[^"]*tagOk[^"]*"[^>]*>[^<]*mod\.cooldown_cut -100%/);
    expect(html).toMatch(/class="[^"]*tagWarn[^"]*"[^>]*>[^<]*mod\.delay \+0\.5s/);
  });

  it('resolves doctrine and directive pack modifier sources via localized hub.pack titles', () => {
    const lookup = (bundle: Record<string, unknown>): TFunction =>
      ((key: string, opts?: { defaultValue?: string }) => {
        let cur: unknown = bundle;
        for (const part of key.split('.')) {
          cur = (cur as Record<string, unknown> | undefined)?.[part];
        }
        return typeof cur === 'string' ? cur : (opts?.defaultValue ?? key);
      }) as unknown as TFunction;

    const tEn = lookup(en);
    const tZh = lookup(zhCN);
    expect(resolveModifierSourceLabel('frontline_td:doctrine_fortified_line', tEn)).toBe(
      'Fortified Line',
    );
    expect(resolveModifierSourceLabel('frontline_td:doctrine_fortified_line', tZh)).toBe(
      '要塞防线',
    );
    expect(resolveModifierSourceLabel('frontline_td:directive_artillery_calibrations', tEn)).toBe(
      'Artillery Calibrations',
    );
    expect(resolveModifierSourceLabel('frontline_td:logistics.energy_low', tEn)).toBe('low energy');
    expect(resolveModifierSourceLabel('frontline_td:tactical_radar', tEn)).toBe('Tactical Radar');
    expect(resolveModifierSourceLabel('frontline_td:tactical_radar', tZh)).toBe('战术雷达站');
    expect(resolveModifierSourceLabel('frontline_td:combat.status_slow', tEn)).toBe('Cryo Slow');
    expect(resolveModifierSourceLabel('frontline_td:combat.status_slow', tZh)).toBe('冷冻减速');
    expect(resolveModifierSourceLabel('frontline_td:combat.status_armor_shred', tEn)).toBe(
      'Armor Shred',
    );
    expect(resolveModifierSourceLabel('frontline_td:combat.status_armor_shred', tZh)).toBe(
      '破甲脆弱',
    );
  });
});
