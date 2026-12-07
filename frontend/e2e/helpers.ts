import { expect, type Page } from '@playwright/test';

const SDK_404 = '/plugin-ui-sdk/display.js';
const FATAL_CONSOLE_RE = /ShaderCompileError|GPUValidationError/i;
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
    // HubAvatarRig streams optional /static/vrm/* assets asynchronously after
    // boot and intentionally aborts in-flight fetches on avatar switch or reload.
    if (url.includes('/static/vrm/') && request.failure()?.errorText === 'net::ERR_ABORTED') {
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
  await enterHubFromTitle(page);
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
  // Allow cold WebGPURenderer/WebGLBackend TSL->GLSL compile margin under 4-worker ANGLE D3D11 runs.
  await expect(page.locator('[data-sim-tick]')).toBeAttached({ timeout: SIM_READY_TIMEOUT_MS });
  await expect(page.locator(MAIN_STAGE_CANVAS_SELECTOR).first()).toBeVisible({
    timeout: DEFAULT_READY_TIMEOUT_MS,
  });
}
