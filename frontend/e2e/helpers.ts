import { expect, type Page } from '@playwright/test';

export async function deployFromHub(
  page: Page,
  sectorLocalName: string = 'proto_01',
): Promise<void> {
  const sectorCard = page.getByTestId(`hub-sector-${sectorLocalName}`);
  await expect(sectorCard).toBeVisible({ timeout: 15_000 });
  await sectorCard.click();

  const deployBtn = page.getByTestId('hub-deploy-btn');
  await expect(deployBtn).toBeEnabled();
  await deployBtn.click();

  await expect(page.getByTestId('hub-screen')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('[data-sim-tick]')).toBeAttached({ timeout: 15_000 });
  await expect(page.locator('canvas:not([role="img"])').first()).toBeVisible({ timeout: 15_000 });
}
