/**
 * perf-probe: dual-backend startup and deploy-to-battle attribution probe.
 *
 * Measures Title visibility, Cold Boot completion, Hub -> WarTable -> Deploy
 * milestones, and settled Hub / Battle steady-state FPS & frame pacing by
 * building into the gitignored preview cache (`node_modules/.cache/preview-dist`,
 * or serving `../static/` when `--use-static` is passed) via vite preview,
 * pairing per-phase RAF long frames (>= 80ms) with WebGL2 gl.linkProgram /
 * WebGPU pipeline counts and GPU adapter info.
 * Steady-state FPS is reported for review; `--check-budgets` enforces only
 * deterministic structural pipeline-compilation invariants (not hardware-bound FPS).
 *
 * Usage:
 *   npm run perf:probe
 *   npm run perf:probe -- --cold-cache --quick-start --headed
 *   node tooling/perf-probe.ts --backends=chromium,msedge --json [--use-static]
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
  type LaunchOptions,
} from '@playwright/test';
import { chromiumLaunchOptions, resolveChromiumGpuConfig } from './browser-gl.ts';
import { killProcessTree, preparePreviewBundle } from './preview-bundle.ts';
import {
  classifyProbePhase,
  computeSteadyWindowStats,
  evaluateProbeBudgets,
  formatProbeReport,
  summarizeProbeRun,
  type CameraSwitchSample,
  type PerfProbeSummary,
  type ProbeBackendId,
  type ProbeFrameSample,
  type ProbePhase,
  type ProbePhaseMarks,
  type ProbePipelineSample,
  type ProbeRuntimeKind,
  type ProbeShaderSample,
  type RawProbeRun,
} from './perf-probe-report.ts';

export {
  classifyProbePhase,
  computeSteadyWindowStats,
  evaluateProbeBudgets,
  formatProbeReport,
  summarizeProbeRun,
};
export type { PerfProbeSummary, ProbeBackendId, ProbePhase, ProbePhaseMarks, RawProbeRun };

const FRONTEND_ROOT = path.resolve(import.meta.dirname, '..');
const VITE_BIN = path.join(FRONTEND_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const SERVER_TIMEOUT_MS = 30_000;
const STEP_TIMEOUT_MS = 30_000;

export interface PerfProbeCliOptions {
  readonly backends: readonly ProbeBackendId[];
  readonly viewport: { readonly width: number; readonly height: number };
  readonly deviceScaleFactor: number;
  readonly json: boolean;
  readonly strict: boolean;
  readonly outPath: string | null;
  readonly coldCache: boolean;
  readonly headed: boolean;
  readonly quickStart: boolean;
  readonly checkBudgets: boolean;
  readonly useStatic: boolean;
}

interface RawBrowserDiag {
  readonly frames: readonly ProbeFrameSample[];
  readonly pipelines: readonly ProbePipelineSample[];
  readonly shaderModules: readonly ProbeShaderSample[];
  readonly marks: ProbePhaseMarks;
  readonly hasWebGl: boolean;
  readonly hasWebGpu: boolean;
  readonly adapterFallback: boolean;
  readonly deviceLabel: string | null;
  readonly bufferSize: string | null;
}

const SAMPLE_RAF_WINDOW_SCRIPT = `(durationMs) => new Promise((resolve) => {
  const dts = [];
  const start = performance.now();
  let last = null;
  function step() {
    const now = performance.now();
    if (last !== null) dts.push(Math.round((now - last) * 100) / 100);
    last = now;
    if (now - start >= durationMs && dts.length >= 6) {
      resolve(dts);
    } else {
      requestAnimationFrame(step);
    }
  }
  requestAnimationFrame(step);
})`;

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
  let viewport = { width: 1600, height: 900 };
  let deviceScaleFactor = 1;
  let json = false;
  let strict = false;
  let outPath: string | null = null;
  let coldCache = false;
  let headed = false;
  let quickStart = false;
  let checkBudgets = false;
  let useStatic = false;

  for (const arg of argv) {
    if (arg === '--json') {
      json = true;
    } else if (arg === '--strict') {
      strict = true;
    } else if (arg === '--cold-cache') {
      coldCache = true;
    } else if (arg === '--headed') {
      headed = true;
    } else if (arg === '--quick-start') {
      quickStart = true;
    } else if (arg === '--check-budgets') {
      checkBudgets = true;
    } else if (arg === '--use-static') {
      useStatic = true;
    } else if (arg.startsWith('--viewport=')) {
      const match = /^--viewport=(\d+)x(\d+)$/.exec(arg);
      const width = Number(match?.[1]);
      const height = Number(match?.[2]);
      if (
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width <= 0 ||
        height <= 0
      ) {
        throw new Error('--viewport requires positive integer CSS dimensions, e.g. 1920x1080');
      }
      viewport = { width, height };
    } else if (arg.startsWith('--dpr=')) {
      deviceScaleFactor = Number(arg.slice('--dpr='.length));
      if (!Number.isFinite(deviceScaleFactor) || deviceScaleFactor <= 0) {
        throw new Error('--dpr requires a positive pixel ratio');
      }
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

  return {
    backends,
    viewport,
    deviceScaleFactor,
    json,
    strict,
    outPath,
    coldCache,
    headed,
    quickStart,
    checkBudgets,
    useStatic,
  };
}

// Executed inside browser context via page.addInitScript(string) so tooling
// TypeScript config stays pure Node without DOM lib declarations.
const PROBE_INIT_SCRIPT = `(() => {
  const frames = [];
  const pipelines = [];
  const shaderModules = [];
  const marks = {
    titleVisibleMs: null, bootDoneMs: null, titleIdleDoneMs: null,
    deployClickMs: null, hubDetachedMs: null, simAttachedMs: null,
  };
  document.addEventListener('click', (event) => {
    if (!event.target.closest?.('[data-testid="hub-deploy-btn"]')) return;
    marks.deployClickMs = performance.now();
    document.querySelector('canvas:not([role="img"])').setAttribute('data-await-battle-frame', '');
    const observer = new MutationObserver(() => {
      if (marks.hubDetachedMs === null && !document.querySelector('[data-testid="hub-screen"]')) {
        marks.hubDetachedMs = performance.now();
      }
      if (document.querySelector('[data-sim-tick]')) {
        marks.simAttachedMs = performance.now();
        observer.disconnect();
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event.code === 'Tab') globalThis.__ftdPerfProbe.tabMs = performance.now();
  }, true);
  let links = 0;
  if (typeof WebGL2RenderingContext !== 'undefined') {
    const origLink = WebGL2RenderingContext.prototype.linkProgram;
    WebGL2RenderingContext.prototype.linkProgram = function(program) {
      links += 1;
      return origLink.call(this, program);
    };
  }
  if (typeof GPUAdapter !== 'undefined') {
    const request = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function(...args) {
      const device = await request.apply(this, args);
      globalThis.__ftdPerfProbe.adapterInfo = device.adapterInfo ?? this.info;
      return device;
    };
  }
  if (typeof GPUDevice !== 'undefined' && GPUDevice.prototype) {
    const proto = GPUDevice.prototype;
    const origShader = proto.createShaderModule;
    if (typeof origShader === 'function') {
      proto.createShaderModule = function(desc) {
        shaderModules.push({ atMs: performance.now() });
        return origShader.call(this, desc);
      };
    }
    const readLabel = (desc) =>
      desc && typeof desc.label === 'string' && desc.label !== '' ? desc.label : 'unnamed';
    const origSync = proto.createRenderPipeline;
    if (typeof origSync === 'function') {
      proto.createRenderPipeline = function(desc) {
        const label = readLabel(desc);
        pipelines.push({ atMs: performance.now(), kind: 'sync', label });
        return origSync.call(this, desc);
      };
    }
    const origAsync = proto.createRenderPipelineAsync;
    if (typeof origAsync === 'function') {
      proto.createRenderPipelineAsync = function(desc) {
        // Capture descriptor label synchronously before Three.js resets _renderPipelineDescriptor.
        const label = readLabel(desc);
        pipelines.push({ atMs: performance.now(), kind: 'async', label });
        return origAsync.call(this, desc);
      };
    }
  }
  let last = null;
  function tick() {
    const now = performance.now();
    if (marks.bootDoneMs === null) {
      const button = document.querySelector('[data-testid="title-enter-btn"]');
      if (button && button.getClientRects().length) {
        marks.titleVisibleMs ??= now;
        const overlay = document.querySelector('[data-testid="loading-overlay"]');
        if (!button.disabled && (!overlay || getComputedStyle(overlay).opacity === '0')) {
          marks.bootDoneMs = now;
        }
      }
    }
    if (last !== null) frames.push({ atMs: now, dtMs: Math.round((now - last) * 100) / 100, links });
    links = 0;
    last = now;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  globalThis.__ftdPerfProbe = { frames, pipelines, shaderModules, marks };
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

async function startPreviewServer(env: NodeJS.ProcessEnv): Promise<{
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
      env,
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

function launchOptionsForBackend(
  backend: ProbeBackendId,
  opts: Pick<PerfProbeCliOptions, 'headed'>,
): LaunchOptions {
  if (backend === 'msedge' || backend === 'chrome') {
    return {
      channel: backend,
      headless: !opts.headed,
      args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
    };
  }
  const gpuConfig = resolveChromiumGpuConfig({
    forceMode: backend === 'webgl' ? 'webgl' : 'webgpu',
  });
  return {
    ...chromiumLaunchOptions(gpuConfig),
    headless: !opts.headed,
  };
}

function resolveRuntimeKind(
  backend: ProbeBackendId,
  warnings: readonly string[],
  diag: RawBrowserDiag,
): Exclude<ProbeRuntimeKind, 'skipped'> {
  if (diag.hasWebGl) return backend === 'webgl' ? 'webgl' : 'webgl-fallback';
  if (backend === 'webgl' || warnings.some((w) => /running under WebGL2 backend/i.test(w))) {
    return 'unknown';
  }
  if (
    diag.hasWebGpu &&
    !diag.adapterFallback &&
    diag.pipelines.length > 0 &&
    diag.shaderModules.length > 0
  ) {
    return 'webgpu';
  }
  return 'unknown';
}

// Sample after the normal run so interactive input cannot skew boot budgets.
// Include the first presented frames after reaching the target camera.
async function measureCameraSwitch(
  page: Page,
  target: 'tactical:1' | 'spectate:0',
): Promise<CameraSwitchSample> {
  await page.evaluate(
    `document.querySelector('canvas:not([role="img"])').setAttribute('data-camera-transition','')`,
  );
  await page.keyboard.press('Tab');
  await page.waitForFunction(
    `document.querySelector('canvas[data-camera-transition="${target}"]') !== null`,
    undefined,
    { timeout: STEP_TIMEOUT_MS },
  );
  await page.waitForTimeout(350);
  return page.evaluate<CameraSwitchSample>(`(() => {
    const probe = globalThis.__ftdPerfProbe;
    const start = probe.tabMs;
    const frames = probe.frames.filter(f => f.atMs >= start);
    return {
      sinceHudMs: Math.round(start - probe.marks.simAttachedMs),
      maxFrameMs: Math.max(...frames.map(f => f.dtMs)),
      syncPipelines: probe.pipelines.filter(p => p.atMs >= start && p.kind === 'sync').length,
      links: frames.reduce((total, f) => total + f.links, 0)
    };
  })()`);
}

async function runSingleBackend(
  backend: ProbeBackendId,
  baseUrl: string,
  opts: Pick<
    PerfProbeCliOptions,
    'strict' | 'coldCache' | 'headed' | 'quickStart' | 'viewport' | 'deviceScaleFactor'
  >,
): Promise<RawProbeRun> {
  let browser: Browser | null = null;
  let persistentContext: BrowserContext | null = null;
  let coldDir: string | null = null;
  const launchOpts = launchOptionsForBackend(backend, opts);
  const display = { viewport: opts.viewport, deviceScaleFactor: opts.deviceScaleFactor };
  try {
    if (opts.coldCache) {
      coldDir = mkdtempSync(path.join(tmpdir(), 'ftd-perf-cold-'));
      persistentContext = await chromium.launchPersistentContext(coldDir, {
        ...launchOpts,
        ...display,
      });
    } else {
      browser = await chromium.launch(launchOpts);
    }
  } catch (err) {
    if (coldDir !== null) {
      rmSync(coldDir, { recursive: true, force: true });
    }
    if (opts.strict) {
      throw err;
    }
    const msg = err instanceof Error ? (err.message.split('\n')[0] ?? err.message) : String(err);
    return {
      backend,
      skippedReason: msg,
      marks: { bootDoneMs: null, titleIdleDoneMs: null, deployClickMs: null, simAttachedMs: null },
      frames: [],
      pipelines: [],
      shaderModules: [],
      warnings: [],
    };
  }

  try {
    let page;
    if (persistentContext !== null) {
      page = persistentContext.pages()[0] ?? (await persistentContext.newPage());
    } else if (browser !== null) {
      page = await browser.newPage(display);
    } else {
      throw new Error('neither browser nor persistent context initialized');
    }
    const warnings: string[] = [];
    page.on('console', (msg) => {
      const text = msg.text();
      if (/WebGPURenderer|WebGL2|GPUValidationError|ShaderCompile/i.test(text)) {
        warnings.push(text.split('\n')[0] ?? text);
      }
    });
    await page.addInitScript(PROBE_INIT_SCRIPT);

    const url = backend === 'webgl' ? `${baseUrl}?renderer=webgl` : baseUrl;
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction('globalThis.__ftdPerfProbe.marks.bootDoneMs !== null', undefined, {
      timeout: STEP_TIMEOUT_MS,
    });
    if (!opts.quickStart) {
      await page.waitForTimeout(1200);
      await page.evaluate('globalThis.__ftdPerfProbe.marks.titleIdleDoneMs = performance.now()');
    }

    await page.getByTestId('title-enter-btn').click();
    await page.getByTestId('hub-screen').waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS });
    const sampleSteady = async (settleMs: number, durationMs: number) => {
      if (opts.quickStart) return undefined;
      await page.waitForTimeout(settleMs);
      return page.evaluate<readonly number[]>(`(${SAMPLE_RAF_WINDOW_SCRIPT})(${durationMs})`);
    };
    const hubSteadyDtsMs = await sampleSteady(800, 1000);

    await page.getByTestId('hub-wartable-btn').click();
    await page.getByTestId('wt-planet-proto_01').click();
    await page.getByTestId('hub-deploy-btn').click();
    await page.waitForFunction(
      // The observer runs before the RAF interval that contains HUD attachment ends.
      // Quick start skips the steady-state window, so wait for that interval explicitly.
      `(() => {
        const { marks, frames } = globalThis.__ftdPerfProbe;
        return marks.simAttachedMs !== null && frames.at(-1)?.atMs >= marks.simAttachedMs;
      })()`,
      undefined,
      {
        timeout: STEP_TIMEOUT_MS,
      },
    );
    const battleSteadyDtsMs = await sampleSteady(1400, 1200);

    const diag = await page.evaluate<RawBrowserDiag>(
      `(async () => {
        const probe = globalThis.__ftdPerfProbe;
        const canvas = document.querySelector('canvas:not([role="img"])');
        const gl = canvas?.getContext('webgl2');
        const hasWebGpu = !gl && !!canvas?.getContext('webgpu');
        const info = probe.adapterInfo;
        const adapterFallback = Boolean(info?.isFallbackAdapter);
        let deviceLabel = hasWebGpu && info
          ? [info.description, info.device, info.vendor, info.architecture].filter(Boolean).join(' ')
          : null;
        let bufferSize = null;
        if (canvas) {
          bufferSize = canvas.width + 'x' + canvas.height + ' (dpr=' + Number(window.devicePixelRatio || 1).toFixed(2).replace(/\\.00$/, '') + ')';
          if (!deviceLabel) {
            try {
              if (gl) {
                const dbg = gl.getExtension('WEBGL_debug_renderer_info');
                deviceLabel = String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
              }
            } catch {}
          }
        }
        return {
          frames: probe.frames,
          pipelines: probe.pipelines,
          shaderModules: probe.shaderModules,
          marks: { ...probe.marks, battleFrameMs: performance.getEntriesByName('ftd-battle-frame')[0]?.startTime ?? null },
          hasWebGl: Boolean(gl),
          hasWebGpu: hasWebGpu && !!info,
          adapterFallback,
          deviceLabel: deviceLabel || null,
          bufferSize,
        };
      })()`,
    );

    const runtime = resolveRuntimeKind(backend, warnings, diag);
    const first = await measureCameraSwitch(page, 'tactical:1');
    await measureCameraSwitch(page, 'spectate:0');
    const repeat = await measureCameraSwitch(page, 'tactical:1');
    return {
      backend,
      runtime,
      tacticalSwitches: [first, repeat],
      deviceLabel: diag.deviceLabel,
      bufferSize: diag.bufferSize,
      hubSteadyDtsMs,
      battleSteadyDtsMs,
      marks: diag.marks,
      frames: diag.frames,
      pipelines: diag.pipelines,
      shaderModules: diag.shaderModules,
      warnings: Array.from(new Set(warnings)),
    };
  } finally {
    if (persistentContext !== null) {
      await persistentContext.close();
    }
    if (browser !== null) {
      await browser.close();
    }
    if (coldDir !== null) {
      rmSync(coldDir, { recursive: true, force: true });
    }
  }
}

export function probeCoverageError(
  summary: Pick<PerfProbeSummary, 'backend' | 'runtime'>,
  opts: Pick<PerfProbeCliOptions, 'strict' | 'checkBudgets'>,
): string | null {
  const expected = summary.backend === 'webgl' ? 'webgl' : 'webgpu';
  if ((opts.strict || opts.checkBudgets) && summary.runtime !== expected) {
    return `${summary.backend}: expected ${expected}, observed ${summary.runtime}`;
  }
  return null;
}

async function runCli(argv: readonly string[]): Promise<void> {
  const opts = parseProbeArgs(argv);
  const { env } = preparePreviewBundle({ useStatic: opts.useStatic, quiet: opts.json });
  const preview = await startPreviewServer(env);
  try {
    const summaries: PerfProbeSummary[] = [];
    for (const backend of opts.backends) {
      const raw = await runSingleBackend(backend, preview.baseUrl, opts);
      summaries.push(summarizeProbeRun(raw));
    }
    const payload = JSON.stringify(summaries, null, 2);
    if (opts.outPath !== null) {
      const resolvedOut = path.resolve(FRONTEND_ROOT, opts.outPath);
      mkdirSync(path.dirname(resolvedOut), { recursive: true });
      writeFileSync(resolvedOut, `${payload}\n`, 'utf8');
    }
    console.log(opts.json ? payload : formatProbeReport(summaries));
    for (const summary of summaries) {
      const error = probeCoverageError(summary, opts);
      if (error !== null) {
        console.error(error);
        process.exitCode = 1;
      }
    }
    if (opts.checkBudgets && !summaries.some((s) => s.runtime === 'webgpu')) {
      console.error('No native WebGPU run available for pipeline budgets');
      process.exitCode = 1;
    }
    if (opts.checkBudgets && summaries.some((s) => evaluateProbeBudgets(s).length > 0)) {
      process.exitCode = 1;
    }
  } finally {
    killProcessTree(preview.proc);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli(process.argv.slice(2));
}
