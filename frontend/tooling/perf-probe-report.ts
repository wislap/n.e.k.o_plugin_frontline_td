export type ProbeBackendId = 'chromium' | 'msedge' | 'chrome' | 'webgl';
export type ProbePhase = 'boot' | 'title-idle' | 'hub' | 'deploy' | 'post-deploy';
export type ProbeRuntimeKind = 'webgpu' | 'webgl-fallback' | 'webgl' | 'skipped' | 'unknown';

export interface ProbePhaseMarks {
  readonly titleVisibleMs?: number | null;
  readonly hubDetachedMs?: number | null;
  readonly bootDoneMs: number | null;
  readonly titleIdleDoneMs?: number | null | undefined;
  readonly deployClickMs: number | null;
  readonly simAttachedMs: number | null;
  readonly battleFrameMs?: number | null;
}

export interface ProbeFrameSample {
  readonly atMs: number;
  readonly dtMs: number;
  readonly links: number;
}

export interface ProbePipelineSample {
  readonly atMs: number;
  readonly kind: 'sync' | 'async';
  readonly label: string;
}

export interface ProbeShaderSample {
  readonly atMs: number;
}

export interface SteadyFrameWindowStats {
  readonly fps: number;
  readonly avgFrameMs: number;
  readonly p50FrameMs: number;
  readonly p99FrameMs: number;
  readonly p95FrameMs: number;
  readonly maxFrameMs: number;
  readonly frames: number;
}

export interface CameraSwitchSample {
  readonly sinceHudMs: number;
  readonly maxFrameMs: number;
  readonly syncPipelines: number;
  readonly links: number;
}

export interface RawProbeRun {
  readonly tacticalSwitches?: readonly CameraSwitchSample[];
  readonly backend: ProbeBackendId;
  readonly skippedReason?: string | undefined;
  readonly runtime?: Exclude<ProbeRuntimeKind, 'skipped'> | undefined;
  readonly deviceLabel?: string | null | undefined;
  readonly bufferSize?: string | null | undefined;
  readonly hubSteadyDtsMs?: readonly number[] | undefined;
  readonly battleSteadyDtsMs?: readonly number[] | undefined;
  readonly marks: ProbePhaseMarks;
  readonly frames: readonly ProbeFrameSample[];
  readonly pipelines?: readonly ProbePipelineSample[] | undefined;
  readonly shaderModules?: readonly ProbeShaderSample[] | undefined;
  readonly warnings: readonly string[];
}

interface SyncLabelCount {
  readonly label: string;
  readonly count: number;
}

interface PhaseFrameStats {
  readonly frames: number;
  readonly p95FrameMs: number | null;
  readonly p99FrameMs: number | null;
  readonly maxFrameMs: number | null;
  readonly stallTotalMs: number;
  readonly linkPrograms: number;
  readonly shaderModules: number;
  readonly syncPipelines: number;
  readonly asyncPipelines: number;
  readonly syncLabels: readonly SyncLabelCount[];
  readonly topSyncLabels: readonly SyncLabelCount[];
}

interface TaggedProbeFrame extends ProbeFrameSample {
  readonly startPhase: ProbePhase;
  readonly phase: ProbePhase;
}

export interface PerfProbeSummary {
  readonly tacticalSwitches: readonly CameraSwitchSample[];
  readonly backend: ProbeBackendId;
  readonly runtime: ProbeRuntimeKind;
  readonly skippedReason: string | null;
  readonly deviceLabel: string | null;
  readonly bufferSize: string | null;
  readonly tTitleMs: number | null;
  readonly tBootMs: number | null;
  readonly tHubDetachedMs: number | null;
  readonly tDeployMs: number | null;
  readonly tBattleFrameMs: number | null;
  readonly hudAttachFrameMs: number | null;
  readonly hubSteady: SteadyFrameWindowStats | null;
  readonly battleSteady: SteadyFrameWindowStats | null;
  readonly phases: Record<ProbePhase, PhaseFrameStats>;
  readonly topFrames: readonly TaggedProbeFrame[];
  readonly warnings: readonly string[];
}

export interface ProbeBudgetViolation {
  readonly code: string;
  readonly message: string;
}

