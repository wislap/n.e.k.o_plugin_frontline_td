import { expect, test, type Page } from '@playwright/test';

const SDK_404 = '/plugin-ui-sdk/display.js';
const FATAL_CONSOLE_RE =
  /ShaderCompileError|GPUValidationError|Uncaptured WebGPU|Render pipeline creation failed|Async render pipeline creation failed|WGSL Limit Violation/i;
const DEFAULT_READY_TIMEOUT_MS = 15_000;
const SIM_READY_TIMEOUT_MS = 25_000;

export const MAIN_STAGE_CANVAS_SELECTOR = 'canvas:not([role="img"])';

export function collectFailures(
  page: Page,
  options: { readonly ignoreConsoleError?: (text: string) => boolean } = {},
): string[] {
  const failures: string[] = [];
  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.message}`);
  });
  page.on('console', (message) => {
    const text = message.text();
    if (FATAL_CONSOLE_RE.test(text)) {
      if (options.ignoreConsoleError?.(text) === true) {
        return;
      }
      failures.push(`console.${message.type()}: ${text}`);
      return;
    }
    if (message.type() === 'error' && !message.location().url.includes(SDK_404)) {
      if (options.ignoreConsoleError?.(text) === true) {
        return;
      }
      failures.push(`console.error: ${text}`);
    }
  });
  page.on('requestfailed', (request) => {
    const url = request.url();
    if (url.includes(SDK_404)) {
      return;
    }
    // HubAvatarRig streams optional /assets/vrm/* assets asynchronously after
    // boot and intentionally aborts in-flight fetches on avatar switch or reload.
    if (url.includes('/assets/vrm/') && request.failure()?.errorText === 'net::ERR_ABORTED') {
      return;
    }
    failures.push(`requestfailed: ${url}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().includes(SDK_404)) {
      failures.push(`http ${response.status()}: ${response.url()}`);
    }
  });
  return failures;
}

export async function waitForLayoutSettle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );
}

export async function expectBattlefieldRendered(page: Page): Promise<void> {
  const canvas = page.locator(MAIN_STAGE_CANVAS_SELECTOR).first();
  await expect(canvas).toBeVisible();

  await expect
    .poll(
      async () => {
        const shot = await canvas.screenshot();
        return page.evaluate(async (b64) => {
          const image = new Image();
          image.src = `data:image/png;base64,${b64}`;
          await image.decode();
          const off = document.createElement('canvas');
          off.width = image.width;
          off.height = image.height;
          const ctx = off.getContext('2d');
          if (ctx === null) {
            return -1;
          }
          ctx.drawImage(image, 0, 0);
          // HUD elements can still draw over a black battlefield.
          const { data } = ctx.getImageData(
            off.width / 4,
            off.height / 4,
            off.width / 2,
            off.height / 2,
          );
          // Ignore dithering on an otherwise empty sky or black frame.
          const colors = new Set<number>();
          for (let i = 0; i + 2 < data.length; i += 4 * 997) {
            colors.add(
              (((data[i] ?? 0) << 16) | ((data[i + 1] ?? 0) << 8) | (data[i + 2] ?? 0)) & 0xf0f0f0,
            );
          }
          return colors.size;
        }, shot.toString('base64'));
      },
      { timeout: 15_000 },
    )
    .toBeGreaterThan(4);
}

export async function readSimTick(page: Page): Promise<number> {
  return Number((await page.locator('[data-sim-tick]').getAttribute('data-sim-tick')) ?? '-1');
}

export async function expectSimulationPaused(page: Page): Promise<number> {
  // The HUD shows pause optimistically. The worker can still report a final tick
  // when it acknowledges the command. Sample across its 250ms stats interval.
  let previous = -1;
  await expect
    .poll(
      async () => {
        const tick = await readSimTick(page);
        const stable = tick === previous;
        previous = tick;
        return stable ? tick : -1;
      },
      { timeout: 10_000, intervals: [300] },
    )
    .toBeGreaterThan(0);

  // Once stable, any subsequent advance must fail, even if it stops again.
  await page.waitForTimeout(1500);
  expect(await readSimTick(page)).toBe(previous);
  return previous;
}

// Only non-visual UI tests opt in. Keep the production frame loop, input,
// worker and camera updates active even when software drawing is expensive.
export async function openBattle(page: Page, drawing: 'interactive' | 'full'): Promise<void> {
  if (drawing === 'interactive' && process.env['FTD_E2E_FULL_RENDER'] !== '1') {
    await page.addInitScript(() => {
      Reflect.set(globalThis, '__ftdE2eInteractive', true);
    });
  }
  await test.step('Load the production bundle', async () => {
    await page.goto('/');
  });
  await deployFromHub(page);
  await test.step('First simulation tick', async () => {
    await expect.poll(() => readSimTick(page), { timeout: 15_000 }).toBeGreaterThan(0);
  });
}

