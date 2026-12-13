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
  expectBattlefieldRendered,
  expectSimulationPaused,
  installGpuPipelineProbe,
  markGpuProbePhase,
  readGpuPipelineSummary,
  readSimTick,
} from './helpers';

async function assertTicksAndPause(page: Page): Promise<void> {
  await expect.poll(() => readSimTick(page), { timeout: 15_000 }).toBeGreaterThan(0);
  const before = await readSimTick(page);
  await page.waitForTimeout(1500);
  expect(await readSimTick(page)).toBeGreaterThan(before);

  await page.keyboard.press('Space');
  await expectSimulationPaused(page);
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

  await expectBattlefieldRendered(page);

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
  await expect.poll(() => readSimTick(page), { timeout: 15_000 }).toBeGreaterThan(0);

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
