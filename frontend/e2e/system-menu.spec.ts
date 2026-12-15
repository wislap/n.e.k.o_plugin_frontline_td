import { expect, test } from '@playwright/test';
import {
  collectFailures,
  deployFromHub,
  expectSimulationPaused,
  openBattle,
  readSimTick,
} from './helpers';

test.use({ locale: 'zh-CN' });

test('Esc opens Pause Hub, steps layer-by-layer through Settings, preserves Space tactical pause, and blocks battlefield keys', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await openBattle(page, 'interactive');

  const topCenter = page.locator('[data-hud-slot="topCenter"]');
  // 1) Running sim -> Esc opens Pause Hub & auto-pauses; F2 inside menu must not switch mode.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();
  await expect(page.locator('[data-system-overlay="pause"]')).toContainText('继续游戏');

  await page.keyboard.press('F2');
  await expect(page.locator('[data-mode="command"]')).toBeVisible();

  const tickPaused = await expectSimulationPaused(page);

  // 2) Open Settings -> Esc returns to Pause Hub -> Esc returns to battlefield & resumes.
  await page.getByRole('button', { name: '系统设置' }).click();
  await expect(page.locator('[data-system-overlay="settings"]')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toHaveCount(0);
  await expect.poll(() => readSimTick(page), { timeout: 5_000 }).toBeGreaterThan(tickPaused);

  // 3) Space tactical pause -> open Pause Hub via GaugePill trigger -> close -> stays paused!
  await page.keyboard.press('Space');
  await expect(topCenter.getByRole('button', { name: /继续/ })).toBeVisible();

  await page.getByTestId('system-menu-trigger').click();
  await expect(page.locator('[data-system-overlay="pause"]')).toContainText('返回战术暂停');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toHaveCount(0);
  await expect(topCenter.getByRole('button', { name: /继续/ })).toBeVisible();

  expect(failures).toEqual([]);
});

test('Controls tab swaps conflicting keys, updates HUD keycaps live, and persists across reload', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await openBattle(page, 'interactive');

  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();
  await page.getByRole('tab', { name: '键位与操控' }).click();

  const pauseRow = page.locator('[data-keybinding-action="global.pause"]');
  await expect(pauseRow).toBeVisible();
  await pauseRow.getByRole('button', { name: /修改/ }).first().click();
  await page.keyboard.press('Tab');

  await expect(page.getByRole('alert')).toContainText('Tab');
  await page.getByRole('button', { name: '一键交换' }).click();

  // HUD GaugePill pause button should now show Tab live!
  const topCenter = page.locator('[data-hud-slot="topCenter"]');
  await expect(topCenter).toContainText('Tab');

  // Reload and verify persistence.
  await page.reload();
  await deployFromHub(page);
  await expect(page.locator('[data-hud-slot="topCenter"]')).toContainText('Tab');

  expect(failures).toEqual([]);
});

test('ControlsSection cancels capture on backdrop click without closing Settings and supports keyboard Swap flow', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openBattle(page, 'interactive');

  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();
  const settings = page.locator('[data-system-overlay="settings"]');
  await expect(settings).toBeVisible();
  await page.getByRole('tab', { name: '键位与操控' }).click();

  const pauseRow = page.locator('[data-keybinding-action="global.pause"]');
  const pausePrimarySlot = pauseRow.getByRole('button', { name: /修改/ }).first();
  await expect(pausePrimarySlot).toBeVisible();

  // 1) Enter capture, click Settings backdrop corner -> cancels capture ONLY, Settings stays open.
  await pausePrimarySlot.click();
  await expect(pausePrimarySlot).toContainText(/按键/);
  await page.mouse.click(4, 4);
  await expect(settings).toBeVisible();
  await expect(pausePrimarySlot).not.toContainText(/按键/);

  // 2) Enter capture, trigger conflict with Tab -> capture exits immediately; Esc clears notice first.
  await pausePrimarySlot.click();
  await page.keyboard.press('Tab');
  const alert = settings.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('Tab');
  await expect(pausePrimarySlot).not.toContainText(/按键/);

  await page.keyboard.press('Escape');
  await expect(alert).toHaveCount(0);
  await expect(settings).toBeVisible();

  // 3) Re-trigger conflict, navigate by keyboard to Swap button, and activate via Enter.
  await pausePrimarySlot.click();
  await page.keyboard.press('Tab');
  await expect(alert).toBeVisible();
  const swapBtn = alert.getByRole('button', { name: '一键交换' });
  await expect(swapBtn).toBeVisible();
  await swapBtn.focus();
  await expect(swapBtn).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(alert).toHaveCount(0);
  await expect(pauseRow).toContainText('Tab');
  await expect(page.locator('[data-keybinding-action="global.camera_toggle"]')).toContainText(
    'Space',
  );

  expect(failures).toEqual([]);
});

