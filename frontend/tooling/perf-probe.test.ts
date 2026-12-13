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
    expect(defaults.quickStart).toBe(false);
    expect(defaults.checkBudgets).toBe(false);
    expect(defaults.useStatic).toBe(false);

    const parsed = parseProbeArgs(
      [
        '--backends=msedge,chromium,msedge,webgl',
        '--json',
        '--strict',
        '--cold-cache',
        '--headed',
        '--quick-start',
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
    expect(parsed.quickStart).toBe(true);
    expect(parsed.checkBudgets).toBe(true);
    expect(parsed.useStatic).toBe(true);
    expect(parsed.outPath).toBe('report.json');

    expect(() => parseProbeArgs(['--backends=unknown'])).toThrow(/unknown backend/);
    expect(() => parseProbeArgs(['--unknown'])).toThrow(/unknown argument/);
  });

  it('configures a reproducible CSS viewport separately from the device pixel ratio', () => {
    expect(parseProbeArgs([])).toMatchObject({
      viewport: { width: 1600, height: 900 },
      deviceScaleFactor: 1,
    });
    expect(parseProbeArgs(['--viewport=1920x1080', '--dpr=2', '--cold-cache'])).toMatchObject({
      viewport: { width: 1920, height: 1080 },
      deviceScaleFactor: 2,
    });
    expect(parseProbeArgs(['--dpr=1.6']).deviceScaleFactor).toBe(1.6);
    for (const value of ['0x900', '1440p', '800x', '-1x1', '300x0']) {
      expect(() => parseProbeArgs(['--viewport=' + value])).toThrow(/viewport/);
    }
    for (const value of ['', '-1', 'NaN', 'Infinity', '1.5x', '0']) {
      expect(() => parseProbeArgs(['--dpr=' + value])).toThrow(/dpr/);
    }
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

  it('uses browser event times for deployment even when the automation observes the HUD later', () => {
    const summary = summarizeProbeRun({
      backend: 'chromium',
      runtime: 'webgpu',
      marks: {
        titleVisibleMs: 281.8,
        bootDoneMs: 1850.2,
        deployClickMs: 5140.8,
        hubDetachedMs: 5145.7,
        battleFrameMs: 6097.8,
        simAttachedMs: 6571.5,
      },
      frames: [],
      pipelines: [{ atMs: 6590, kind: 'sync', label: 'renderPipeline_GTAO_130' }],
      warnings: [],
    });
    expect(summary).toMatchObject({
      tTitleMs: 282,
      tBootMs: 1850,
      tHubDetachedMs: 5,
      tBattleFrameMs: 957,
      tDeployMs: 1431,
      hudAttachFrameMs: null,
    });
    expect(summary.phases.deploy.syncPipelines).toBe(0);
    expect(summary.phases['post-deploy'].syncPipelines).toBe(1);
    expect(summary.battleSteady).toBeNull();
    expect(summary.hubSteady).toBeNull();
  });

  it('keeps sub-millisecond precision in high refresh steady windows and reports outliers', () => {
    const sample = computeSteadyWindowStats([10, 10, ...Array<number>(97).fill(6.25), 6.9, 8, 21]);
    expect(sample).toMatchObject({
      frames: 100,
      p50FrameMs: 6.25,
      p95FrameMs: 6.25,
      p99FrameMs: 21,
      maxFrameMs: 21,
    });
  });

  it('aggregates per-phase stalls, linkProgram counts, top 5 long frames, and skipped runs', () => {
    const raw: RawProbeRun = {
      backend: 'chromium',
      runtime: 'webgl-fallback',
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

  it('exposes intervals spanning HUD attachment without charging them twice', () => {
    const summary = summarizeProbeRun({
      backend: 'webgl',
      runtime: 'webgl',
      marks: { bootDoneMs: 700, deployClickMs: 1500, simAttachedMs: 2200 },
      frames: [{ atMs: 2550.399999, dtMs: 400.25, links: 12 }],
      warnings: [],
    });
    expect(summary.phases.deploy.frames).toBe(0);
    expect(summary.phases['post-deploy'].frames).toBe(1);
    expect(summary.topFrames[0]).toMatchObject({ startPhase: 'deploy', phase: 'post-deploy' });
    expect(formatProbeReport([summary])).toContain('deploy -> post-deploy');
    expect(formatProbeReport([summary])).not.toContain('2550.399999');
  });

  it('reports the frame spanning HUD mount even below the long-frame cutoff', () => {
    const probe = {
      backend: 'chromium',
      marks: { bootDoneMs: 100, deployClickMs: 200, simAttachedMs: 600 },
      frames: [
        { atMs: 592, dtMs: 10, links: 0 },
        { atMs: 625.5, dtMs: 33.5, links: 0 },
        { atMs: 664, dtMs: 38.5, links: 0 },
      ],
      warnings: [],
    } as const;
    const summary = summarizeProbeRun(probe);
    expect(summary.topFrames).toEqual([]);
    expect(summary.phases.deploy.maxFrameMs).toBe(10);
    expect(summary.phases['post-deploy'].maxFrameMs).toBe(38.5);
    expect(summary.hudAttachFrameMs).toBe(33.5);
    expect(formatProbeReport([summary])).toContain('HUD mount frame: 33.50ms');
    expect(
      summarizeProbeRun({ ...probe, frames: probe.frames.slice(2) }).hudAttachFrameMs,
    ).toBeNull();
    expect(
      summarizeProbeRun({ ...probe, marks: { ...probe.marks, simAttachedMs: 592 } })
        .hudAttachFrameMs,
    ).toBe(10);
  });

  it('aggregates WebGPU pipeline/shader counts, ranks top sync labels, and evaluates budgets', () => {
    const cleanWebGpu = summarizeProbeRun({
      backend: 'msedge',
      runtime: 'webgpu',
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

  it('flags synchronous GTAO rebuilds on the first battle frame and during tactical warmup', () => {
    const summary = summarizeProbeRun({
      backend: 'chromium',
      runtime: 'webgpu',
      marks: { bootDoneMs: 1800, deployClickMs: 4000, simAttachedMs: 5400 },
      frames: [],
      pipelines: [
        { atMs: 1450, kind: 'sync', label: 'renderPipeline_GTAO_130' },
        { atMs: 5200, kind: 'sync', label: 'renderPipeline_GTAO_130' },
        { atMs: 5460, kind: 'sync', label: 'renderPipeline_GTAO_130' },
      ],
      warnings: [],
    });
    expect(evaluateProbeBudgets(summary).map((violation) => violation.code)).toEqual([
      'deploy-postprocess-recompile',
      'post-deploy-postprocess-recompile',
    ]);
  });

  it('normalizes trailing numeric pipeline ids and detects WarTable recompiles beyond rank 5', () => {
    const rankedLow = summarizeProbeRun({
      backend: 'msedge',
      runtime: 'webgpu',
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
      p50FrameMs: 16.7,
      p95FrameMs: 20,
      p99FrameMs: 20,
      maxFrameMs: 20,
      frames: 5,
    });

    const summary = summarizeProbeRun({
      backend: 'msedge',
      runtime: 'webgpu',
      deviceLabel: 'intel xe-3lpg',
      bufferSize: '1600x900 (dpr=1)',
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
