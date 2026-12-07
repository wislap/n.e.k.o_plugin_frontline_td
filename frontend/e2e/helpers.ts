import { expect, type Page } from '@playwright/test';

export async function enterHubFromTitle(page: Page): Promise<void> {
  const titleScreen = page.getByTestId('title-screen');
  const hubScreen = page.getByTestId('hub-screen');
  await expect(titleScreen.or(hubScreen)).toBeVisible({ timeout: 15_000 });
  if (await titleScreen.isVisible()) {
    const enterBtn = page.getByTestId('title-enter-btn');
    await expect(enterBtn).toBeEnabled({ timeout: 15_000 });
    await enterBtn.click();
  }
  await expect(hubScreen).toBeVisible({ timeout: 15_000 });
}

export async function deployFromHub(
  page: Page,
  sectorLocalName: string = 'proto_01',
): Promise<void> {
  await enterHubFromTitle(page);
  const modeGalaxy = page.getByTestId('wt-mode-galaxy');
  if (!(await modeGalaxy.isVisible())) {
    await page.getByTestId('hub-wartable-btn').click();
    await expect(modeGalaxy).toBeVisible({ timeout: 15_000 });
  }
  const planetBtn = page.getByTestId(`wt-planet-${sectorLocalName}`);
  const sectorBtn = page.getByTestId(`hub-sector-${sectorLocalName}`);
  if (await planetBtn.isVisible()) {
    await planetBtn.click();
  } else {
    await expect(sectorBtn).toBeVisible({ timeout: 15_000 });
    await sectorBtn.click();
  }

  const deployBtn = page.getByTestId('hub-deploy-btn');
  await expect(deployBtn).toBeVisible({ timeout: 15_000 });
  await expect(deployBtn).toBeEnabled();
  await deployBtn.click();
  // Move pointer back to canvas center so stale hover does not overlap battle bottomCenter BuildMenu.
  await page.mouse.move(640, 360);

  await expect(page.getByTestId('hub-screen')).toHaveCount(0, { timeout: 15_000 });
  // Allow cold WebGPURenderer/WebGLBackend TSL->GLSL compile margin under 4-worker ANGLE D3D11 runs.
  await expect(page.locator('[data-sim-tick]')).toBeAttached({ timeout: 25_000 });
  await expect(page.locator('canvas:not([role="img"])').first()).toBeVisible({ timeout: 15_000 });
}
