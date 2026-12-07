/**
 * perf-probe: dual-backend startup and deploy-to-battle attribution probe.
 *
 * Measures Title visibility, Cold Boot completion, and Hub -> WarTable -> Deploy
 * milestones against the built static/ bundle via vite preview, pairing per-phase
 * RAF long frames (>= 80ms) with WebGL2 gl.linkProgram counts and GPU backend info.
 *
 * Usage:
 *   npm run perf:probe
 *   node tooling/perf-probe.ts --backends=chromium,msedge --json
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type LaunchOptions } from '@playwright/test';
import { chromiumGlArgs } from './browser-gl.ts';
import { killProcessTree } from './shots.ts';

const FRONTEND_ROOT = path.resolve(import.meta.dirname, '..');
const STATIC_INDEX = path.resolve(FRONTEND_ROOT, '..', 'static', 'index.html');
const VITE_BIN = path.join(FRONTEND_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const SERVER_TIMEOUT_MS = 30_000;
const STEP_TIMEOUT_MS = 30_000;
const TOP_FRAME_LIMIT = 5;

export type ProbeBackendId = 'chromium' | 'msedge' | 'chrome' | 'webgl';
export type ProbePhase = 'boot' | 'hub' | 'deploy' | 'post-deploy';
type ProbeRuntimeKind = 'webgpu' | 'webgl-fallback' | 'webgl' | 'skipped' | 'unknown';

export interface PerfProbeCliOptions {
  readonly backends: readonly ProbeBackendId[];
  readonly json: boolean;
  readonly strict: boolean;
  readonly outPath: string | null;
}

export interface ProbePhaseMarks {
  readonly bootDoneMs: number | null;
  readonly deployClickMs: number | null;
  readonly simAttachedMs: number | null;
}

interface ProbeFrameSample {
  readonly atMs: number;
  readonly dtMs: number;
  readonly links: number;
}

export interface RawProbeRun {
  readonly backend: ProbeBackendId;
  readonly skippedReason?: string | undefined;
  readonly runtime?: Exclude<ProbeRuntimeKind, 'skipped'> | undefined;
  readonly tTitleMs: number | null;
  readonly tBootMs: number | null;
  readonly tHubDetachedMs: number | null;
  readonly tDeployMs: number | null;
  readonly marks: ProbePhaseMarks;
  readonly frames: readonly ProbeFrameSample[];
  readonly warnings: readonly string[];
}

interface PhaseFrameStats {
  readonly maxFrameMs: number;
  readonly stallTotalMs: number;
  readonly linkPrograms: number;
}

interface TaggedProbeFrame extends ProbeFrameSample {
  readonly phase: ProbePhase;
}

export interface PerfProbeSummary {
  readonly backend: ProbeBackendId;
  readonly runtime: ProbeRuntimeKind;
  readonly skippedReason: string | null;
  readonly tTitleMs: number | null;
  readonly tBootMs: number | null;
  readonly tHubDetachedMs: number | null;
  readonly tDeployMs: number | null;
  readonly phases: Record<ProbePhase, PhaseFrameStats>;
  readonly topFrames: readonly TaggedProbeFrame[];
  readonly warnings: readonly string[];
}

interface RawBrowserDiag {
  readonly frames: readonly ProbeFrameSample[];
  readonly marks: ProbePhaseMarks;
  readonly hasWebGpu: boolean;
  readonly adapterFallback: boolean;
}

const VALID_BACKENDS = new Set<string>(['chromium', 'msedge', 'chrome', 'webgl']);

function isProbeBackendId(value: string): value is ProbeBackendId {
  return VALID_BACKENDS.has(value);
}

export function defaultBackendsForPlatform(
  platform: NodeJS.Platform = process.platform,
): readonly ProbeBackendId[] {
  return platform === 'win32' ? ['chromium', 'msedge'] : ['chromium'];
}

export function parseProbeArgs(
  argv: readonly string[],
  platform: NodeJS.Platform = process.platform,
): PerfProbeCliOptions {
  let backends: readonly ProbeBackendId[] = defaultBackendsForPlatform(platform);
  let json = false;
  let strict = false;
  let outPath: string | null = null;

  for (const arg of argv) {
    if (arg === '--json') {
      json = true;
    } else if (arg === '--strict') {
      strict = true;
    } else if (arg.startsWith('--backends=')) {
      const raw = arg.slice('--backends='.length);
      const parsed = raw
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '');
      if (parsed.length === 0) {
        throw new Error('--backends requires at least one backend id');
      }
      const next: ProbeBackendId[] = [];
      for (const item of parsed) {
        if (!isProbeBackendId(item)) {
          throw new Error(
            `unknown backend '${item}' (expected one of chromium, msedge, chrome, webgl)`,
          );
        }
        if (!next.includes(item)) {
          next.push(item);
        }
      }
      backends = next;
    } else if (arg.startsWith('--out=')) {
      const value = arg.slice('--out='.length).trim();
      if (value === '') {
        throw new Error('--out requires a non-empty file path');
      }
      outPath = value;
    } else {
      throw new Error(`unknown argument '${arg}'`);
    }
  }

  return { backends, json, strict, outPath };
}

export function classifyProbePhase(atMs: number, marks: ProbePhaseMarks): ProbePhase {
  if (marks.bootDoneMs === null || atMs <= marks.bootDoneMs) {
    return 'boot';
  }
  if (marks.deployClickMs === null || atMs < marks.deployClickMs) {
    return 'hub';
  }
  if (marks.simAttachedMs === null || atMs <= marks.simAttachedMs) {
    return 'deploy';
  }
  return 'post-deploy';
}

function emptyPhaseStats(): PhaseFrameStats {
  return { maxFrameMs: 0, stallTotalMs: 0, linkPrograms: 0 };
}

export function summarizeProbeRun(raw: RawProbeRun): PerfProbeSummary {
  const phases: Record<
    ProbePhase,
    { maxFrameMs: number; stallTotalMs: number; linkPrograms: number }
  > = {
    boot: emptyPhaseStats(),
    hub: emptyPhaseStats(),
    deploy: emptyPhaseStats(),
    'post-deploy': emptyPhaseStats(),
  };

  if (raw.skippedReason !== undefined) {
    return {
      backend: raw.backend,
      runtime: 'skipped',
      skippedReason: raw.skippedReason,
      tTitleMs: null,
      tBootMs: null,
      tHubDetachedMs: null,
      tDeployMs: null,
      phases,
      topFrames: [],
      warnings: raw.warnings,
    };
  }

  const tagged: TaggedProbeFrame[] = [];
  for (const frame of raw.frames) {
    const phase = classifyProbePhase(frame.atMs, raw.marks);
    const bucket = phases[phase];
    if (frame.dtMs > bucket.maxFrameMs) {
      bucket.maxFrameMs = frame.dtMs;
    }
    if (frame.dtMs >= 80) {
      bucket.stallTotalMs += frame.dtMs;
    }
    bucket.linkPrograms += frame.links;
    tagged.push({ ...frame, phase });
  }

  const topFrames = [...tagged]
    .filter((frame) => frame.dtMs >= 80)
    .sort((a, b) => b.dtMs - a.dtMs || b.links - a.links)
    .slice(0, TOP_FRAME_LIMIT);

  return {
    backend: raw.backend,
    runtime: raw.runtime ?? 'unknown',
    skippedReason: null,
    tTitleMs: raw.tTitleMs,
    tBootMs: raw.tBootMs,
    tHubDetachedMs: raw.tHubDetachedMs,
    tDeployMs: raw.tDeployMs,
    phases,
    topFrames,
    warnings: raw.warnings,
  };
}

function fmtMs(value: number | null): string {
  return value === null ? '-' : `${Math.round(value)}ms`;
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
    'BootMax'.padStart(9),
    'DeployMax'.padStart(10),
    'Links(B/D)'.padStart(12),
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
    lines.push(
      [
        s.backend.padEnd(10),
        s.runtime.padEnd(15),
        fmtMs(s.tTitleMs).padStart(8),
        fmtMs(s.tBootMs).padStart(9),
        fmtMs(s.tDeployMs).padStart(9),
        fmtMs(s.phases.boot.maxFrameMs).padStart(9),
        fmtMs(s.phases.deploy.maxFrameMs).padStart(10),
        linksLabel.padStart(12),
      ].join('  '),
    );
  }

  for (const s of summaries) {
    if (s.runtime === 'skipped') {
      continue;
    }
    lines.push('');
    lines.push(`[${s.backend}] Top long frames (${s.runtime}):`);
    if (s.topFrames.length === 0) {
      lines.push('  (no frames >= 80ms)');
    } else {
      for (const f of s.topFrames) {
        lines.push(
          `  at ${String(f.atMs).padStart(6)}ms | dt ${String(f.dtMs).padStart(5)}ms | phase ${f.phase.padEnd(11)} | links ${f.links}`,
        );
      }
    }
    if (s.warnings.length > 0) {
      lines.push(`  warnings: ${s.warnings.slice(0, 3).join(' | ')}`);
    }
  }

  return lines.join('\n');
}

// Executed inside browser context via page.addInitScript(string) so tooling
// TypeScript config stays pure Node without DOM lib declarations.
const PROBE_INIT_SCRIPT = `(() => {
  const frames = [];
  const marks = { bootDoneMs: null, deployClickMs: null, simAttachedMs: null };
  let links = 0;
  if (typeof WebGL2RenderingContext !== 'undefined') {
    const origLink = WebGL2RenderingContext.prototype.linkProgram;
    WebGL2RenderingContext.prototype.linkProgram = function(program) {
      links += 1;
      return origLink.call(this, program);
    };
  }
  let last = performance.now();
  function tick() {
    const now = performance.now();
    const dt = now - last;
    if (dt >= 80 || links > 0) {
      frames.push({ atMs: Math.round(now), dtMs: Math.round(dt), links });
    }
    links = 0;
    last = now;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  globalThis.__ftdPerfProbe = { frames, marks };
})();`;

function getAvailablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr === null || typeof addr === 'string') {
        srv.close(() => {
          reject(new Error('failed to allocate ephemeral port for vite preview'));
        });
        return;
      }
      const port = addr.port;
      srv.close((err) => {
        if (err !== undefined) {
          reject(err);
        } else {
          resolve(port);
        }
      });
    });
  });
}

async function isServerUp(baseUrl: string): Promise<boolean> {
  try {
    const res = await fetch(baseUrl);
    return res.ok;
  } catch {
    return false;
  }
}

async function startPreviewServer(): Promise<{
  readonly proc: ChildProcess;
  readonly baseUrl: string;
}> {
  const port = await getAvailablePort();
  const baseUrl = `http://127.0.0.1:${port}/`;
  const proc = spawn(
    process.execPath,
    [VITE_BIN, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    {
      cwd: FRONTEND_ROOT,
      stdio: ['ignore', 'ignore', 'pipe'],
      detached: process.platform !== 'win32',
    },
  );
  const stderrChunks: Buffer[] = [];
  proc.stderr.on('data', (chunk: Buffer) => {
    stderrChunks.push(chunk);
  });
  const exitState: { code: number | null } = { code: null };
  proc.on('exit', (code) => {
    exitState.code = code ?? 1;
  });

  const deadline = Date.now() + SERVER_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (exitState.code !== null) {
      const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim();
      throw new Error(
        `vite preview exited early (${exitState.code}) on ${baseUrl}${stderrText === '' ? '' : `: ${stderrText}`}`,
      );
    }
    if (await isServerUp(baseUrl)) {
      return { proc, baseUrl };
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  killProcessTree(proc);
  const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim();
  throw new Error(
    `vite preview at ${baseUrl} did not start within ${SERVER_TIMEOUT_MS}ms${stderrText === '' ? '' : `: ${stderrText}`}`,
  );
}

function launchOptionsForBackend(backend: ProbeBackendId): LaunchOptions {
  if (backend === 'msedge' || backend === 'chrome') {
    return {
      channel: backend,
      headless: true,
      args: ['--enable-gpu', '--ignore-gpu-blocklist'],
    };
  }
  return {
    headless: true,
    args: chromiumGlArgs(),
  };
}

function resolveRuntimeKind(
  backend: ProbeBackendId,
  warnings: readonly string[],
  diag: RawBrowserDiag,
): Exclude<ProbeRuntimeKind, 'skipped'> {
  if (backend === 'webgl') {
    return 'webgl-fallback';
  }
  if (warnings.some((w) => /running under WebGL2 backend/i.test(w))) {
    return 'webgl-fallback';
  }
  if (diag.hasWebGpu && !diag.adapterFallback) {
    return 'webgpu';
  }
  return 'unknown';
}

async function runSingleBackend(
  backend: ProbeBackendId,
  baseUrl: string,
  strict: boolean,
): Promise<RawProbeRun> {
  let browser: Browser;
  try {
    browser = await chromium.launch(launchOptionsForBackend(backend));
  } catch (err) {
    if (strict) {
      throw err;
    }
    const msg = err instanceof Error ? (err.message.split('\n')[0] ?? err.message) : String(err);
    return {
      backend,
      skippedReason: msg,
      tTitleMs: null,
      tBootMs: null,
      tHubDetachedMs: null,
      tDeployMs: null,
      marks: { bootDoneMs: null, deployClickMs: null, simAttachedMs: null },
      frames: [],
      warnings: [],
    };
  }

  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const warnings: string[] = [];
    page.on('console', (msg) => {
      const text = msg.text();
      if (/WebGPURenderer|WebGL2|GPUValidationError|ShaderCompile/i.test(text)) {
        warnings.push(text.split('\n')[0] ?? text);
      }
    });
    await page.addInitScript(PROBE_INIT_SCRIPT);

    const url = backend === 'webgl' ? `${baseUrl}?renderer=webgl` : baseUrl;
    const tNav0 = Date.now();
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    const enterBtn = page.getByTestId('title-enter-btn');
    await enterBtn.waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS });
    const tTitleMs = Date.now() - tNav0;

    await page.waitForFunction(
      '(() => { const el = document.querySelector("[data-testid=loading-overlay]"); return el === null || getComputedStyle(el).opacity === "0"; })()',
      undefined,
      { timeout: STEP_TIMEOUT_MS },
    );
    const tBootMs = Date.now() - tNav0;
    await page.evaluate(
      'globalThis.__ftdPerfProbe.marks.bootDoneMs = Math.round(performance.now());',
    );
    await page.waitForTimeout(300);

    await enterBtn.click();
    await page.getByTestId('hub-screen').waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS });
    await page.waitForTimeout(500);

    await page.getByTestId('hub-wartable-btn').click();
    await page.getByTestId('wt-planet-proto_01').click();

    const deployBtn = page.getByTestId('hub-deploy-btn');
    await deployBtn.waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS });
    const tDeploy0 = Date.now();
    await page.evaluate(
      'globalThis.__ftdPerfProbe.marks.deployClickMs = Math.round(performance.now());',
    );
    await deployBtn.click();
    await page.getByTestId('hub-screen').waitFor({ state: 'detached', timeout: STEP_TIMEOUT_MS });
    const tHubDetachedMs = Date.now() - tDeploy0;
    await page.locator('[data-sim-tick]').waitFor({ state: 'attached', timeout: STEP_TIMEOUT_MS });
    const tDeployMs = Date.now() - tDeploy0;
    await page.evaluate(
      'globalThis.__ftdPerfProbe.marks.simAttachedMs = Math.round(performance.now());',
    );
    await page.waitForTimeout(350);

    const diag = await page.evaluate<RawBrowserDiag>(
      `(async () => {
        const probe = globalThis.__ftdPerfProbe;
        let hasWebGpu = false;
        let adapterFallback = false;
        if (navigator.gpu) {
          try {
            const adapter = await navigator.gpu.requestAdapter();
            if (adapter) {
              hasWebGpu = true;
              adapterFallback = Boolean(adapter.isFallbackAdapter);
            }
          } catch {}
        }
        return { frames: probe.frames, marks: probe.marks, hasWebGpu, adapterFallback };
      })()`,
    );

    const runtime = resolveRuntimeKind(backend, warnings, diag);
    return {
      backend,
      runtime,
      tTitleMs,
      tBootMs,
      tHubDetachedMs,
      tDeployMs,
      marks: diag.marks,
      frames: diag.frames,
      warnings: Array.from(new Set(warnings)),
    };
  } finally {
    await browser.close();
  }
}

async function runCli(argv: readonly string[]): Promise<void> {
  if (!existsSync(STATIC_INDEX)) {
    throw new Error(`built bundle not found at ${STATIC_INDEX}; run "npm run build" first`);
  }
  const opts = parseProbeArgs(argv);
  const preview = await startPreviewServer();
  try {
    const summaries: PerfProbeSummary[] = [];
    for (const backend of opts.backends) {
      const raw = await runSingleBackend(backend, preview.baseUrl, opts.strict);
      summaries.push(summarizeProbeRun(raw));
    }
    const payload = JSON.stringify(summaries, null, 2);
    if (opts.outPath !== null) {
      const resolvedOut = path.resolve(FRONTEND_ROOT, opts.outPath);
      mkdirSync(path.dirname(resolvedOut), { recursive: true });
      writeFileSync(resolvedOut, `${payload}\n`, 'utf8');
    }
    console.log(opts.json ? payload : formatProbeReport(summaries));
  } finally {
    killProcessTree(preview.proc);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli(process.argv.slice(2));
}
