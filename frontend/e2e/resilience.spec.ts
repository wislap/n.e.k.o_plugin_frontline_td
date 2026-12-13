// Browser resilience spec over the production build (static/ via vite preview):
// verifies WebGPU device loss / WebGL2 context loss pauses the sim, surfaces
// the recovery overlay, and cleanly remounts a non-flat canvas on restore.
import { expect, test } from '@playwright/test';
import {
  collectFailures,
  deployFromHub,
  expectSimulationPaused,
  MAIN_STAGE_CANVAS_SELECTOR,
  openBattle,
  readSimTick,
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

  const restoredCanvas = page.locator(MAIN_STAGE_CANVAS_SELECTOR).first();
  await expect(restoredCanvas).toBeVisible();

  await expect
    .poll(
      async () => {
        const shot = await restoredCanvas.screenshot();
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
          const { data } = ctx.getImageData(0, 0, off.width, off.height);
          const colors = new Set<number>();
          for (let i = 0; i + 2 < data.length; i += 4 * 997) {
            colors.add(((data[i] ?? 0) << 16) | ((data[i + 1] ?? 0) << 8) | (data[i + 2] ?? 0));
          }
          return colors.size;
        }, shot.toString('base64'));
      },
      { timeout: 15_000 },
    )
    .toBeGreaterThan(4);

  expect(failures).toEqual([]);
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
