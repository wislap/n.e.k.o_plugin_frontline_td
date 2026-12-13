import { describe, expect, it } from 'vitest';
import {
  classifyProbePhase,
  computeSteadyWindowStats,
  defaultBackendsForPlatform,
  evaluateProbeBudgets,
  formatProbeReport,
  parseProbeArgs,
  probeCoverageError,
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
    expect(defaults.coldCache).toBe(false);
    expect(defaults.headed).toBe(false);
    expect(defaults.checkBudgets).toBe(false);
    expect(defaults.useStatic).toBe(false);

    const parsed = parseProbeArgs(
      [
        '--backends=msedge,chromium,msedge,webgl',
        '--json',
        '--strict',
        '--cold-cache',
        '--headed',
        '--check-budgets',
        '--use-static',
        '--out=report.json',
      ],
      'linux',
    );
    expect(parsed.backends).toEqual(['msedge', 'chromium', 'webgl']);
    expect(parsed.json).toBe(true);
    expect(parsed.strict).toBe(true);
    expect(parsed.coldCache).toBe(true);
    expect(parsed.headed).toBe(true);
    expect(parsed.checkBudgets).toBe(true);
    expect(parsed.useStatic).toBe(true);
    expect(parsed.outPath).toBe('report.json');

    expect(() => parseProbeArgs(['--backends=unknown'])).toThrow(/unknown backend/);
    expect(() => parseProbeArgs(['--unknown'])).toThrow(/unknown argument/);
  });

  it('classifies frame timestamps into boot, title-idle, hub, deploy, and post-deploy phases', () => {
    const marks: ProbePhaseMarks = {
      bootDoneMs: 3600,
      titleIdleDoneMs: 4900,
      deployClickMs: 7000,
      simAttachedMs: 10200,
    };
    const checks: Array<readonly [number, ProbePhase]> = [
      [1200, 'boot'],
      [3600, 'boot'],
      [4100, 'title-idle'],
      [4900, 'title-idle'],
      [5400, 'hub'],
      [7000, 'deploy'],
      [10200, 'deploy'],
      [10450, 'post-deploy'],
    ];
    for (const [atMs, expected] of checks) {
      expect(classifyProbePhase(atMs, marks)).toBe(expected);
    }

    const legacyMarks: ProbePhaseMarks = {
      bootDoneMs: 3600,
      deployClickMs: 7000,
      simAttachedMs: 10200,
    };
    expect(classifyProbePhase(4200, legacyMarks)).toBe('hub');
  });

  it('aggregates per-phase stalls, linkProgram counts, top 5 long frames, and skipped runs', () => {
    const raw: RawProbeRun = {
      backend: 'chromium',
      runtime: 'webgl-fallback',
      tTitleMs: 250,
      tBootMs: 4000,
      tHubDetachedMs: 45,
      tDeployMs: 3400,
      marks: { bootDoneMs: 4000, deployClickMs: 7500, simAttachedMs: 10900, battleFrameMs: 8300 },
      frames: [
        { atMs: 1100, dtMs: 350, links: 4 },
        { atMs: 3300, dtMs: 2200, links: 48 },
        { atMs: 3320, dtMs: 20, links: 3 },
        { atMs: 6200, dtMs: 1900, links: 12 },
        { atMs: 8800, dtMs: 1050, links: 9 },
        { atMs: 9900, dtMs: 960, links: 17 },
        { atMs: 10400, dtMs: 430, links: 10 },
        { atMs: 11000, dtMs: 16.8, links: 0 },
      ],
      warnings: ['THREE.WebGPURenderer: WebGPU is not available, running under WebGL2 backend.'],
    };

    const summary: PerfProbeSummary = summarizeProbeRun(raw);
    expect(summary.runtime).toBe('webgl-fallback');
    expect(summary.phases.boot).toMatchObject({
      maxFrameMs: 2200,
      stallTotalMs: 2550,
      linkPrograms: 55,
    });
    expect(summary.phases.hub).toMatchObject({
      maxFrameMs: 1900,
      stallTotalMs: 1900,
      linkPrograms: 12,
    });
    expect(summary.phases.deploy).toMatchObject({
      maxFrameMs: 1050,
      stallTotalMs: 2440,
      linkPrograms: 36,
    });
    expect(summary.tBattleFrameMs).toBe(800);
    expect(summary.phases['post-deploy']).toMatchObject({
      frames: 1,
      p95FrameMs: 16.8,
      p99FrameMs: 16.8,
      maxFrameMs: 16.8,
      stallTotalMs: 0,
    });
    expect(summary.phases['title-idle'].maxFrameMs).toBeNull();
    expect(summary.topFrames.map((f) => f.dtMs)).toEqual([2200, 1900, 1050, 960, 430]);
    expect(evaluateProbeBudgets(summary)).toEqual([]);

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

  it('aggregates WebGPU pipeline/shader counts, ranks top sync labels, and evaluates budgets', () => {
    const cleanWebGpu = summarizeProbeRun({
      backend: 'msedge',
      runtime: 'webgpu',
      tTitleMs: 300,
      tBootMs: 1800,
      tHubDetachedMs: 40,
      tDeployMs: 900,
      marks: { bootDoneMs: 1800, titleIdleDoneMs: 3000, deployClickMs: 4000, simAttachedMs: 4900 },
      frames: [],
      shaderModules: [{ atMs: 900 }, { atMs: 1100 }, { atMs: 4200 }],
      pipelines: [
        ...Array.from({ length: 37 }, (_, i) => ({
          atMs: 900 + i,
          kind: 'sync' as const,
          label: i < 16 ? 'renderPipeline_Bloom_separable' : 'renderPipeline_PMREM_ggx',
        })),
        { atMs: 1200, kind: 'async', label: 'renderPipeline_WarTable_HeroPBR' },
        { atMs: 2100, kind: 'async', label: 'renderPipeline_MToon' },
        { atMs: 4300, kind: 'async', label: 'renderPipeline_FtdStandardNodeMaterial' },
      ],
      warnings: [],
    });
    expect(cleanWebGpu.phases.boot.syncPipelines).toBe(37);
    expect(cleanWebGpu.phases.boot.asyncPipelines).toBe(1);
    expect(cleanWebGpu.phases.boot.shaderModules).toBe(2);
    expect(cleanWebGpu.phases['title-idle'].syncPipelines).toBe(0);
    expect(cleanWebGpu.phases['title-idle'].asyncPipelines).toBe(1);
    expect(cleanWebGpu.phases.deploy.asyncPipelines).toBe(1);
    expect(evaluateProbeBudgets(cleanWebGpu)).toEqual([]);

    const regressed = summarizeProbeRun({
      backend: 'msedge',
      runtime: 'webgpu',
      tTitleMs: 300,
      tBootMs: 5700,
      tHubDetachedMs: 40,
      tDeployMs: 2700,
      marks: { bootDoneMs: 5700, titleIdleDoneMs: 6900, deployClickMs: 8000, simAttachedMs: 10700 },
      frames: [],
      pipelines: [
        ...Array.from({ length: 46 }, (_, i) => ({
          atMs: 1200 + i,
          kind: 'sync' as const,
          label: 'renderPipeline_MeshBasicNodeMaterial',
        })),
        { atMs: 6200, kind: 'sync', label: 'renderPipeline_ShadowMaterial' },
        { atMs: 8900, kind: 'sync', label: 'renderPipeline_WarTable_HeroPBR' },
        { atMs: 8910, kind: 'sync', label: 'renderPipeline_Bloom_highPass' },
      ],
      warnings: [],
    });
    expect(regressed.phases.boot.topSyncLabels).toEqual([
      { label: 'renderPipeline_MeshBasicNodeMaterial', count: 46 },
    ]);
    const codes = evaluateProbeBudgets(regressed).map((v) => v.code);
    expect(codes).toEqual([
      'title-idle-sync-pipelines',
      'boot-scene-sync-pipelines',
      'boot-sync-pipeline-storm',
      'deploy-wartable-recompile',
      'deploy-postprocess-recompile',
    ]);

    const report = formatProbeReport([regressed]);
    expect(report).toContain('WebGPU(B/T/D)');
    expect(report).toContain('46+0/1+0/2+0');
    expect(report).toContain('Top sync WebGPU pipelines by phase:');
    expect(report).toContain('Structural pipeline diagnostics:');
    expect(report).toContain('deploy-wartable-recompile');
  });

  it('normalizes trailing numeric pipeline ids and detects WarTable recompiles beyond rank 5', () => {
    const rankedLow = summarizeProbeRun({
      backend: 'msedge',
      runtime: 'webgpu',
      tTitleMs: 300,
      tBootMs: 1200,
      tHubDetachedMs: 40,
      tDeployMs: 1400,
      marks: { bootDoneMs: 1200, titleIdleDoneMs: 2400, deployClickMs: 3000, simAttachedMs: 4400 },
      frames: [],
      pipelines: [
        { atMs: 500, kind: 'sync', label: 'renderPipeline_MeshBasicNodeMaterial_48' },
        { atMs: 510, kind: 'sync', label: 'renderPipeline_MeshBasicNodeMaterial_49' },
        { atMs: 3500, kind: 'sync', label: 'renderPipeline_LabelA_1' },
        { atMs: 3501, kind: 'sync', label: 'renderPipeline_LabelA_2' },
        { atMs: 3502, kind: 'sync', label: 'renderPipeline_LabelB_1' },
        { atMs: 3503, kind: 'sync', label: 'renderPipeline_LabelB_2' },
        { atMs: 3504, kind: 'sync', label: 'renderPipeline_LabelC_1' },
        { atMs: 3505, kind: 'sync', label: 'renderPipeline_LabelC_2' },
        { atMs: 3506, kind: 'sync', label: 'renderPipeline_LabelD_1' },
        { atMs: 3507, kind: 'sync', label: 'renderPipeline_LabelD_2' },
        { atMs: 3508, kind: 'sync', label: 'renderPipeline_LabelE_1' },
        { atMs: 3509, kind: 'sync', label: 'renderPipeline_LabelE_2' },
        { atMs: 3510, kind: 'sync', label: 'renderPipeline_LabelF_1' },
        { atMs: 3511, kind: 'sync', label: 'renderPipeline_LabelF_2' },
        { atMs: 3520, kind: 'sync', label: 'renderPipeline_WarTable_HeroPBR_42' },
      ],
      warnings: [],
    });

    expect(rankedLow.phases.boot.topSyncLabels).toEqual([
      { label: 'renderPipeline_MeshBasicNodeMaterial', count: 2 },
    ]);
    expect(rankedLow.phases.deploy.topSyncLabels).toHaveLength(5);
    const codes = evaluateProbeBudgets(rankedLow).map((v) => v.code);
    expect(codes).toContain('deploy-wartable-recompile');
  });

  it('computes steady-state Hub/Battle FPS and frame-time percentiles without adding FPS budget violations', () => {
    expect(computeSteadyWindowStats(undefined)).toBeNull();
    expect(computeSteadyWindowStats([])).toBeNull();

    const stats = computeSteadyWindowStats([48, 35, 16.5, 16.7, 16.6, 16.8, 20.0]);
    expect(stats).toEqual({
      fps: 57.7,
      avgFrameMs: 17.32,
      p95FrameMs: 20,
      maxFrameMs: 20,
      frames: 5,
    });

    const summary = summarizeProbeRun({
      backend: 'msedge',
      runtime: 'webgpu',
      deviceLabel: 'intel xe-3lpg',
      bufferSize: '1600x900 (dpr=1)',
      tTitleMs: 320,
      tBootMs: 2600,
      tHubDetachedMs: 42,
      tDeployMs: 2200,
      hubSteadyDtsMs: [30, 22, 12.5, 12.5, 12.5, 12.5, 12.5],
      battleSteadyDtsMs: [60, 45, 50, 50, 50, 50, 50],
      marks: { bootDoneMs: 2600, titleIdleDoneMs: 3800, deployClickMs: 5200, simAttachedMs: 7400 },
      frames: [],
      pipelines: [],
      warnings: [],
    });

    expect(summary.hubSteady?.fps).toBe(80);
    expect(summary.battleSteady?.fps).toBe(20);
    // Steady-state FPS is advisory telemetry, never a hardware-dependent exit-code gate.
    expect(evaluateProbeBudgets(summary)).toEqual([]);

    const report = formatProbeReport([summary]);
    expect(report).toContain('HubFPS');
    expect(report).toContain('BatFPS');
    expect(report).toContain('80.0fps');
    expect(report).toContain('20.0fps');
    expect(report).toContain('Steady-state frame pacing (intel xe-3lpg @ 1600x900 (dpr=1)):');
    expect(report).toContain('hub: 80.0 FPS');
    expect(report).toContain('battle: 20.0 FPS');
  });
});

it('reports absent WebGPU coverage when enforcing budgets or strict backends', () => {
  const opts = { strict: false, checkBudgets: false };
  for (const runtime of ['webgl-fallback', 'unknown', 'skipped'] as const) {
    const run = { backend: 'chromium', runtime } as const;
    expect(probeCoverageError(run, opts)).toBeNull();
    expect(probeCoverageError(run, { ...opts, strict: true })).toContain(runtime);
    expect(probeCoverageError(run, { ...opts, checkBudgets: true })).toContain(runtime);
  }
  expect(
    probeCoverageError({ backend: 'webgl', runtime: 'webgl' }, { ...opts, strict: true }),
  ).toBeNull();
  expect(
    probeCoverageError({ backend: 'chromium', runtime: 'webgpu' }, { ...opts, checkBudgets: true }),
  ).toBeNull();
});
