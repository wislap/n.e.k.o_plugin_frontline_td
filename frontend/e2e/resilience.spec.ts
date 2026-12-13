// Browser resilience spec over the production build (static/ via vite preview):
// verifies WebGPU device loss / WebGL2 context loss pauses the sim, surfaces
// the recovery overlay, and cleanly remounts a non-flat canvas on restore.
import { expect, test } from '@playwright/test';
import {
  collectFailures,
  deployFromHub,
  expectBattlefieldRendered,
  expectSimulationPaused,
  MAIN_STAGE_CANVAS_SELECTOR,
  openBattle,
  readSimTick,
  waitForLayoutSettle,
} from './helpers';

const EXPECTED_DEVICE_LOSS_RE =
  /WebGPURenderer:\s*Web(?:GL|GPU)\s*Device Lost|WebGPU.*Device Lost|WebGL.*Context Lost/i;
const RECOVERY_ALERT_TEXT_RE = /WebGPU|WebGL|图形上下文|图形设备|渲染|graphics|GPU|device|context/i;

interface WindowWithResilienceHooks {
  __ftdLoseExt?: WEBGL_lose_context;
  __ftdTriggerRendererLoss?: () => void;
}

test('renderer device/context loss pauses sim, shows recovery overlay, and restores cleanly', async ({
  page,
}) => {
  let expectingDeviceLoss = false;
  const failures = collectFailures(page, {
    ignoreConsoleError: (text) => expectingDeviceLoss && EXPECTED_DEVICE_LOSS_RE.test(text),
  });

  await page.goto('/');
  await deployFromHub(page);

  await expect.poll(() => readSimTick(page), { timeout: 15_000 }).toBeGreaterThan(0);

  const lossMode = await page.evaluate((canvasSelector): 'webgl-ext' | 'renderer-hook' | 'none' => {
    const el = document.querySelector<HTMLCanvasElement>(canvasSelector);
    if (el === null) {
      return 'none';
    }
    const gl = el.getContext('webgl2') ?? el.getContext('webgl');
    if (gl !== null) {
      const ext = gl.getExtension('WEBGL_lose_context');
      if (ext !== null) {
        (window as unknown as WindowWithResilienceHooks).__ftdLoseExt = ext;
        return 'webgl-ext';
      }
    }
    if (
      typeof (window as unknown as WindowWithResilienceHooks).__ftdTriggerRendererLoss ===
      'function'
    ) {
      return 'renderer-hook';
    }
    return 'none';
  }, MAIN_STAGE_CANVAS_SELECTOR);
  expect(
    lossMode,
    'Neither WEBGL_lose_context nor __ftdTriggerRendererLoss hook is available on main stage canvas',
  ).not.toBe('none');

  expectingDeviceLoss = true;
  await page.evaluate((mode) => {
    const win = window as unknown as WindowWithResilienceHooks;
    if (mode === 'webgl-ext') {
      win.__ftdLoseExt?.loseContext();
    } else {
      win.__ftdTriggerRendererLoss?.();
    }
  }, lossMode);

  const recoveryAlert = page.locator('[role="alert"]', { hasText: RECOVERY_ALERT_TEXT_RE });
  await expect(recoveryAlert).toBeVisible();

  // Device/context loss must auto-pause a running sim.
  await expectSimulationPaused(page);

  // Restore context (WebGL extension) or click Rebuild (WebGPU device loss) ->
  // overlay disappears and remounted canvas renders non-flat pixels.
  if (lossMode === 'webgl-ext') {
    await page.evaluate(() => {
      (window as unknown as WindowWithResilienceHooks).__ftdLoseExt?.restoreContext();
    });
  } else {
    await recoveryAlert.getByRole('button').click();
  }
  await expect(recoveryAlert).toBeHidden({ timeout: 10_000 });
  expectingDeviceLoss = false;

  await expectBattlefieldRendered(page);
  expect(failures).toEqual([]);
});

test('low preset keeps the battlefield visible after re-enabling real-time shadows', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await openBattle(page, 'full');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /系统设置|Settings/i }).click();
  await page.getByRole('tab', { name: /画面与性能|Graphics/i }).click();
  await page.getByText(/^(流畅|Low)$/).click();
  const shadows = page.getByRole('switch', { name: /实时阴影|Real.time Shadows/i });
  await expect(shadows).toHaveAttribute('aria-checked', 'false');
  for (const checked of ['true', 'false', 'true']) {
    await shadows.click();
    await expect(shadows).toHaveAttribute('aria-checked', checked);
    // Let the renderer see each configuration before the next click.
    await waitForLayoutSettle(page);
  }
  const paused = await readSimTick(page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeHidden();
  await expect.poll(() => readSimTick(page)).toBeGreaterThan(paused);
  expect(failures).toEqual([]);
  await expectBattlefieldRendered(page);
});