const TOP_FRAME_LIMIT = 5;
const TOP_SYNC_LABEL_LIMIT = 5;
// Three.js r187 compiles ~34-38 inherent non-compileAsync internal pipelines
// (PMREM, Bloom, SMAA, GTAO, RTT, ShadowMaterial) on steady_frame behind the
// opaque LoadingOverlay; anything above 45 indicates unexpected internal bloat,
// while any scene mesh compiling synchronously violates BOOT_SCENE_MATERIAL_LABEL_RE.
const BOOT_SYNC_PIPELINE_LIMIT = 45;
const BOOT_SCENE_MATERIAL_LABEL_RE =
  /^renderPipeline_(?:WarTable_|MeshBasic|MeshStandard|MeshPhysical|MeshLambert|MToon|FtdStandard|ScatterStandard)/;
const PHASES: readonly ProbePhase[] = ['boot', 'title-idle', 'hub', 'deploy', 'post-deploy'];

export function classifyProbePhase(atMs: number, marks: ProbePhaseMarks): ProbePhase {
  if (marks.bootDoneMs === null || atMs <= marks.bootDoneMs) {
    return 'boot';
  }
  const titleIdleEnd = marks.titleIdleDoneMs ?? null;
  if (
    titleIdleEnd !== null &&
    atMs <= titleIdleEnd &&
    (marks.deployClickMs === null || atMs < marks.deployClickMs)
  ) {
    return 'title-idle';
  }
  if (marks.deployClickMs === null || atMs < marks.deployClickMs) {
    return 'hub';
  }
  if (marks.simAttachedMs === null || atMs <= marks.simAttachedMs) {
    return 'deploy';
  }
  return 'post-deploy';
}

interface MutablePhaseBucket {
  readonly durations: number[];
  stallTotalMs: number;
  linkPrograms: number;
  shaderModules: number;
  syncPipelines: number;
  asyncPipelines: number;
  readonly syncLabelCounts: Map<string, number>;
}

function emptyBucket(): MutablePhaseBucket {
  return {
    durations: [],
    stallTotalMs: 0,
    linkPrograms: 0,
    shaderModules: 0,
    syncPipelines: 0,
    asyncPipelines: 0,
    syncLabelCounts: new Map<string, number>(),
  };
}

function normalizePipelineLabel(label: string): string {
  // Three.js appends per-RenderPipeline numeric ids (e.g. `_48`, `_159`) to
  // shader pipeline labels; strip the instance suffix for material grouping.
  return label.replace(/_\d+$/, '');
}

function emptyPhaseStats(): PhaseFrameStats {
  return freezeBucket(emptyBucket());
}