test('800x600 Settings drawer keeps nav rail anchored with 0px shift and zero overflow across all 4 tabs', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await page.setViewportSize({ width: 800, height: 600 });
  await openBattle(page, 'interactive');

  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();
  const dialog = page.locator('[data-system-overlay="settings"]');
  await expect(dialog).toBeVisible();

  const nav = page.locator('[data-settings-nav="true"]');
  await expect(nav).toBeVisible();
  await expect.poll(async () => (await nav.boundingBox())?.x ?? -1, { timeout: 2_000 }).toBe(16);
  const baseNavBox = await nav.boundingBox();
  expect(baseNavBox).not.toBeNull();

  for (const tabName of ['常规与显示', '画面与性能', '音频', '键位与操控'] as const) {
    await page.getByRole('tab', { name: tabName }).click();
    const curNavBox = await nav.boundingBox();
    expect(curNavBox?.x).toBe(baseNavBox?.x);
    expect(curNavBox?.y).toBe(baseNavBox?.y);
    expect(curNavBox?.width).toBe(baseNavBox?.width);

    const box = await dialog.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
    }));
    expect(box.scrollW).toBeLessThanOrEqual(box.innerW);
    expect(box.scrollH).toBeLessThanOrEqual(box.innerH);
  }

  expect(failures).toEqual([]);
});

test('Behind-modal HUD is inert and Pause Hub keyboard nav works without re-clicking triggers or unpausing', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await openBattle(page, 'interactive');

  // 1) Click system-menu-trigger (≡), then ArrowDown -> Enter must open Settings (not re-click ≡).
  await page.getByTestId('system-menu-trigger').click();
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-system-overlay="settings"]')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toHaveCount(0);

  // 2) Click GaugePill Pause button (leaving DOM focus on HUD), open Pause Hub via Esc,
  //    then press Enter on focused primary CTA -> closes cleanly without unpausing behind modal.
  const topCenter = page.locator('[data-hud-slot="topCenter"]');
  await topCenter.getByRole('button', { name: /暂停/ }).click();
  await expect(topCenter.getByRole('button', { name: /继续/ })).toBeVisible();

  await page.keyboard.press('Escape');
  const pauseDialog = page.locator('[data-system-overlay="pause"]');
  await expect(pauseDialog).toBeVisible();
  await expect(pauseDialog).toContainText('返回战术暂停');

  await page.keyboard.press('Enter');
  await expect(pauseDialog).toHaveCount(0);
  await expect(topCenter.getByRole('button', { name: /继续/ })).toBeVisible();

  await expectSimulationPaused(page);

  expect(failures).toEqual([]);
});

test('Esc clears Controls search input first, then leaves Settings, and leaves Settings from Graphics range slider', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await openBattle(page, 'interactive');

  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();
  await page.getByRole('tab', { name: '键位与操控' }).click();

  const searchInput = page.getByRole('searchbox');
  await searchInput.click();
  await searchInput.fill('暂停');
  await expect(searchInput).toBeFocused();
  await expect(searchInput).toHaveValue('暂停');

  // First Esc clears search while staying inside Settings.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="settings"]')).toBeVisible();
  await expect(searchInput).toHaveValue('');

  // Second Esc returns to Pause Hub.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();

  // Open Graphics tab, focus the Grass Density range slider, press Esc -> returns to Pause Hub.
  await page.getByRole('button', { name: '系统设置' }).click();
  await page.getByRole('tab', { name: '画面与性能' }).click();
  const slider = page.getByRole('slider', { name: '草密度' });
  await slider.focus();
  await expect(slider).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();

  expect(failures).toEqual([]);
});

