// Browser smoke over the production build (static/ via vite preview):
// boots into the Command Hub, verifies multi-map deploy (canyon_02 -> exit to
// Hub -> proto_01) without save seeding, sim ticks, non-flat WebGL canvas,
// and Space pause.
//
// The NEKO display SDK script (/plugin-ui-sdk/display.js) is expected
// to 404 outside the plugin host — it is the only tolerated failure.
import { expect, test, type Page } from '@playwright/test';
import { resolveChromiumGpuConfig } from '../tooling/browser-gl.ts';
import {
  collectFailures,
  deployFromHub,
  enterHubFromTitle,
  installGpuPipelineProbe,
  markGpuProbePhase,
  readGpuPipelineSummary,
} from './helpers';

async function assertTicksAndPause(page: Page): Promise<void> {
  const tickEl = page.locator('[data-sim-tick]');
  const readTick = async (): Promise<number> =>
    Number((await tickEl.getAttribute('data-sim-tick')) ?? '-1');

  // The worker simulates: the reported tick advances (~20 tps).
  await expect.poll(readTick, { timeout: 15_000 }).toBeGreaterThan(0);
  const before = await readTick();
  await page.waitForTimeout(1500);
  expect(await readTick()).toBeGreaterThan(before);

  // Space toggles pause: the tick stops advancing. An in-flight worker
  // update can still bump the tick right after the key press, so wait
  // until the value is stable before sampling `pausedAt`.
  await page.keyboard.press('Space');
  let pausedAt = -1;
  await expect
    .poll(
      async () => {
        const a = await readTick();
        await page.waitForTimeout(300);
        const b = await readTick();
        pausedAt = a === b ? a : -1;
        return pausedAt;
      },
      { timeout: 10_000 },
    )
    .not.toBe(-1);
  await page.waitForTimeout(1500);
  expect(await readTick()).toBe(pausedAt);
}

test('app boots into Title, enters Hub, deploys proto_01, sim ticks, canvas renders, pause stops the tick', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await installGpuPipelineProbe(page);

  await page.goto('/');

  // Cold start opens Level-1 Title Screen with the persistent 3D Command Room behind it.
  await expect(page.getByTestId('title-screen')).toBeVisible();
  await expect(page.locator('canvas:not([role="img"])')).toHaveCount(1);
  await enterHubFromTitle(page);

  // Fresh boot enters clean Free Roam; opening War Table shows 3D galaxy by default.
  await expect(page.getByTestId('hub-screen')).toBeVisible();
  await page.getByTestId('hub-wartable-btn').click();
  await expect(page.getByTestId('wt-mode-galaxy')).toBeVisible();
  await page.getByTestId('wt-planet-canyon_02').click();
  await expect(page.getByTestId('hub-deploy-btn')).toBeEnabled();

  await markGpuProbePhase(page, 'deploy');
  await deployFromHub(page, 'proto_01');
  const canvas = page.locator('canvas:not([role="img"])').first();

  await assertTicksAndPause(page);

  const gpu = await readGpuPipelineSummary(page);
  expect(gpu.uncapturedErrors).toEqual([]);
  expect(gpu.wgslLocationViolations).toEqual([]);
  const expectedMode = resolveChromiumGpuConfig().mode;
  const strictBudget = process.env['FTD_STRICT_PIPELINE_BUDGET'] === '1';
  if (expectedMode === 'webgpu' || strictBudget) {
    expect(gpu.webgpuActive).toBe(true);
    expect(gpu.webgpuFallbackToWebgl2).toBe(false);
    expect(gpu.shaderModules).toBeGreaterThan(0);
    expect(gpu.syncPipelines + gpu.asyncPipelines).toBeGreaterThan(0);
  } else if (expectedMode === 'webgl') {
    expect(gpu.webgpuActive).toBe(false);
    expect(gpu.webglLinks).toBeGreaterThan(0);
  } else {
    expect(gpu.shaderModules + gpu.webglLinks).toBeGreaterThan(0);
  }
  if (strictBudget) {
    expect(gpu.deployHubRecompiles).toEqual([]);
  }

  // The rendered scene is not a single flat colour: decode the canvas
  // screenshot in the browser and count distinct sampled RGB values.
  const shot = await canvas.screenshot();
  const distinctColors = await page.evaluate(async (b64) => {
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
    const { data } = ctx.getImageData(0, 0, off.width, off.height);
    const colors = new Set<number>();
    for (let i = 0; i + 2 < data.length; i += 4 * 997) {
      colors.add(((data[i] ?? 0) << 16) | ((data[i + 1] ?? 0) << 8) | (data[i + 2] ?? 0));
    }
    return colors.size;
  }, shot.toString('base64'));
  expect(distinctColors).toBeGreaterThan(4);

  expect(failures).toEqual([]);
});

test('Title -> Hub -> deploy canyon_02 -> exit via SystemMenu -> deploy proto_01 -> pause works without save seeding', async ({
  page,
}) => {
  const failures = collectFailures(page);

  await page.goto('/');
  await expect(page.getByTestId('title-screen')).toBeVisible();
  await enterHubFromTitle(page);

  await deployFromHub(page, 'canyon_02');
  const tickEl = page.locator('[data-sim-tick]');
  await expect
    .poll(async () => Number((await tickEl.getAttribute('data-sim-tick')) ?? '-1'), {
      timeout: 15_000,
    })
    .toBeGreaterThan(0);

  // Open SystemMenu via Escape and exit back to the Command Hub.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();
  await page.getByRole('button', { name: /返回指挥中心|Exit to Command Hub/ }).click();
  await page.getByRole('button', { name: /确认返回|Return to Hub/ }).click();

  await expect(page.getByTestId('hub-screen')).toBeVisible();
  await expect(page.locator('[data-sim-tick]')).toHaveCount(0);
  // Persistent single-<Canvas> stays mounted cleanly across match -> hub exit rise.
  await expect(page.locator('canvas:not([role="img"])')).toHaveCount(1);
  await expect(page.locator('canvas:not([role="img"])').first()).toBeVisible();

  // Deploy proto_01 from Hub, verify sim ticks and Space pause.
  await deployFromHub(page, 'proto_01');
  await assertTicksAndPause(page);

  expect(failures).toEqual([]);
});
