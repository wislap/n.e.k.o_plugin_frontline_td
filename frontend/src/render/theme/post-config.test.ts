import { describe, expect, it } from 'vitest';
import { resolvePostConfig } from './post-config';

const states = [false, true];
const combinations = states.flatMap((n8ao) =>
  states.flatMap((bloom) =>
    states.flatMap((smaa) => states.map((shadows) => ({ n8ao, bloom, smaa, shadows }))),
  ),
);

describe('post-processing configuration', () => {
  it('shares a layout across shadow toggles except at the inline dither boundary', () => {
    const layouts = new Set<string>();
    for (const cost of combinations) {
      const { layout, lighting } = resolvePostConfig(cost, 'beauty');
      layouts.add(JSON.stringify(layout));
      const other = resolvePostConfig({ ...cost, shadows: !cost.shadows }, 'beauty');
      expect(layout.gtao).toBe(cost.n8ao);
      expect(layout.bloom).toBe(cost.bloom);
      expect(lighting.contactShadows).toBe(cost.shadows);
      expect(lighting.crease).toBe(cost.n8ao || cost.bloom || cost.shadows);
      if (cost.n8ao || cost.bloom || cost.smaa) {
        expect(layout).toEqual(other.layout);
        expect(layout.output).toBe(cost.smaa ? 'smaa' : 'cas');
      } else {
        expect(layout).not.toEqual(other.layout);
        expect(layout.output).toBe(cost.shadows ? 'cas' : 'inline');
      }
    }
    expect(layouts.size).toBe(9);
  });

  it.each([
    ['albedo', 'scene', 'scene'],
    ['shadow', 'scene', 'scene'],
    ['normal', 'linear', 'linear'],
    ['roughness', 'linear', 'linear'],
    ['direct', 'graded', 'graded'],
    ['indirect', 'graded', 'graded'],
    ['ao', 'scene', 'ao'],
  ] as const)('resolves %s output without unused effects', (mode, withoutAo, withAo) => {
    for (const cost of combinations) {
      const { layout, lighting } = resolvePostConfig(cost, mode);
      expect(layout).toEqual({
        gtao: cost.n8ao && (mode === 'ao' || mode === 'indirect'),
        bloom: false,
        output: cost.n8ao ? withAo : withoutAo,
      });
      expect(lighting).toEqual({ contactShadows: false, crease: false });
    }
  });
});
