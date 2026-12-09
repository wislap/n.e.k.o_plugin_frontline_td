import { describe, expect, it } from 'vitest';
import { parseAovMode, parseLookDevFlag } from './aov-debug';

describe('aov-debug query parsers', () => {
  it('parses every valid AOV channel case-insensitively and falls back to beauty', () => {
    for (const mode of [
      'beauty',
      'albedo',
      'normal',
      'roughness',
      'ao',
      'indirect',
      'direct',
      'shadow',
    ] as const) {
      expect(parseAovMode(`?aov=${mode}`)).toBe(mode);
    }

    expect(parseAovMode('?capture=lookdev&aov=  NORMAL  ')).toBe('normal');
    expect(parseAovMode('?aov=unknown_channel')).toBe('beauty');
    expect(parseAovMode('')).toBe('beauty');
  });

  it('activates LookDev rig only on ?lookdev=1/true or lookdev capture presets', () => {
    expect(parseLookDevFlag('?lookdev=1')).toBe(true);
    expect(parseLookDevFlag('?lookdev=true')).toBe(true);
    expect(parseLookDevFlag('?capture=lookdev')).toBe(true);
    expect(parseLookDevFlag('?capture=lookdev_close')).toBe(true);

    expect(parseLookDevFlag('?capture=open')).toBe(false);
    expect(parseLookDevFlag('?lookdev=0')).toBe(false);
    expect(parseLookDevFlag('')).toBe(false);
  });
});
