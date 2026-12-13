/**
 * shots: deterministic render captures for visual-change diffs.
 *
 * Capture mode (?capture=<preset>, src/client/capture-mode.ts) freezes the
 * animation clock, pins the first snapshot, fixes the match seed and the
 * camera pose, so two runs on the same build are deterministic.
 *
 * `diff` is a diagnostic visual-review aid by default (exits 0 when all preset
 * PNGs exist, writing `.diff.png` overlays so a human or multimodal agent can
 * verify appearance parity and absence of UI/render bugs without locking shader
 * or baking optimizations to 0.0000% pixel identity). Pass `--strict` (0%) or
 * `--max-mismatch=<pct>` only when explicitly asserting pixel bounds.
 *
 * Usage:
 *   node tooling/shots.ts capture <label> [--preset a,b] [--aov ch] [--quick] [--use-static]
 *   node tooling/shots.ts diff <a> <b> [--strict | --max-mismatch=<pct>]
 */
import { digest, listShots, readShotSet, type RendererProvenance } from './shot-set.ts';
import { parseAovMode } from '../src/render/lookdev/aov-debug.ts';
import {
  unlinkSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import type { Browser, Page } from '@playwright/test';
import { chromiumLaunchOptions, resolveChromiumGpuConfig } from './browser-gl.ts';
import { killProcessTree, preparePreviewBundle } from './preview-bundle.ts';

const FRONTEND_ROOT = path.resolve(import.meta.dirname, '..');
const VITE_BIN = path.join(FRONTEND_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const SHOTS_ROOT = path.join(FRONTEND_ROOT, '.shots');
const PREVIEW_PORT = Number(process.env['FTD_SHOTS_PORT'] ?? '4299');
const BASE_URL = `http://127.0.0.1:${PREVIEW_PORT}`;
const WIDTH = 1920;
const HEIGHT = 1080;
const READY_TIMEOUT_MS = 120_000;
const SDK_404 = '/plugin-ui-sdk/display.js';
const FATAL_CONSOLE_RE =
  /GPUValidationError|ShaderCompileError|Uncaptured WebGPU|Render pipeline creation failed|Async render pipeline creation failed|WGSL Limit Violation/i;
// Wait for a fixed number of rendered frames AFTER the first battle snapshot
// is pinned: this guarantees async WebGPU/WebGL2 pipeline compilation,
// render-target initialization, and first-frame GPU uploads settle
// deterministically regardless of host speed or cold-start frame count.
const SETTLE_FRAMES = 60;

// Keep in sync with src/client/capture-mode.ts PRESETS.
const DEFAULT_PRESETS = ['open', 'near', 'far', 'build', 'tactical'] as const;
const EXTRA_PRESETS = [
  'lookdev',
  'lookdev_close',
  'horizon',
  'fow3',
  'edge',
  'sea',
  'canyon',
  'citadel',
  'tactical3',
] as const;
const ALL_PRESETS = [...DEFAULT_PRESETS, ...EXTRA_PRESETS] as const;

export function computeSettleTargetFrames(
  baseFrames: number,
  settleFrames: number = SETTLE_FRAMES,
): number {
  const safeBase = Number.isFinite(baseFrames) ? Math.max(0, Math.floor(baseFrames)) : 0;
  return safeBase + settleFrames;
}

export function classifyShotConsoleFailure(type: string, text: string, url: string): string | null {
  if (FATAL_CONSOLE_RE.test(text)) {
    return `console.${type}: ${text}`;
  }
  if (type === 'error' && !url.includes(SDK_404)) {
    return `console.error: ${text}`;
  }
  return null;
}

export function findWgslLocationViolations(code: string, label: string = 'unnamed'): string[] {
  const seen = new Set<string>();
  const violations: string[] = [];
  const locRe = /@location\(\s*(\d+)\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = locRe.exec(code)) !== null) {
    if (Number(match[1]) >= 16) {
      const entry = `${label}: @location(${match[1]}) >= 16`;
      if (!seen.has(entry)) {
        seen.add(entry);
        violations.push(entry);
      }
    }
  }
  return violations;
}

const SHOT_GPU_GUARD_INIT = `(() => {
  const violationSet = new Set();
  const origWarn = console.warn;
  console.warn = function(...args) {
    const joined = args.map((a) => String(a)).join(' ');
    if (/WebGPURenderer:.*running under WebGL2 backend/i.test(joined)) {
      Reflect.set(globalThis, '__ftdShotWebglFallback', true);
    }
    return origWarn.apply(this, args);
  };
  if (typeof GPUAdapter !== 'undefined' && GPUAdapter.prototype && typeof GPUAdapter.prototype.requestDevice === 'function') {
    const origRequestDevice = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = function(...args) {
      return origRequestDevice.apply(this, args).then((device) => {
        if (device && typeof device.addEventListener === 'function') {
          device.addEventListener('uncapturederror', (ev) => {
            const msg = ev && ev.error && ev.error.message ? ev.error.message : String(ev);
            console.error('[Uncaptured WebGPU error] ' + msg);
          });
        }
        return device;
      });
    };
  }
  if (typeof GPUDevice !== 'undefined' && GPUDevice.prototype) {
    const proto = GPUDevice.prototype;
    const readLabel = (d) => (d && typeof d.label === 'string' && d.label !== '' ? d.label : 'unnamed');
    if (typeof proto.createShaderModule === 'function') {
      const origShader = proto.createShaderModule;
      proto.createShaderModule = function(d) {
        Reflect.set(globalThis, '__ftdShotWebgpuActive', true);
        const code = d && typeof d.code === 'string' ? d.code : '';
        if (code !== '') {
          const label = readLabel(d);
          const locRe = /@location\\(\\s*(\\d+)\\s*\\)/g;
          let match;
          while ((match = locRe.exec(code)) !== null) {
            if (Number(match[1]) >= 16) {
              const entry = label + ': @location(' + match[1] + ') >= 16';
              if (!violationSet.has(entry)) {
                violationSet.add(entry);
                console.error('[WGSL Limit Violation] ' + entry);
              }
            }
          }
        }
        return origShader.call(this, d);
      };
    }
  }
})();`;

export function validateLabel(label: string): string {
  const trimmed = label.trim();
  if (
    trimmed === '' ||
    trimmed.startsWith('-') ||
    /[\\/]/.test(trimmed) ||
    trimmed === '.' ||
    trimmed === '..'
  ) {
    throw new Error(`invalid shot label '${label}'`);
  }
  return trimmed;
}

async function isServerUp(): Promise<boolean> {
  try {
    const res = await fetch(BASE_URL);
    return res.ok;
  } catch {
    return false;
  }
}

function startPreview(env: NodeJS.ProcessEnv): ChildProcess {
  const proc = spawn(
    process.execPath,
    [VITE_BIN, 'preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'],
    {
      cwd: FRONTEND_ROOT,
      env,
      stdio: 'ignore',
      detached: process.platform !== 'win32',
    },
  );
  return proc;
}

async function ensurePreview(useStatic: boolean): Promise<ChildProcess> {
  if (await isServerUp()) {
    throw new Error(
      `Port ${PREVIEW_PORT} already in use. Set FTD_SHOTS_PORT for an isolated preview.`,
    );
  }
  const { env } = preparePreviewBundle({ useStatic });
  const proc = startPreview(env);
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`Preview failed to start at ${BASE_URL}`);
    if (await isServerUp()) {
      return proc;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  killProcessTree(proc);
  throw new Error(`preview server at ${BASE_URL} did not start`);
}

async function waitForCaptureReady(page: Page, settleFrames: number): Promise<number> {
  await page.locator('canvas').first().waitFor({ state: 'visible', timeout: READY_TIMEOUT_MS });
  await page.waitForFunction(
    () => (globalThis as unknown as { __ftdCaptureTick?: number }).__ftdCaptureTick !== undefined,
    undefined,
    { timeout: READY_TIMEOUT_MS },
  );
  const { tick, baseFrames } = await page.evaluate(() => {
    const w = globalThis as unknown as { __ftdCaptureTick?: number; __ftdFrames?: number };
    return {
      tick: w.__ftdCaptureTick ?? -1,
      baseFrames: w.__ftdFrames ?? 0,
    };
  });
  const targetFrames = computeSettleTargetFrames(baseFrames, settleFrames);
  await page.waitForFunction(
    (n) => ((globalThis as unknown as { __ftdFrames?: number }).__ftdFrames ?? 0) >= n,
    targetFrames,
    { timeout: READY_TIMEOUT_MS },
  );
  await page.evaluate(async () => {
    const fonts = (globalThis as unknown as { document?: { fonts?: { ready?: Promise<unknown> } } })
      .document?.fonts;
    if (fonts?.ready !== undefined) {
      await fonts.ready;
    }
  });
  return tick;
}

async function capturePreset(
  browser: Browser,
  preset: string,
  outDir: string,
  aov: string | null,
  settleFrames: number,
): Promise<number> {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
  const failures: string[] = [];
  await page.addInitScript(SHOT_GPU_GUARD_INIT);
  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.message}`);
  });
  page.on('console', (message) => {
    const failure = classifyShotConsoleFailure(
      message.type(),
      message.text(),
      message.location().url,
    );
    if (failure !== null) {
      failures.push(failure);
    }
  });
  try {
    const aovParam = aov !== null ? `&aov=${encodeURIComponent(aov)}` : '';
    await page.goto(`${BASE_URL}/?capture=${preset}${aovParam}`);
    const tick = await waitForCaptureReady(page, settleFrames);
    if (resolveChromiumGpuConfig().mode === 'webgpu') {
      const gpuStatus = await page.evaluate(() => ({
        webgpuActive: Reflect.get(globalThis, '__ftdShotWebgpuActive') === true,
        webglFallback: Reflect.get(globalThis, '__ftdShotWebglFallback') === true,
      }));
      if (!gpuStatus.webgpuActive || gpuStatus.webglFallback) {
        throw new Error(
          `preset '${preset}' silently fell back to WebGL2 while native WebGPU was expected`,
        );
      }
    }
    if (failures.length > 0) {
      throw new Error(`preset '${preset}' hit runtime errors:\n  - ${failures.join('\n  - ')}`);
    }
    const suffix = aov !== null ? `.${aov}` : '';
    await page.screenshot({ path: path.join(outDir, `${preset}${suffix}.png`) });
    if (failures.length > 0) {
      throw new Error(`preset '${preset}' hit runtime errors:\n  - ${failures.join('\n  - ')}`);
    }
    console.log(`${preset}${suffix}: captured (pinned tick ${tick})`);
    return tick;
  } finally {
    await page.close();
  }
}

// Minimal browser-side shapes (tooling tsconfig has no DOM lib).
interface BrowserGl {
  RENDERER: number;
  getExtension(name: string): { UNMASKED_RENDERER_WEBGL: number } | null;
  getParameter(param: number): unknown;
}
interface BrowserGpuAdapterInfo {
  readonly vendor?: string;
  readonly architecture?: string;
  readonly device?: string;
  readonly description?: string;
}
interface BrowserGpuDevice {
  destroy(): void;
}
interface BrowserGpuAdapter {
  readonly info?: BrowserGpuAdapterInfo;
  requestDevice(): Promise<BrowserGpuDevice>;
}
interface BrowserGpu {
  requestAdapter(): Promise<BrowserGpuAdapter | null>;
}
interface GlBrowserGlobal {
  document: { createElement(tag: string): { getContext(kind: string): BrowserGl | null } };
  navigator?: { gpu?: BrowserGpu };
}

// Record which renderer produced the shots: GPU baselines cannot be
// diffed against SwiftShader or cross-backend (WebGPU vs WebGL2) captures.
// Verify `requestDevice()` actually succeeds because `chromium_headless_shell`
// can return an adapter while failing device creation on missing `dxcompiler.dll`.
async function probeRendererInfo(browser: Browser): Promise<RendererProvenance> {
  const page = await browser.newPage();
  try {
    // WebGPU requires a Secure Context (http://127.0.0.1); `about:blank` leaves `navigator.gpu` undefined.
    await page.route(`${BASE_URL}/`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><html><body></body></html>',
      }),
    );
    await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
    const info = await page.evaluate(async (): Promise<RendererProvenance> => {
      const w = globalThis as unknown as GlBrowserGlobal;
      let webgpu = 'unavailable';
      const gpu = w.navigator?.gpu;
      if (gpu !== undefined) {
        try {
          const adapter = await gpu.requestAdapter();
          if (adapter === null) {
            webgpu = 'no adapter';
          } else {
            let device: BrowserGpuDevice | null = null;
            try {
              device = await adapter.requestDevice();
              const parts = [
                adapter.info?.description,
                adapter.info?.device,
                adapter.info?.vendor,
                adapter.info?.architecture,
              ].filter((part): part is string => part !== undefined && part.trim() !== '');
              webgpu = parts.length > 0 ? parts.join(' / ') : 'available';
            } catch {
              webgpu = 'requestDevice failed';
            } finally {
              device?.destroy();
            }
          }
        } catch {
          webgpu = 'requestAdapter failed';
        }
      }
      const gl = w.document.createElement('canvas').getContext('webgl2');
      let webgl2 = 'no webgl2';
      if (gl !== null) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const param = ext?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER;
        webgl2 = String(gl.getParameter(param));
      }
      return { webgpu, webgl2 };
    });
    console.log(`renderer: webgpu=${info.webgpu} | webgl2=${info.webgl2}`);
    return info;
  } finally {
    await page.close();
  }
}

export function parsePresetFilter(args: string[]): string[] {
  const idx = args.indexOf('--preset');
  if (idx === -1) {
    return [...DEFAULT_PRESETS];
  }
  const value = args[idx + 1];
  if (value === undefined) {
    throw new Error('--preset requires a comma-separated list');
  }
  if (value.trim() === 'all') {
    return [...ALL_PRESETS];
  }
  const chosen = [...new Set(value.split(',').map((s) => s.trim()))];
  for (const p of chosen) {
    if (!(ALL_PRESETS as readonly string[]).includes(p)) {
      throw new Error(`unknown preset '${p}' (known: ${ALL_PRESETS.join(', ')})`);
    }
  }
  return chosen;
}

export function parseAovArg(args: string[]): string | null {
  const idx = args.indexOf('--aov');
  if (idx === -1) {
    return null;
  }
  const value = args[idx + 1];
  if (value === undefined || value.trim() === '') {
    throw new Error('--aov requires a channel name');
  }
  const channel = value.trim().toLowerCase();
  if (parseAovMode('?aov=' + encodeURIComponent(channel)) !== channel) {
    throw new Error(`unknown AOV channel '${channel}'`);
  }
  return channel;
}

async function launchBrowser(): Promise<Browser> {
  const { chromium } = await import('@playwright/test');
  return chromium.launch(chromiumLaunchOptions());
}

async function capture(
  label: string,
  presets: string[],
  aov: string | null,
  useStatic: boolean,
  quick: boolean,
): Promise<void> {
  const safeLabel = validateLabel(label);
  const outDir = path.join(SHOTS_ROOT, safeLabel);
  mkdirSync(outDir, { recursive: true });
  const settleFrames = quick && (aov === null || aov === 'beauty') ? 12 : SETTLE_FRAMES;
  const files = presets.map((preset) => preset + (aov === null ? '' : '.' + aov) + '.png');
  if (listShots(outDir).some((file) => !files.includes(file))) {
    throw new Error('Label contains other presets or channels. Choose a fresh label.');
  }
  const meta = path.join(outDir, 'meta.json');
  const spawned = await ensurePreview(useStatic);
  const ticksByPreset: Record<string, number> = {};
  let renderer: RendererProvenance;
  try {
    writeFileSync(meta, JSON.stringify({ incomplete: true }));
    const browser = await launchBrowser();
    try {
      renderer = await probeRendererInfo(browser);
      let nextIdx = 0;
      const runWorker = async (): Promise<void> => {
        while (nextIdx < presets.length) {
          const preset = presets[nextIdx];
          nextIdx += 1;
          if (preset === undefined) continue;
          const tick = await capturePreset(browser, preset, outDir, aov, settleFrames);
          ticksByPreset[preset] = tick;
        }
      };
      const workerCount =
        resolveChromiumGpuConfig().mode === 'software' ? 1 : Math.min(2, presets.length);
      console.log(`shots: ${workerCount} worker(s), ${settleFrames} settle frames`);
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    } finally {
      await browser.close();
    }
  } finally {
    killProcessTree(spawned);
  }
  const hashes = Object.fromEntries(files.map((file) => [file, digest(path.join(outDir, file))]));
  writeFileSync(
    meta,
    JSON.stringify({ renderer, ticks: ticksByPreset, settleFrames, hashes }, null, 2) + '\n',
  );
  console.log(`shots: wrote ${presets.length} presets to ${outDir}`);
}

interface DiffResult {
  mismatchPct: number;
  // Max per-channel absolute delta (0–255) and its 99.9th percentile.
  maxDelta: number;
  p999Delta: number;
  diffPng: string;
}

// Minimal browser-side shapes for the page.evaluate bodies (tooling
// tsconfig has no DOM lib; this code runs inside the page).
interface Pix {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}
interface BrowserCtx {
  drawImage(img: BrowserImage, x: number, y: number): void;
  getImageData(x: number, y: number, w: number, h: number): Pix;
  createImageData(w: number, h: number): Pix;
  putImageData(d: Pix, x: number, y: number): void;
}
interface BrowserCanvas {
  width: number;
  height: number;
  getContext(kind: '2d'): BrowserCtx | null;
  toDataURL(type: string): string;
}
interface BrowserImage {
  width: number;
  height: number;
  src: string;
  decode(): Promise<void>;
}
interface BrowserGlobal {
  document: { createElement(tag: string): BrowserCanvas };
  Image: new () => BrowserImage;
}

async function diffPair(page: Page, fileA: string, fileB: string): Promise<DiffResult> {
  const a = readFileSync(fileA).toString('base64');
  const b = readFileSync(fileB).toString('base64');
  return page.evaluate(
    async (pair: string[]) => {
      const aB64 = pair[0] ?? '';
      const bB64 = pair[1] ?? '';
      const w = globalThis as unknown as BrowserGlobal;
      const decode = async (b64: string): Promise<Pix> => {
        const img = new w.Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = w.document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d');
        if (ctx === null) {
          throw new Error('no 2d context');
        }
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, c.width, c.height);
      };
      const ia = await decode(aB64);
      const ib = await decode(bB64);
      if (ia.width !== ib.width || ia.height !== ib.height) {
        throw new Error('Image dimensions differ');
      }
      const out = w.document.createElement('canvas');
      out.width = ia.width;
      out.height = ia.height;
      const octx = out.getContext('2d');
      if (octx === null) {
        throw new Error('no 2d context');
      }
      const od = octx.createImageData(ia.width, ia.height);
      let mismatch = 0;
      const total = ia.width * ia.height;
      // Per-channel |delta| histogram: reports the max delta and the
      // 99.9th percentile, for judging 8-bit/16-bit buffer changes.
      const histogram = new Uint32Array(256);
      let maxDelta = 0;
      for (let i = 0; i < ia.data.length; i += 4) {
        const dr = Math.abs((ia.data[i] ?? 0) - (ib.data[i] ?? 0));
        const dg = Math.abs((ia.data[i + 1] ?? 0) - (ib.data[i + 1] ?? 0));
        const db = Math.abs((ia.data[i + 2] ?? 0) - (ib.data[i + 2] ?? 0));
        histogram[dr] = (histogram[dr] ?? 0) + 1;
        histogram[dg] = (histogram[dg] ?? 0) + 1;
        histogram[db] = (histogram[db] ?? 0) + 1;
        const m = Math.max(dr, dg, db);
        if (m > maxDelta) {
          maxDelta = m;
        }
        const same = dr === 0 && dg === 0 && db === 0 && ia.data[i + 3] === ib.data[i + 3];
        if (!same) {
          mismatch += 1;
          od.data[i] = 255;
          od.data[i + 3] = 255;
        } else {
          const g = ia.data[i] ?? 0;
          od.data[i] = g;
          od.data[i + 1] = g;
          od.data[i + 2] = g;
          od.data[i + 3] = 40;
        }
      }
      octx.putImageData(od, 0, 0);
      const channels = total * 3;
      // p99.9: smallest delta covering 99.9% of all channel values.
      const limit = channels * 0.001;
      let p999 = 0;
      for (let v = 255, cum = 0; v >= 0; v -= 1) {
        cum += histogram[v] ?? 0;
        if (cum >= limit) {
          p999 = v;
          break;
        }
      }
      return {
        mismatchPct: (mismatch / total) * 100,
        maxDelta,
        p999Delta: p999,
        diffPng: mismatch === 0 ? '' : out.toDataURL('image/png'),
      };
    },
    [a, b],
  );
}

export interface DiffCliOptions {
  readonly labelA: string;
  readonly labelB: string;
  readonly maxMismatchPct: number | null;
}

export interface DiffEvaluation {
  readonly ok: boolean;
  readonly summaryLine: string;
}

function parseMaxMismatchPct(raw: string): number {
  const num = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(num) || num < 0 || num > 100) {
    throw new Error(`invalid --max-mismatch value '${raw}' (expected 0..100)`);
  }
  return num;
}

export function parseDiffArgs(args: readonly string[]): DiffCliOptions {
  const labels: string[] = [];
  let maxMismatchPct: number | null = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === '--strict') {
      maxMismatchPct = 0;
    } else if (arg.startsWith('--max-mismatch=')) {
      maxMismatchPct = parseMaxMismatchPct(arg.slice('--max-mismatch='.length));
    } else if (arg === '--max-mismatch') {
      const next = args[i + 1];
      if (next === undefined) {
        throw new Error('--max-mismatch requires a numeric percentage');
      }
      maxMismatchPct = parseMaxMismatchPct(next);
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`unknown diff flag '${arg}'`);
    } else {
      labels.push(validateLabel(arg));
    }
  }

  if (labels.length !== 2) {
    throw new Error(
      'shots diff requires exactly two labels: diff <a> <b> [--strict | --max-mismatch=<pct>]',
    );
  }

  return {
    labelA: labels[0] ?? '',
    labelB: labels[1] ?? '',
    maxMismatchPct,
  };
}

export function evaluateDiffOutcome(params: {
  readonly labelA: string;
  readonly labelB: string;
  readonly worstMismatchPct: number;
  readonly missingPresets: readonly string[];
  readonly maxMismatchPct: number | null;
  readonly outDir: string;
}): DiffEvaluation {
  const { labelA, labelB, worstMismatchPct, missingPresets, maxMismatchPct, outDir } = params;
  if (missingPresets.length > 0) {
    return {
      ok: false,
      summaryLine: `shots:diff FAILED — missing ${missingPresets.length} preset(s) in '${labelB}': ${missingPresets.join(', ')}`,
    };
  }
  if (maxMismatchPct !== null && worstMismatchPct > maxMismatchPct) {
    return {
      ok: false,
      summaryLine: `shots:diff FAILED — worst mismatch ${worstMismatchPct.toFixed(4)}% exceeds limit ${maxMismatchPct.toFixed(4)}% (diffs in ${outDir})`,
    };
  }
  if (worstMismatchPct === 0) {
    return {
      ok: true,
      summaryLine: `shots:diff OK — ${labelA} vs ${labelB} identical`,
    };
  }
  return {
    ok: true,
    summaryLine: `shots:diff REPORT — worst mismatch ${worstMismatchPct.toFixed(4)}% (diffs in ${outDir}; inspect visually for appearance parity & UI/render bugs)`,
  };
}

async function diff(opts: DiffCliOptions): Promise<void> {
  const { labelA, labelB, maxMismatchPct } = opts;
  const dirA = path.join(SHOTS_ROOT, labelA);
  const dirB = path.join(SHOTS_ROOT, labelB);
  if (!existsSync(dirA) || !existsSync(dirB)) {
    throw new Error(`missing label dir under ${SHOTS_ROOT}: ${labelA} or ${labelB}`);
  }
  const a = readShotSet(dirA);
  const b = readShotSet(dirB);
  const provA = a.renderer;
  const provB = b.renderer;
  const extras = b.files.filter((file) => !a.files.includes(file));
  if (extras.length) throw new Error(`Missing in '${labelA}': ${extras.join(', ')}`);
  if (
    provA !== null &&
    provB !== null &&
    (provA.webgpu !== provB.webgpu || provA.webgl2 !== provB.webgl2)
  ) {
    console.warn(
      `shots:diff WARNING — renderer mismatch: '${labelA}' (webgpu=${provA.webgpu}, webgl2=${provA.webgl2}) vs '${labelB}' (webgpu=${provB.webgpu}, webgl2=${provB.webgl2})`,
    );
  }
  const outDir = path.join(SHOTS_ROOT, `diff-${labelA}-vs-${labelB}`);
  mkdirSync(outDir, { recursive: true });
  for (const file of readdirSync(outDir)) {
    if (file.endsWith('.diff.png')) unlinkSync(path.join(outDir, file));
  }
  let browser: Browser | undefined;
  let page: Page | undefined;
  let worst = 0;
  const missingPresets: string[] = [];
  try {
    for (const file of a.files) {
      const preset = path.basename(file, '.png');
      const fileB = path.join(dirB, file);
      if (!existsSync(fileB)) {
        console.log(`${preset}: missing in '${labelB}'`);
        missingPresets.push(preset);
        worst = 100;
        continue;
      }
      if (a.hashes && a.hashes[file] === b.hashes?.[file]) {
        console.log(`${preset}: identical PNG`);
        continue;
      }
      browser ??= await launchBrowser();
      page ??= await browser.newPage();
      const r = await diffPair(page, path.join(dirA, file), fileB);
      worst = Math.max(worst, r.mismatchPct);
      if (r.diffPng !== '') {
        const png = Buffer.from(r.diffPng.split(',')[1] ?? '', 'base64');
        writeFileSync(path.join(outDir, `${preset}.diff.png`), png);
      }
      console.log(
        `${preset}: ${r.mismatchPct.toFixed(4)}% pixels differ (max Δ${r.maxDelta}/255, p99.9 Δ${r.p999Delta}/255)`,
      );
    }
  } finally {
    await browser?.close();
  }
  const outcome = evaluateDiffOutcome({
    labelA,
    labelB,
    worstMismatchPct: worst,
    missingPresets,
    maxMismatchPct,
    outDir,
  });
  console.log(outcome.summaryLine);
  if (!outcome.ok) {
    process.exit(1);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'capture' && args.length >= 1) {
    const tail = args.slice(1);
    for (let i = 0; i < tail.length; i++) {
      const flag = tail[i];
      if (flag === '--preset' || flag === '--aov') i++;
      else if (flag !== '--quick' && flag !== '--use-static')
        throw new Error(`unknown capture flag '${flag}'`);
    }
    await capture(
      args[0] ?? '',
      parsePresetFilter(tail),
      parseAovArg(tail),
      tail.includes('--use-static'),
      tail.includes('--quick'),
    );
  } else if (command === 'diff' && args.length >= 2) {
    await diff(parseDiffArgs(args));
  } else {
    console.error(
      'usage: shots.ts capture <label> [--preset a,b] [--aov ch] [--quick] [--use-static] | shots.ts diff <a> <b> [--strict | --max-mismatch=<pct>]',
    );
    process.exit(2);
  }
}
