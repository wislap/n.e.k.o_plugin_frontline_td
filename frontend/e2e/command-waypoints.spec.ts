import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { collectFailures, openBattle, MAIN_STAGE_CANVAS_SELECTOR } from './helpers';

test.use({ locale: 'zh-CN' });

async function saveShot(page: Page, testInfo: TestInfo, fileName: string): Promise<void> {
  const shotsDir = process.env['CAPTURE_COMMAND_SHOTS_DIR'];
  if (shotsDir === undefined || shotsDir.length === 0) {
    return;
  }
  const png = await page.screenshot({ animations: 'allow' });
  await testInfo.attach(fileName, { body: png, contentType: 'image/png' });
  writeFileSync(testInfo.outputPath(fileName), png);
  mkdirSync(shotsDir, { recursive: true });
  writeFileSync(path.join(shotsDir, fileName), png);
}

test('command waypoints, help entries, pause planning, chronological Ctrl+Z undo, and 3D/2D trajectory previews', async ({
  page,
}, testInfo) => {
  const failures = collectFailures(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openBattle(page, 'full');
  const tickEl = page.locator('[data-sim-tick]');

  const middleLeft = page.locator('[data-hud-slot="middleLeft"]');
  const topCenter = page.locator('[data-hud-slot="topCenter"]');
  const bottomCenter = page.locator('[data-hud-slot="bottomCenter"]');
  const middleRight = page.locator('[data-hud-slot="middleRight"]');

  // 1) Help overlay lists Shift+Right-click & Ctrl+Shift+Right-click waypoint gestures.
  await page.keyboard.press('KeyK');
  await expect(middleLeft).toContainText('快捷键引导');
  await expect(middleLeft).toContainText('Shift+右键');
  await expect(middleLeft).toContainText('追加移动路径点');
  await expect(middleLeft).toContainText('Ctrl+Shift+右键');
  await expect(middleLeft).toContainText('追加驻守路径点');
  await page.keyboard.press('Shift+Slash');
  await expect(middleLeft).not.toContainText('快捷键引导');

  // 2) Box-select starting own units on proto_01 and bind them into Squad 1.
  await page.mouse.move(1280 * 0.35, 720 * 0.35);
  await page.mouse.down();
  await page.mouse.move(1280 * 0.65, 720 * 0.72, { steps: 8 });
  await page.mouse.up();
  await expect(bottomCenter.getByRole('button', { name: /\+ 小队/ })).toBeVisible({
    timeout: 5_000,
  });
  await bottomCenter.getByRole('button', { name: /\+ 小队/ }).click();
  await expect(bottomCenter.getByRole('button', { name: '解散小队' })).toBeVisible({
    timeout: 5_000,
  });
  await page.keyboard.press('Digit1');

  // 3) Pause (Space), queue a paused move draft, verify pending draft count in Pause Hub & Ctrl+Z undo.
  await page.keyboard.press('Space');
  await expect(topCenter.getByRole('button', { name: /继续/ })).toBeVisible();

  await page.mouse.move(1280 * 0.62, 720 * 0.42);
  await page.mouse.click(1280 * 0.62, 720 * 0.42, { button: 'right' });
  await page.getByTestId('system-menu-trigger').click();
  await expect(page.getByText('含 1 项未提交规划')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('含 1 项未提交规划')).toHaveCount(0);

  await page.keyboard.press('Control+z');
  await page.getByTestId('system-menu-trigger').click();
  await expect(page.getByText('未提交规划')).toHaveCount(0);
  await page.keyboard.press('Escape');

  const canvas = page.locator(MAIN_STAGE_CANVAS_SELECTOR).first();
  await canvas.evaluate((el) => {
    el.setAttribute('data-route-nodes', '');
    el.setAttribute('data-camera-transition', '');
  });

  const checkPreview = async (fileName: string) => {
    // Only intermediate waypoints have number labels. The terminal leg has an ETA.
    await page.mouse.move(1280 * 0.48, 720 * 0.62, { steps: 4 });
    await expect(canvas).toHaveAttribute('data-route-nodes', '3');
    await expect(canvas).toHaveAttribute('data-route-indices', /^[1-9]\d*$/);
    await expect(canvas).toHaveAttribute('data-route-preview', /.+/);
    await saveShot(page, testInfo, fileName);
    // Require a full cell of movement so small camera-settling offsets cannot pass.
    const previewX = async () =>
      Number((await canvas.getAttribute('data-route-preview'))?.split(',')[0]);
    const previous = await previewX();
    await page.mouse.move(1280 * 0.4, 720 * 0.58);
    await expect.poll(async () => Math.abs((await previewX()) - previous)).toBeGreaterThan(1);
    await page.keyboard.up('Shift');
    await expect(canvas).toHaveAttribute('data-route-nodes', '2');
    await expect(canvas).not.toHaveAttribute('data-route-preview');
    await expect(canvas).toHaveAttribute('data-route-indices', /^[1-9]\d*$/);
  };

  // 4) Build a 3-waypoint route while paused (Right-click -> Right-drag facing -> Ctrl+Shift+Right-click)
  //    and hold Shift over canvas to preview a 4th leg in 3D Spectate view.
  await page.mouse.move(1280 * 0.58, 720 * 0.42);
  await page.mouse.click(1280 * 0.58, 720 * 0.42, { button: 'right' });
  await page.keyboard.down('Shift');
  await page.mouse.move(1280 * 0.68, 720 * 0.5);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(1280 * 0.72, 720 * 0.56, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await page.keyboard.down('Control');
  await page.mouse.move(1280 * 0.6, 720 * 0.62);
  await page.mouse.click(1280 * 0.6, 720 * 0.62, { button: 'right' });
  await page.keyboard.up('Control');

  await checkPreview('command_waypoints_3d.png');

  // 5) Toggle 2D Tactical view (Tab), settle camera, and capture 2D multi-waypoint + live Shift preview.
  await page.keyboard.press('Tab');
  await expect(middleRight.getByRole('button', { name: /战术视角/ })).toBeVisible();
  await expect(canvas).toHaveAttribute('data-camera-transition', 'tactical:1');
  await page.keyboard.down('Shift');
  await checkPreview('command_waypoints_2d.png');

  // 6) Resume (Space): drafts flush atomically and simulation continues cleanly.
  const tickBeforeResume = Number((await tickEl.getAttribute('data-sim-tick')) ?? '0');
  await page.keyboard.press('Space');
  await expect(topCenter.getByRole('button', { name: /暂停/ })).toBeVisible();
  await expect
    .poll(async () => Number((await tickEl.getAttribute('data-sim-tick')) ?? '0'), {
      timeout: 10_000,
    })
    .toBeGreaterThan(tickBeforeResume);

  await page.getByTestId('system-menu-trigger').click();
  await expect(page.getByText('未提交规划')).toHaveCount(0);
  await page.keyboard.press('Escape');

  expect(failures).toEqual([]);
});