test('Pause Hub confirm drawer keeps title anchored with 0px jump and Controls tab toolbar stays single-line', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openBattle(page, 'interactive');

  await page.keyboard.press('Escape');
  const pauseDialog = page.locator('[data-system-overlay="pause"]');
  await expect(pauseDialog).toBeVisible();

  const title = pauseDialog.getByRole('heading', { name: '已暂停' });
  const titleBefore = await title.boundingBox();
  expect(titleBefore).not.toBeNull();

  // Open exit confirm drawer and assert header Y did not jump upward.
  await pauseDialog.getByRole('button', { name: '返回指挥中心' }).click();
  await expect(pauseDialog.getByRole('alert')).toBeVisible();
  const titleAfterExit = await title.boundingBox();
  expect(titleAfterExit).not.toBeNull();
  if (titleBefore !== null && titleAfterExit !== null) {
    expect(Math.abs(titleAfterExit.y - titleBefore.y)).toBeLessThanOrEqual(1);
  }

  // Esc dismisses confirm drawer only, keeping Pause Hub open and returning focus to trigger button.
  await page.keyboard.press('Escape');
  await expect(pauseDialog.getByRole('alert')).toHaveCount(0);
  await expect(pauseDialog.getByRole('button', { name: '返回指挥中心' })).toBeFocused();

  // Switch to Restart confirm drawer and assert header Y still did not jump.
  await pauseDialog.getByRole('button', { name: '重新开始本局' }).click();
  await expect(pauseDialog.getByRole('alert')).toBeVisible();
  const titleAfterRestart = await title.boundingBox();
  expect(titleAfterRestart).not.toBeNull();
  if (titleBefore !== null && titleAfterRestart !== null) {
    expect(Math.abs(titleAfterRestart.y - titleBefore.y)).toBeLessThanOrEqual(1);
  }

  await pauseDialog.getByRole('button', { name: '取消' }).click();
  await expect(pauseDialog.getByRole('alert')).toHaveCount(0);

  // Switch from General -> Controls and assert searchbox + category filter start on the exact same row.
  await pauseDialog.getByRole('button', { name: '系统设置' }).click();
  await expect(page.locator('[data-system-overlay="settings"]')).toBeVisible();
  await page.getByRole('tab', { name: '键位与操控' }).click();

  const searchBox = page.getByRole('searchbox');
  const categoryGroup = page.getByRole('radiogroup', { name: '键位与操控' });
  await expect(searchBox).toBeVisible();
  await expect(categoryGroup).toBeVisible();
  // Sample both centers in one frame during the tab transition. Control heights vary by font.
  const centers = await searchBox.or(categoryGroup).evaluateAll((controls) =>
    controls.map((control) => {
      const rect = control.getBoundingClientRect();
      return rect.y + rect.height / 2;
    }),
  );
  expect(centers).toHaveLength(2);
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);

  expect(failures).toEqual([]);
});

