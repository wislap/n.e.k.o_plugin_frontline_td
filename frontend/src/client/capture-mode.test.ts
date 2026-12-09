import { describe, expect, it } from 'vitest';
import { parseCapture } from './capture-mode';

describe('parseCapture', () => {
  it('resolves valid capture presets', () => {
    expect(parseCapture('?capture=open')?.cameraMode).toBe('spectate');
    expect(parseCapture('?capture=near')?.zoom).toBe(12);
    expect(parseCapture('?capture=build')).toMatchObject({
      preset: 'build',
      cameraMode: 'tactical',
      interactionMode: 'build',
    });
    expect(parseCapture('?capture=sea')).toMatchObject({
      preset: 'sea',
      scenarioId: 'frontline_td:sector_archipelago_04',
      fowDemo: true,
    });
    expect(parseCapture('?capture=lookdev')?.zoom).toBe(30);
  });

  it('returns null for missing or unknown presets', () => {
    expect(parseCapture('')).toBeNull();
    expect(parseCapture('?capture=unknown')).toBeNull();
  });

  it('rejects Object.prototype property names via Object.hasOwn guard', () => {
    expect(parseCapture('?capture=toString')).toBeNull();
    expect(parseCapture('?capture=constructor')).toBeNull();
    expect(parseCapture('?capture=__proto__')).toBeNull();
  });
});
