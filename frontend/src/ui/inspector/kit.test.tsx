import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ModifiersSection } from './kit';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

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
});