test('Restart confirmation resets the match while preserving toggled Bloom preference across restart and reload', async ({
  page,
}) => {
  // Two full deployments plus a restart can exceed the default timeout on software GL.
  test.setTimeout(180_000);
  const failures = collectFailures(page);
  await openBattle(page, 'interactive');

  // Switch to Build mode so we can deterministically verify match reset returns to Command mode.
  await page.keyboard.press('F2');
  await expect(page.locator('[data-mode="build"]')).toBeVisible();

  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();
  await page.getByRole('tab', { name: '画面与性能' }).click();

  const bloomSwitch = page.getByRole('switch', { name: '泛光 · Bloom' });
  await expect(bloomSwitch).toHaveAttribute('aria-checked', 'true');
  await bloomSwitch.click();
  await expect(bloomSwitch).toHaveAttribute('aria-checked', 'false');

  // Return to Pause Hub and confirm Restart.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeVisible();
  await page.getByRole('button', { name: '重新开始本局' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: '确认重开' }).click();

  await expect(page.locator('[data-system-overlay="pause"]')).toHaveCount(0);
  await expect(page.locator('[data-mode="command"]')).toBeVisible();
  await expect.poll(() => readSimTick(page), { timeout: 10_000 }).toBeGreaterThan(0);

  // Verify Bloom stayed off after Restart.
  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();
  await page.getByRole('tab', { name: '画面与性能' }).click();
  await expect(page.getByRole('switch', { name: '泛光 · Bloom' })).toHaveAttribute(
    'aria-checked',
    'false',
  );

  // Reload and verify Bloom stayed persisted.
  await page.reload();
  await deployFromHub(page);
  await expect.poll(() => readSimTick(page), { timeout: 15_000 }).toBeGreaterThan(0);

  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();
  await page.getByRole('tab', { name: '画面与性能' }).click();
  await expect(page.getByRole('switch', { name: '泛光 · Bloom' })).toHaveAttribute(
    'aria-checked',
    'false',
  );

  expect(failures).toEqual([]);
});

test('Audio tab defaults to muted, toggles unmuted, and persists across reload', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const failures = collectFailures(page);
  await openBattle(page, 'interactive');

  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();
  await page.getByRole('tab', { name: '音频' }).click();

  const muteSwitch = page.getByRole('switch', { name: '全局静音' });
  await expect(muteSwitch).toHaveAttribute('aria-checked', 'true');
  await muteSwitch.click();
  await expect(muteSwitch).toHaveAttribute('aria-checked', 'false');

  await page.reload();
  await deployFromHub(page);
  await expect.poll(() => readSimTick(page), { timeout: 15_000 }).toBeGreaterThan(0);

  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: '系统设置' }).click();
  await page.getByRole('tab', { name: '音频' }).click();
  await expect(page.getByRole('switch', { name: '全局静音' })).toHaveAttribute(
    'aria-checked',
    'false',
  );

  expect(failures).toEqual([]);
});

test.describe('English (en-US) 800x600 Settings layout', () => {
  test.use({ locale: 'en-US' });

  test('keeps nav rail anchored with 0px shift and zero overflow across all 4 English tabs', async ({
    page,
  }) => {
    const failures = collectFailures(page);
    await page.setViewportSize({ width: 800, height: 600 });
    await openBattle(page, 'interactive');

    await page.getByTestId('system-menu-trigger').click();
    await page.getByRole('button', { name: 'Settings' }).click();
    const dialog = page.locator('[data-system-overlay="settings"]');
    await expect(dialog).toBeVisible();

    const nav = page.locator('[data-settings-nav="true"]');
    await expect(nav).toBeVisible();
    await expect.poll(async () => (await nav.boundingBox())?.x ?? -1, { timeout: 2_000 }).toBe(16);
    const baseNavBox = await nav.boundingBox();
    expect(baseNavBox).not.toBeNull();

    for (const tabName of [
      'General & Display',
      'Graphics & Performance',
      'Audio',
      'Controls & Keys',
    ] as const) {
      await page.getByRole('tab', { name: tabName }).click();
      const curNavBox = await nav.boundingBox();
      expect(curNavBox?.x).toBe(baseNavBox?.x);
      expect(curNavBox?.y).toBe(baseNavBox?.y);
      expect(curNavBox?.width).toBe(baseNavBox?.width);

      const box = await dialog.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
        scrollH: document.documentElement.scrollHeight,
        innerH: window.innerHeight,
      }));
      expect(box.scrollW).toBeLessThanOrEqual(box.innerW);
      expect(box.scrollH).toBeLessThanOrEqual(box.innerH);

      const panelOverflow = await page
        .getByRole('tabpanel')
        .evaluate((el) => ({ scrollW: el.scrollWidth, clientW: el.clientWidth }));
      expect(panelOverflow.scrollW).toBeLessThanOrEqual(panelOverflow.clientW + 1);
    }

    expect(failures).toEqual([]);
  });
});
