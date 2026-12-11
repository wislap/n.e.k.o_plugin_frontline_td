import type { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import {
  classifyShotConsoleFailure,
  computeSettleTargetFrames,
  evaluateDiffOutcome,
  findWgslLocationViolations,
  killProcessTree,
  parseDiffArgs,
  parsePresetFilter,
  validateLabel,
} from './shots.ts';

describe('computeSettleTargetFrames', () => {
  it('adds settle frames relative to the frame count observed at snapshot pin', () => {
    expect(computeSettleTargetFrames(0)).toBe(60);
    expect(computeSettleTargetFrames(95)).toBe(155);
    expect(computeSettleTargetFrames(120, 30)).toBe(150);
  });

  it('clamps negative or non-finite base frame counts to 0', () => {
    expect(computeSettleTargetFrames(-5, 60)).toBe(60);
    expect(computeSettleTargetFrames(Number.NaN, 60)).toBe(60);
  });
});

describe('classifyShotConsoleFailure', () => {
  it('flags GPUValidationError and ShaderCompileError regardless of console level', () => {
    expect(
      classifyShotConsoleFailure(
        'warning',
        'GPUValidationError: texture binding mismatch',
        'http://127.0.0.1:4299/',
      ),
    ).toContain('GPUValidationError');
    expect(
      classifyShotConsoleFailure(
        'error',
        'ShaderCompileError: failed to compile WGSL',
        'http://127.0.0.1:4299/',
      ),
    ).toContain('ShaderCompileError');
  });

  it('flags regular console errors except expected host display SDK 404', () => {
    expect(
      classifyShotConsoleFailure(
        'error',
        'Failed to load resource: 404',
        'http://127.0.0.1:4299/plugin-ui-sdk/display.js',
      ),
    ).toBeNull();
    expect(
      classifyShotConsoleFailure('error', 'TypeError: boom', 'http://127.0.0.1:4299/app.js'),
    ).toBe('console.error: TypeError: boom');
    expect(
      classifyShotConsoleFailure('warning', 'non-fatal warning', 'http://127.0.0.1:4299/app.js'),
    ).toBeNull();
    expect(
      classifyShotConsoleFailure(
        'warning',
        'Render pipeline creation failed (renderPipeline_FtdStandardNodeMaterial_268)',
        'http://127.0.0.1:4299/app.js',
      ),
    ).toContain('Render pipeline creation failed');
    expect(
      classifyShotConsoleFailure(
        'error',
        '[WGSL Limit Violation] shader: @location(16) >= 16',
        'http://127.0.0.1:4299/app.js',
      ),
    ).toContain('WGSL Limit Violation');
  });
});

describe('findWgslLocationViolations', () => {
  it('passes @location(0..15) and flags @location(>= 16) with shader label', () => {
    expect(
      findWgslLocationViolations(
        'struct Varyings { @location(0) uv: vec2f, @location(15) col: vec4f };',
        'valid_shader',
      ),
    ).toEqual([]);
    expect(
      findWgslLocationViolations(
        'struct Varyings { @location(15) a: vec4f, @location( 16 ) b: vec4f, @location(19) c: vec4f, @location(16) dup: vec2f };',
        'slot_pbr_vs',
      ),
    ).toEqual(['slot_pbr_vs: @location(16) >= 16', 'slot_pbr_vs: @location(19) >= 16']);
  });
});

describe('killProcessTree', () => {
  it('uses taskkill /PID <pid> /T /F on Windows', () => {
    const runSync = vi.fn(() => ({ error: undefined })) as unknown as typeof spawnSync;
    const kill = vi.fn(() => true);
    killProcessTree({ pid: 4321, kill }, 'win32', runSync);
    expect(runSync).toHaveBeenCalledWith('taskkill', ['/PID', '4321', '/T', '/F'], {
      stdio: 'ignore',
    });
    expect(kill).not.toHaveBeenCalled();
  });

  it('falls back to proc.kill() when taskkill fails or pid is undefined', () => {
    const runSync = vi.fn(() => ({ error: new Error('missing') })) as unknown as typeof spawnSync;
    const kill = vi.fn(() => true);
    killProcessTree({ pid: 4321, kill }, 'win32', runSync);
    expect(kill).toHaveBeenCalledTimes(1);

    const killNoPid = vi.fn(() => true);
    killProcessTree({ pid: undefined, kill: killNoPid }, 'win32', runSync);
    expect(killNoPid).toHaveBeenCalledTimes(1);
  });

  it('is a no-op for null', () => {
    const runSync = vi.fn() as unknown as typeof spawnSync;
    killProcessTree(null, 'win32', runSync);
    expect(runSync).not.toHaveBeenCalled();
  });
});

describe('parsePresetFilter & validateLabel', () => {
  it('parses valid preset lists and rejects unknown presets', () => {
    expect(parsePresetFilter([])).toEqual(['open', 'near', 'far', 'build', 'tactical']);
    expect(parsePresetFilter(['--preset', 'open, tactical'])).toEqual(['open', 'tactical']);
    expect(parsePresetFilter(['--preset', 'horizon,fow3,sea'])).toEqual(['horizon', 'fow3', 'sea']);
    expect(parsePresetFilter(['--preset', 'all'])).toEqual([
      'open',
      'near',
      'far',
      'build',
      'tactical',
      'lookdev',
      'lookdev_close',
      'horizon',
      'fow3',
      'edge',
      'sea',
      'canyon',
      'citadel',
      'tactical3',
    ]);
    expect(() => parsePresetFilter(['--preset', 'bogus'])).toThrow(/unknown preset/);
  });

  it('rejects empty or flag-like shot labels', () => {
    expect(validateLabel('base')).toBe('base');
    expect(() => validateLabel('')).toThrow(/invalid shot label/);
    expect(() => validateLabel('--preset')).toThrow(/invalid shot label/);
  });
});

describe('parseDiffArgs & evaluateDiffOutcome', () => {
  it('defaults to advisory mode (maxMismatchPct = null) and parses --strict / --max-mismatch', () => {
    expect(parseDiffArgs(['cand', 'base'])).toEqual({
      labelA: 'cand',
      labelB: 'base',
      maxMismatchPct: null,
    });
    expect(parseDiffArgs(['cand', 'base', '--strict'])).toEqual({
      labelA: 'cand',
      labelB: 'base',
      maxMismatchPct: 0,
    });
    expect(parseDiffArgs(['--max-mismatch=2.5', 'cand', 'base'])).toEqual({
      labelA: 'cand',
      labelB: 'base',
      maxMismatchPct: 2.5,
    });
    expect(parseDiffArgs(['cand', 'base', '--max-mismatch', '0.75'])).toEqual({
      labelA: 'cand',
      labelB: 'base',
      maxMismatchPct: 0.75,
    });
    expect(() => parseDiffArgs(['only-one'])).toThrow(/requires exactly two labels/);
    expect(() => parseDiffArgs(['a', 'b', '--max-mismatch=-1'])).toThrow(/invalid --max-mismatch/);
    expect(() => parseDiffArgs(['a', 'b', '--unknown'])).toThrow(/unknown diff flag/);
  });

  it('passes non-zero visual diffs in default advisory mode while still failing missing files or explicit thresholds', () => {
    const advisoryDiff = evaluateDiffOutcome({
      labelA: 'cand',
      labelB: 'base',
      worstMismatchPct: 14.25,
      missingPresets: [],
      maxMismatchPct: null,
      outDir: '.shots/diff-cand-vs-base',
    });
    expect(advisoryDiff.ok).toBe(true);
    expect(advisoryDiff.summaryLine).toContain('shots:diff REPORT');
    expect(advisoryDiff.summaryLine).toContain('14.2500%');

    const identical = evaluateDiffOutcome({
      labelA: 'cand',
      labelB: 'base',
      worstMismatchPct: 0,
      missingPresets: [],
      maxMismatchPct: 0,
      outDir: '.shots/diff-cand-vs-base',
    });
    expect(identical.ok).toBe(true);
    expect(identical.summaryLine).toContain('shots:diff OK');

    const strictFail = evaluateDiffOutcome({
      labelA: 'cand',
      labelB: 'base',
      worstMismatchPct: 0.01,
      missingPresets: [],
      maxMismatchPct: 0,
      outDir: '.shots/diff-cand-vs-base',
    });
    expect(strictFail.ok).toBe(false);
    expect(strictFail.summaryLine).toContain('exceeds limit 0.0000%');

    const missingFail = evaluateDiffOutcome({
      labelA: 'cand',
      labelB: 'base',
      worstMismatchPct: 100,
      missingPresets: ['open'],
      maxMismatchPct: null,
      outDir: '.shots/diff-cand-vs-base',
    });
    expect(missingFail.ok).toBe(false);
    expect(missingFail.summaryLine).toContain("missing 1 preset(s) in 'base': open");
  });
});