test('recovery covers settings at 800x600 and keeps the match paused after closing menus', async ({
  page,
}) => {
  await openBattle(page, 'interactive');
  await page.setViewportSize({ width: 800, height: 600 });
  await page.keyboard.press('Escape');
  const pause = page.locator('[data-system-overlay="pause"]');
  await pause.getByRole('button', { name: /系统设置|Settings/i }).click();
  const settings = page.locator('[data-system-overlay="settings"]');
  await expect(settings).toBeVisible();
  const tick = await expectSimulationPaused(page);
  await page.evaluate(() =>
    (window as unknown as WindowWithResilienceHooks).__ftdTriggerRendererLoss?.(),
  );
  const rebuild = page.locator('[role="alert"] button');
  await expect(rebuild).toBeVisible();
  // Inert suppresses hit testing even when settings paints above recovery.
  expect(
    await rebuild.evaluate((button) => {
      const menu = document.querySelector<HTMLElement>('[data-system-overlay="settings"]');
      if (menu === null) return false;
      const inert = menu.inert;
      try {
        menu.inert = false;
        const r = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      } finally {
        menu.inert = inert;
      }
    }),
  ).toBe(true);
  await expect(rebuild).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rebuild).toBeHidden();
  await expect(settings).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(pause).toBeHidden();
  expect(await expectSimulationPaused(page)).toBe(tick);
});

test('loss during deploy settles the transition and rebuilds at tick zero until manual resume', async ({
  page,
}) => {
  const failures = collectFailures(page, {
    ignoreConsoleError: (text) => EXPECTED_DEVICE_LOSS_RE.test(text),
  });
  await page.goto('/');
  // Schedule device loss on the first deploy frame, before the two seed frames
  // finish. Avoid timing assumptions about GPU speed or the software fast path.
  await page.evaluate(() => {
    document.addEventListener(
      'click',
      (event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('[data-testid="hub-deploy-btn"]')
        ) {
          requestAnimationFrame(() => {
            (window as unknown as WindowWithResilienceHooks).__ftdTriggerRendererLoss?.();
          });
        }
      },
      { capture: true },
    );
  });
  await deployFromHub(page);
  const rebuild = page.locator('[role="alert"] button');
  await expect(rebuild).toBeVisible();
  const canvas = page.locator(MAIN_STAGE_CANVAS_SELECTOR).first();
  const lost = await canvas.elementHandle();
  await rebuild.click();
  await expect(rebuild).toBeHidden();
  await expect.poll(() => lost.evaluate((el) => el.isConnected)).toBe(false);
  await expect(canvas).toBeVisible();
  await expect(page.locator('[data-sim-tick]')).toHaveAttribute('data-sim-tick', '0');
  await page.keyboard.press('Space');
  await expect.poll(() => readSimTick(page), { timeout: 15000 }).toBeGreaterThan(0);
  expect(failures).toEqual([]);
});

test('host display SDK stub enables fullscreen button and toggles state cleanly', async ({
  page,
}) => {
  const failures = collectFailures(page);

  await page.addInitScript(() => {
    let state: {
      mode: 'normal' | 'fullscreen' | 'focus';
      supportedModes: ('fullscreen' | 'focus')[];
    } = {
      mode: 'normal',
      supportedModes: ['fullscreen'],
    };
    const listeners = new Set<(s: typeof state) => void>();
    const notify = (): void => {
      for (const listener of listeners) {
        listener(state);
      }
    };
    (window as unknown as { NekoPluginDisplay: unknown }).NekoPluginDisplay = {
      requestMode(mode: 'fullscreen' | 'focus') {
        state = { mode, supportedModes: ['fullscreen'] };
        notify();
        return Promise.resolve({ status: 'applied', state });
      },
      exit() {
        state = { mode: 'normal', supportedModes: ['fullscreen'] };
        notify();
        return Promise.resolve({ status: 'applied', state });
      },
      getState() {
        return Promise.resolve(state);
      },
      onStateChange(listener: (s: typeof state) => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
  });

  await page.goto('/');
  await deployFromHub(page);
  const middleRight = page.locator('[data-hud-slot="middleRight"]');
  const fsBtn = middleRight.getByRole('button', { name: /全屏|Fullscreen/ });
  await expect(fsBtn).toBeEnabled();
  await fsBtn.click();
  await expect(fsBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(fsBtn.locator('[class*="btnActive"]')).toHaveCount(1);
  await fsBtn.click();
  await expect(fsBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(fsBtn.locator('[class*="btnActive"]')).toHaveCount(0);

  expect(failures).toEqual([]);
});
