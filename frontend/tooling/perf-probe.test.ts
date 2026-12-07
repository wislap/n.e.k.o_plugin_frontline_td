import { describe, expect, it } from 'vitest';
import {
  classifyProbePhase,
  defaultBackendsForPlatform,
  formatProbeReport,
  parseProbeArgs,
  summarizeProbeRun,
  type PerfProbeCliOptions,
  type PerfProbeSummary,
  type ProbePhase,
  type ProbePhaseMarks,
  type RawProbeRun,
} from './perf-probe.ts';

describe('perf-probe CLI and aggregation helpers', () => {
  it('parses default backends per platform and custom flags', () => {
    expect(defaultBackendsForPlatform('win32')).toEqual(['chromium', 'msedge']);
    expect(defaultBackendsForPlatform('linux')).toEqual(['chromium']);

    const defaults: PerfProbeCliOptions = parseProbeArgs([], 'win32');
    expect(defaults.backends).toEqual(['chromium', 'msedge']);
    expect(defaults.json).toBe(false);
    expect(defaults.strict).toBe(false);
    expect(defaults.outPath).toBeNull();

    const parsed = parseProbeArgs(
      ['--backends=msedge,chromium,msedge,webgl', '--json', '--strict', '--out=report.json'],
      'linux',
    );
    expect(parsed.backends).toEqual(['msedge', 'chromium', 'webgl']);
    expect(parsed.json).toBe(true);
    expect(parsed.strict).toBe(true);
    expect(parsed.outPath).toBe('report.json');

    expect(() => parseProbeArgs(['--backends=unknown'])).toThrow(/unknown backend/);
    expect(() => parseProbeArgs(['--unknown'])).toThrow(/unknown argument/);
  });

  it('classifies frame timestamps into boot, hub, deploy, and post-deploy phases', () => {
    const marks: ProbePhaseMarks = {
      bootDoneMs: 3600,
      deployClickMs: 7000,
      simAttachedMs: 10200,
    };
    const checks: Array<readonly [number, ProbePhase]> = [
      [1200, 'boot'],
      [3600, 'boot'],
      [5400, 'hub'],
      [7000, 'deploy'],
      [10200, 'deploy'],
      [10450, 'post-deploy'],
    ];
    for (const [atMs, expected] of checks) {
      expect(classifyProbePhase(atMs, marks)).toBe(expected);
    }
  });

  it('aggregates per-phase stalls, linkProgram counts, top 5 long frames, and skipped runs', () => {
    const raw: RawProbeRun = {
      backend: 'chromium',
      runtime: 'webgl-fallback',
      tTitleMs: 250,
      tBootMs: 4000,
      tHubDetachedMs: 45,
      tDeployMs: 3400,
      marks: { bootDoneMs: 4000, deployClickMs: 7500, simAttachedMs: 10900 },
      frames: [
        { atMs: 1100, dtMs: 350, links: 4 },
        { atMs: 3300, dtMs: 2200, links: 48 },
        { atMs: 3320, dtMs: 20, links: 3 },
        { atMs: 6200, dtMs: 1900, links: 12 },
        { atMs: 8800, dtMs: 1050, links: 9 },
        { atMs: 9900, dtMs: 960, links: 17 },
        { atMs: 10400, dtMs: 430, links: 10 },
      ],
      warnings: ['THREE.WebGPURenderer: WebGPU is not available, running under WebGL2 backend.'],
    };

    const summary: PerfProbeSummary = summarizeProbeRun(raw);
    expect(summary.runtime).toBe('webgl-fallback');
    expect(summary.phases.boot).toEqual({
      maxFrameMs: 2200,
      stallTotalMs: 2550,
      linkPrograms: 55,
    });
    expect(summary.phases.hub).toEqual({
      maxFrameMs: 1900,
      stallTotalMs: 1900,
      linkPrograms: 12,
    });
    expect(summary.phases.deploy).toEqual({
      maxFrameMs: 1050,
      stallTotalMs: 2440,
      linkPrograms: 36,
    });
    expect(summary.topFrames.map((f) => f.dtMs)).toEqual([2200, 1900, 1050, 960, 430]);

    const skipped = summarizeProbeRun({
      backend: 'msedge',
      skippedReason: 'browser channel msedge not installed',
      tTitleMs: null,
      tBootMs: null,
      tHubDetachedMs: null,
      tDeployMs: null,
      marks: { bootDoneMs: null, deployClickMs: null, simAttachedMs: null },
      frames: [],
      warnings: [],
    });
    expect(skipped.runtime).toBe('skipped');
    expect(skipped.topFrames).toEqual([]);

    const report = formatProbeReport([summary, skipped]);
    expect(report).toContain('Frontline TD Perf Probe Attribution');
    expect(report).toContain('webgl-fallback');
    expect(report).toContain('55/36');
    expect(report).toContain('msedge      skipped');
    expect(report).toContain('[chromium] Top long frames');
  });
});