export async function enterHubFromTitle(page: Page): Promise<void> {
  const titleScreen = page.getByTestId('title-screen');
  const hubScreen = page.getByTestId('hub-screen');
  await expect(titleScreen.or(hubScreen)).toBeVisible({ timeout: DEFAULT_READY_TIMEOUT_MS });
  if (await titleScreen.isVisible()) {
    const enterBtn = page.getByTestId('title-enter-btn');
    await expect(enterBtn).toBeEnabled({ timeout: DEFAULT_READY_TIMEOUT_MS });
    await enterBtn.click();
  }
  await expect(hubScreen).toBeVisible({ timeout: DEFAULT_READY_TIMEOUT_MS });
}

export async function deployFromHub(
  page: Page,
  sectorLocalName: string = 'proto_01',
): Promise<void> {
  await beginDeployment(page, sectorLocalName);
  // Allow cold WebGPURenderer/WebGLBackend TSL->GLSL compile margin under 4-worker ANGLE D3D11 runs.
  await expect(page.locator('[data-sim-tick]')).toBeAttached({ timeout: SIM_READY_TIMEOUT_MS });
  await expect(page.locator(MAIN_STAGE_CANVAS_SELECTOR).first()).toBeVisible({
    timeout: DEFAULT_READY_TIMEOUT_MS,
  });
}

export async function beginDeployment(page: Page, sectorLocalName = 'proto_01'): Promise<void> {
  await test.step('Enter Hub', () => enterHubFromTitle(page));
  await test.step('Select sector and deploy', () => deploySector(page, sectorLocalName));
}

async function deploySector(page: Page, sectorLocalName: string): Promise<void> {
  const modeGalaxy = page.getByTestId('wt-mode-galaxy');
  if (!(await modeGalaxy.isVisible())) {
    await page.getByTestId('hub-wartable-btn').click();
    await expect(modeGalaxy).toBeVisible({ timeout: DEFAULT_READY_TIMEOUT_MS });
  }
  const planetBtn = page.getByTestId(`wt-planet-${sectorLocalName}`);
  await expect(planetBtn).toBeVisible({ timeout: DEFAULT_READY_TIMEOUT_MS });
  await planetBtn.click();

  const deployBtn = page.getByTestId('hub-deploy-btn');
  await expect(deployBtn).toBeVisible({ timeout: DEFAULT_READY_TIMEOUT_MS });
  await expect(deployBtn).toBeEnabled();
  await deployBtn.click();
  // Move pointer back to viewport center so stale hover does not overlap battle bottomCenter BuildMenu.
  const vp = page.viewportSize();
  const cx = vp !== null ? Math.floor(vp.width / 2) : 640;
  const cy = vp !== null ? Math.floor(vp.height / 2) : 360;
  await page.mouse.move(cx, cy);

  await expect(page.getByTestId('hub-screen')).toHaveCount(0, {
    timeout: DEFAULT_READY_TIMEOUT_MS,
  });
}

export interface E2eGpuPipelineSummary {
  readonly webgpuActive: boolean;
  readonly webgpuFallbackToWebgl2: boolean;
  readonly syncPipelines: number;
  readonly asyncPipelines: number;
  readonly shaderModules: number;
  readonly bloomTargets: number;
  readonly gtaoTargets: number;
  readonly webglLinks: number;
  readonly deployHubRecompiles: readonly string[];
  readonly uncapturedErrors: readonly string[];
  readonly wgslLocationViolations: readonly string[];
}