function freezeBucket(bucket: MutablePhaseBucket): PhaseFrameStats {
  const syncLabels = [...bucket.syncLabelCounts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const samples = bucket.durations.sort((a, b) => a - b);
  const percentile = (p: number) => samples[Math.floor(samples.length * p)] ?? null;
  return {
    frames: samples.length,
    p95FrameMs: percentile(0.95),
    p99FrameMs: percentile(0.99),
    maxFrameMs: samples.at(-1) ?? null,
    stallTotalMs: bucket.stallTotalMs,
    linkPrograms: bucket.linkPrograms,
    shaderModules: bucket.shaderModules,
    syncPipelines: bucket.syncPipelines,
    asyncPipelines: bucket.asyncPipelines,
    syncLabels,
    topSyncLabels: syncLabels.slice(0, TOP_SYNC_LABEL_LIMIT),
  };
}

export function computeSteadyWindowStats(
  rawDeltasMs: readonly number[] | undefined,
): SteadyFrameWindowStats | null {
  if (rawDeltasMs === undefined) {
    return null;
  }
  const finite = rawDeltasMs.filter((dt) => Number.isFinite(dt) && dt > 0);
  const trimmed = finite.length > 4 ? finite.slice(2) : finite;
  if (trimmed.length === 0) {
    return null;
  }
  const sorted = [...trimmed].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const avg = sum / sorted.length;
  const percentile = (p: number) =>
    Math.round((sorted[Math.floor(sorted.length * p)] ?? avg) * 100) / 100;
  const max = sorted[sorted.length - 1] ?? avg;
  return {
    fps: Math.round((1000 / Math.max(0.01, avg)) * 10) / 10,
    avgFrameMs: Math.round(avg * 100) / 100,
    p50FrameMs: percentile(0.5),
    p95FrameMs: percentile(0.95),
    p99FrameMs: percentile(0.99),
    maxFrameMs: Math.round(max * 100) / 100,
    frames: trimmed.length,
  };
}

export function summarizeProbeRun(raw: RawProbeRun): PerfProbeSummary {
  if (raw.skippedReason !== undefined) {
    return {
      backend: raw.backend,
      runtime: 'skipped',
      tacticalSwitches: [],
      skippedReason: raw.skippedReason,
      deviceLabel: null,
      bufferSize: null,
      tTitleMs: null,
      tBootMs: null,
      tHubDetachedMs: null,
      tDeployMs: null,
      tBattleFrameMs: null,
      hudAttachFrameMs: null,
      hubSteady: null,
      battleSteady: null,
      phases: {
        boot: emptyPhaseStats(),
        'title-idle': emptyPhaseStats(),
        hub: emptyPhaseStats(),
        deploy: emptyPhaseStats(),
        'post-deploy': emptyPhaseStats(),
      },
      topFrames: [],
      warnings: raw.warnings,
    };
  }

  const buckets: Record<ProbePhase, MutablePhaseBucket> = {
    boot: emptyBucket(),
    'title-idle': emptyBucket(),
    hub: emptyBucket(),
    deploy: emptyBucket(),
    'post-deploy': emptyBucket(),
  };

  const tagged: TaggedProbeFrame[] = [];
  for (const frame of raw.frames) {
    const phase = classifyProbePhase(frame.atMs, raw.marks);
    const bucket = buckets[phase];
    bucket.durations.push(frame.dtMs);
    if (frame.dtMs >= 80) {
      bucket.stallTotalMs += frame.dtMs;
    }
    bucket.linkPrograms += frame.links;
    // Aggregate each interval once, at its end. The start distinguishes a
    // first-draw stall that straddles HUD attachment from later battle work.
    const startPhase = classifyProbePhase(frame.atMs - frame.dtMs, raw.marks);
    tagged.push({ ...frame, startPhase, phase });
  }

  for (const shader of raw.shaderModules ?? []) {
    const phase = classifyProbePhase(shader.atMs, raw.marks);
    buckets[phase].shaderModules += 1;
  }

  for (const pipe of raw.pipelines ?? []) {
    const phase = classifyProbePhase(pipe.atMs, raw.marks);
    const bucket = buckets[phase];
    if (pipe.kind === 'sync') {
      bucket.syncPipelines += 1;
      const normalized = normalizePipelineLabel(pipe.label);
      bucket.syncLabelCounts.set(normalized, (bucket.syncLabelCounts.get(normalized) ?? 0) + 1);
    } else {
      bucket.asyncPipelines += 1;
    }
  }

  const phases: Record<ProbePhase, PhaseFrameStats> = {
    boot: freezeBucket(buckets.boot),
    'title-idle': freezeBucket(buckets['title-idle']),
    hub: freezeBucket(buckets.hub),
    deploy: freezeBucket(buckets.deploy),
    'post-deploy': freezeBucket(buckets['post-deploy']),
  };

  const topFrames = [...tagged]
    .filter((frame) => frame.dtMs >= 80)
    .sort((a, b) => b.dtMs - a.dtMs || b.links - a.links)
    .slice(0, TOP_FRAME_LIMIT);

  // All milestones are captured on the page's monotonic clock. Playwright
  // may observe them much later, especially during a cold deployment.
  const { titleVisibleMs, bootDoneMs, hubDetachedMs, deployClickMs, simAttachedMs, battleFrameMs } =
    raw.marks;
  // HUD layout can stall the first post-deploy callback even when that
  // interval is below the long-frame cutoff. Keep the phase totals intact.
  const hudFrame =
    simAttachedMs === null
      ? undefined
      : raw.frames.find(
          (frame) => frame.atMs >= simAttachedMs && frame.atMs - frame.dtMs < simAttachedMs,
        );
  const sinceDeploy = (end: number | null | undefined) =>
    end == null || deployClickMs === null ? null : Math.round(end - deployClickMs);

  return {
    backend: raw.backend,
    runtime: raw.runtime ?? 'unknown',
    tacticalSwitches: raw.tacticalSwitches ?? [],
    skippedReason: null,
    deviceLabel: raw.deviceLabel ?? null,
    bufferSize: raw.bufferSize ?? null,
    tTitleMs: titleVisibleMs == null ? null : Math.round(titleVisibleMs),
    tBootMs: bootDoneMs === null ? null : Math.round(bootDoneMs),
    tHubDetachedMs: sinceDeploy(hubDetachedMs),
    tDeployMs: sinceDeploy(simAttachedMs),
    tBattleFrameMs: sinceDeploy(battleFrameMs),
    hudAttachFrameMs: hudFrame?.dtMs ?? null,
    hubSteady: computeSteadyWindowStats(raw.hubSteadyDtsMs),
    battleSteady: computeSteadyWindowStats(raw.battleSteadyDtsMs),
    phases,
    topFrames,
    warnings: raw.warnings,
  };
}

export function evaluateProbeBudgets(summary: PerfProbeSummary): readonly ProbeBudgetViolation[] {
  if (summary.runtime !== 'webgpu') {
    return [];
  }
  const violations: ProbeBudgetViolation[] = [];
  if (summary.phases['title-idle'].syncPipelines > 0) {
    violations.push({
      code: 'title-idle-sync-pipelines',
      message: `title-idle triggered ${summary.phases['title-idle'].syncPipelines} synchronous WebGPU pipeline compilation(s)`,
    });
  }
  const bootSceneSync = summary.phases.boot.syncLabels.filter((entry) =>
    BOOT_SCENE_MATERIAL_LABEL_RE.test(entry.label),
  );
  if (bootSceneSync.length > 0) {
    violations.push({
      code: 'boot-scene-sync-pipelines',
      message: `boot synchronously compiled scene material(s) outside async prewarm: ${bootSceneSync.map((e) => `${e.label}x${e.count}`).join(', ')}`,
    });
  }
  if (summary.phases.boot.syncPipelines > BOOT_SYNC_PIPELINE_LIMIT) {
    violations.push({
      code: 'boot-sync-pipeline-storm',
      message: `boot compiled ${summary.phases.boot.syncPipelines} synchronous WebGPU pipelines (limit ${BOOT_SYNC_PIPELINE_LIMIT})`,
    });
  }
  for (const phase of ['deploy', 'post-deploy'] as const) {
    const labels = summary.phases[phase].syncLabels;
    const hubLabels = labels.filter((entry) => /^renderPipeline_WarTable_/.test(entry.label));
    if (hubLabels.length > 0) {
      violations.push({
        code: `${phase}-wartable-recompile`,
        message: `${phase} synchronously recompiled Hub materials: ${hubLabels.map((e) => `${e.label}x${e.count}`).join(', ')}`,
      });
    }
    const postLabels = labels.filter((entry) =>
      /^renderPipeline_(?:GTAO$|SMAANode\.|Bloom_(?:highPass|comp))/.test(entry.label),
    );
    if (postLabels.length > 0) {
      violations.push({
        code: `${phase}-postprocess-recompile`,
        message: `${phase} synchronously recompiled post-process pipelines: ${postLabels.map((e) => `${e.label}x${e.count}`).join(', ')}`,
      });
    }
  }
  return violations;
}

function fmtMs(value: number | null): string {
  return value === null ? '-' : `${Math.round(value)}ms`;
}

function fmtWebGpuPhase(stats: PhaseFrameStats): string {
  return `${stats.syncPipelines}+${stats.asyncPipelines}`;
}

function fmtFps(stats: SteadyFrameWindowStats | null): string {
  return stats === null ? '-' : `${stats.fps.toFixed(1)}fps`;
}

function fmtSteadyDetail(label: string, stats: SteadyFrameWindowStats | null): string {
  if (stats === null) {
    return `${label}: not sampled`;
  }
  return `${label}: ${stats.fps.toFixed(1)} FPS (avg ${stats.avgFrameMs.toFixed(2)}ms, p50 ${stats.p50FrameMs.toFixed(2)}ms, p95 ${stats.p95FrameMs.toFixed(2)}ms, p99 ${stats.p99FrameMs.toFixed(2)}ms, max ${stats.maxFrameMs.toFixed(2)}ms, n=${stats.frames})`;
}

export function formatProbeReport(summaries: readonly PerfProbeSummary[]): string {
  const lines: string[] = [];
  lines.push('=== Frontline TD Perf Probe Attribution ===');
  const header = [
    'Backend'.padEnd(10),
    'Runtime'.padEnd(15),
    'Title'.padStart(8),
    'Boot'.padStart(9),
    'Deploy'.padStart(9),
    'HubFPS'.padStart(9),
    'BatFPS'.padStart(9),
    'BootMax'.padStart(9),
    'DeployMax'.padStart(10),
    'Links(B/D)'.padStart(12),
    'WebGPU(B/T/D)'.padStart(20),
  ].join('  ');
  lines.push(header);
  lines.push('-'.repeat(header.length));

  for (const s of summaries) {
    if (s.runtime === 'skipped') {
      lines.push(
        `${s.backend.padEnd(10)}  ${'skipped'.padEnd(15)}  reason: ${s.skippedReason ?? 'unavailable'}`,
      );
      continue;
    }
    const linksLabel = `${s.phases.boot.linkPrograms}/${s.phases.deploy.linkPrograms}`;
    const webgpuLabel =
      s.runtime === 'webgpu'
        ? `${fmtWebGpuPhase(s.phases.boot)}/${fmtWebGpuPhase(s.phases['title-idle'])}/${fmtWebGpuPhase(s.phases.deploy)}`
        : '-';
    lines.push(
      [
        s.backend.padEnd(10),
        s.runtime.padEnd(15),
        fmtMs(s.tTitleMs).padStart(8),
        fmtMs(s.tBootMs).padStart(9),
        fmtMs(s.tDeployMs).padStart(9),
        fmtFps(s.hubSteady).padStart(9),
        fmtFps(s.battleSteady).padStart(9),
        fmtMs(s.phases.boot.maxFrameMs).padStart(9),
        fmtMs(s.phases.deploy.maxFrameMs).padStart(10),
        linksLabel.padStart(12),
        webgpuLabel.padStart(20),
      ].join('  '),
    );
  }

  for (const s of summaries) {
    if (s.runtime === 'skipped') {
      continue;
    }
    lines.push('');
    if (s.hubSteady !== null || s.battleSteady !== null || s.deviceLabel !== null) {
      const ctxParts = [s.deviceLabel, s.bufferSize].filter(
        (v): v is string => v !== null && v !== '',
      );
      const ctxSuffix = ctxParts.length > 0 ? ` (${ctxParts.join(' @ ')})` : '';
      lines.push(`[${s.backend}] Steady-state frame pacing${ctxSuffix}:`);
      lines.push(
        `  ${fmtSteadyDetail('hub', s.hubSteady)} | ${fmtSteadyDetail('battle', s.battleSteady)}`,
      );
    }
    const mountFrame = s.hudAttachFrameMs === null ? '-' : `${s.hudAttachFrameMs.toFixed(2)}ms`;
    lines.push(
      `[${s.backend}] Deploy to first battle draw: ${fmtMs(s.tBattleFrameMs)} | HUD: ${fmtMs(s.tDeployMs)} | HUD mount frame: ${mountFrame}`,
    );
    for (const phase of PHASES) {
      const p = s.phases[phase];
      lines.push(
        `  ${phase}: n=${p.frames}, p95=${fmtMs(p.p95FrameMs)}, p99=${fmtMs(p.p99FrameMs)}, max=${fmtMs(p.maxFrameMs)}`,
      );
    }
    for (const [index, sample] of s.tacticalSwitches.entries()) {
      lines.push(
        `  Tactical entry ${index + 1}: HUD +${fmtMs(sample.sinceHudMs)}, max RAF gap=${sample.maxFrameMs.toFixed(2)}ms, sync pipelines=${sample.syncPipelines}, links=${sample.links}`,
      );
    }
    lines.push(`[${s.backend}] Top long frames (${s.runtime}):`);
    if (s.topFrames.length === 0) {
      lines.push('  (no frames >= 80ms)');
    } else {
      for (const frame of s.topFrames) {
        const phase =
          frame.startPhase === frame.phase ? frame.phase : `${frame.startPhase} -> ${frame.phase}`;
        lines.push(
          `  at ${frame.atMs.toFixed(1).padStart(8)}ms | dt ${frame.dtMs.toFixed(2).padStart(7)}ms | phase ${phase.padEnd(11)} | links ${frame.links}`,
        );
      }
    }
    if (s.warnings.length > 0) {
      lines.push(`  warnings: ${s.warnings.slice(0, 3).join(' | ')}`);
    }

    const syncPhases = PHASES.filter((phase) => s.phases[phase].syncPipelines > 0);
    if (syncPhases.length > 0) {
      lines.push(`[${s.backend}] Top sync WebGPU pipelines by phase:`);
      for (const phase of syncPhases) {
        const stats = s.phases[phase];
        const detail = stats.topSyncLabels.map((e) => `${e.label}(${e.count})`).join(', ');
        lines.push(
          `  [${phase}] sync=${stats.syncPipelines}, async=${stats.asyncPipelines}, shaders=${stats.shaderModules}: ${detail}`,
        );
      }
    }

    const violations = evaluateProbeBudgets(s);
    if (violations.length > 0) {
      lines.push(`[${s.backend}] Structural pipeline diagnostics:`);
      for (const v of violations) {
        lines.push(`  - [${v.code}] ${v.message}`);
      }
    }
  }

  return lines.join('\n');
}