const E2E_GPU_PROBE_INIT = `(() => {
  let phase = 'boot';
  let webgpuActive = false;
  let webgpuFallbackToWebgl2 = false;
  let syncPipelines = 0;
  let asyncPipelines = 0;
  let shaderModules = 0;
  let bloomTargets = 0;
  let gtaoTargets = 0;
  let webglLinks = 0;
  const deployHubRecompiles = [];
  const uncapturedErrors = [];
  const wgslLocationViolations = [];
  const wgslLocationViolationSet = new Set();
  const origWarn = console.warn;
  console.warn = function(...args) {
    const joined = args.map((a) => String(a)).join(' ');
    if (/WebGPURenderer:.*running under WebGL2 backend/i.test(joined)) {
      webgpuFallbackToWebgl2 = true;
    }
    return origWarn.apply(this, args);
  };
  if (typeof WebGL2RenderingContext !== 'undefined') {
    const origLink = WebGL2RenderingContext.prototype.linkProgram;
    WebGL2RenderingContext.prototype.linkProgram = function(p) {
      webglLinks += 1;
      return origLink.call(this, p);
    };
  }
  if (typeof GPUAdapter !== 'undefined' && GPUAdapter.prototype && typeof GPUAdapter.prototype.requestDevice === 'function') {
    const origRequestDevice = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = function(...args) {
      return origRequestDevice.apply(this, args).then((device) => {
        if (device && typeof device.addEventListener === 'function') {
          device.addEventListener('uncapturederror', (ev) => {
            const msg = ev && ev.error && ev.error.message ? ev.error.message : String(ev);
            uncapturedErrors.push(msg);
          });
        }
        return device;
      });
    };
  }
  if (typeof GPUDevice !== 'undefined' && GPUDevice.prototype) {
    const proto = GPUDevice.prototype;
    const readLabel = (d) => (d && typeof d.label === 'string' && d.label !== '' ? d.label : 'unnamed');
    // Watch specific r187 targets to distinguish scene and output rebuilds.
    // Other textures (e.g. shadow maps) have independent lifetimes.
    if (typeof proto.createTexture === 'function') {
      const orig = proto.createTexture;
      proto.createTexture = function(d) {
        const label = readLabel(d);
        if (label === 'UnrealBloomPass.bright') bloomTargets += 1;
        if (label === 'GTAONode.AO') gtaoTargets += 1;
        return orig.call(this, d);
      };
    }
    if (typeof proto.createShaderModule === 'function') {
      const orig = proto.createShaderModule;
      proto.createShaderModule = function(d) {
        webgpuActive = true;
        shaderModules += 1;
        const code = d && typeof d.code === 'string' ? d.code : '';
        if (code !== '') {
          const label = readLabel(d);
          const locRe = /@location\\(\\s*(\\d+)\\s*\\)/g;
          let match;
          while ((match = locRe.exec(code)) !== null) {
            if (Number(match[1]) >= 16) {
              const violation = label + ': @location(' + match[1] + ') >= 16';
              if (!wgslLocationViolationSet.has(violation)) {
                wgslLocationViolationSet.add(violation);
                wgslLocationViolations.push(violation);
                console.error('[WGSL Limit Violation] ' + violation);
              }
            }
          }
        }
        return orig.call(this, d);
      };
    }
    if (typeof proto.createRenderPipeline === 'function') {
      const orig = proto.createRenderPipeline;
      proto.createRenderPipeline = function(d) {
        webgpuActive = true;
        const label = readLabel(d);
        syncPipelines += 1;
        if (phase === 'deploy' && /^renderPipeline_WarTable_/.test(label)) {
          deployHubRecompiles.push(label);
        }
        return orig.call(this, d);
      };
    }
    if (typeof proto.createRenderPipelineAsync === 'function') {
      const orig = proto.createRenderPipelineAsync;
      proto.createRenderPipelineAsync = function(d) {
        webgpuActive = true;
        readLabel(d);
        asyncPipelines += 1;
        return orig.call(this, d);
      };
    }
  }
  Reflect.set(globalThis, '__ftdE2eGpuProbe', {
    setPhase(next) { phase = next; },
    snapshot() {
      return {
        webgpuActive,
        webgpuFallbackToWebgl2,
        syncPipelines,
        asyncPipelines,
        shaderModules,
        bloomTargets,
        gtaoTargets,
        webglLinks,
        deployHubRecompiles: [...deployHubRecompiles],
        uncapturedErrors: [...uncapturedErrors],
        wgslLocationViolations: [...wgslLocationViolations],
      };
    },
  });
})();`;

export async function installGpuPipelineProbe(page: Page): Promise<void> {
  await page.addInitScript(E2E_GPU_PROBE_INIT);
}

export async function markGpuProbePhase(page: Page, phase: string): Promise<void> {
  await page.evaluate((nextPhase) => {
    const probe = Reflect.get(globalThis, '__ftdE2eGpuProbe') as
      { setPhase?: (value: string) => void } | undefined;
    probe?.setPhase?.(nextPhase);
  }, phase);
}

export async function readGpuPipelineSummary(page: Page): Promise<E2eGpuPipelineSummary> {
  return page.evaluate(() => {
    const probe = Reflect.get(globalThis, '__ftdE2eGpuProbe') as
      { snapshot?: () => E2eGpuPipelineSummary } | undefined;
    return (
      probe?.snapshot?.() ?? {
        webgpuActive: false,
        webgpuFallbackToWebgl2: false,
        syncPipelines: 0,
        asyncPipelines: 0,
        shaderModules: 0,
        bloomTargets: 0,
        gtaoTargets: 0,
        webglLinks: 0,
        deployHubRecompiles: [],
        uncapturedErrors: [],
        wgslLocationViolations: [],
      }
    );
  });
}
