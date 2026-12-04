// Browser resilience spec over the production build (static/ via vite preview):
// verifies WebGL context loss pauses the sim, surfaces the recovery overlay,
// and cleanly remounts a non-flat canvas once the context is restored.
import { expect, test } from '@playwright/test';
import { deployFromHub } from './helpers';

const SDK_404 = '/plugin-ui-sdk/display.js';

interface WindowWithLoseExt {
  __ftdLoseExt?: WEBGL_lose_context;
}

test('WebGL context loss pauses sim, shows recovery overlay, and restores cleanly', async ({
  page,
}) => {
  const failures: string[] = [];
  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.message}`);
  });
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.location().url.includes(SDK_404)) {
      failures.push(`console.error: ${message.text()}`);
    }
  });
  page.on('requestfailed', (request) => {
    if (!request.url().includes(SDK_404)) {
      failures.push(`requestfailed: ${request.url()}`);
    }
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().includes(SDK_404)) {
      failures.push(`http ${response.status()}: ${response.url()}`);
    }
  });

  await page.goto('/');
  await deployFromHub(page);

  const tickEl = page.locator('[data-sim-tick]');

  const readTick = async (): Promise<number> =>
    Number((await tickEl.getAttribute('data-sim-tick')) ?? '-1');

  await expect.poll(readTick, { timeout: 15_000 }).toBeGreaterThan(0);

  const hasLoseExt = await page.evaluate(() => {
    const el = document.querySelector('canvas');
    if (el === null) {
      return false;
    }
    const gl = el.getContext('webgl2') ?? el.getContext('webgl');
    if (gl === null) {
      return false;
    }
    const ext = gl.getExtension('WEBGL_lose_context');
    if (ext === null) {
      return false;
    }
    (window as unknown as WindowWithLoseExt).__ftdLoseExt = ext;
    return true;
  });
  test.skip(!hasLoseExt, 'WEBGL_lose_context extension unavailable');

  await page.evaluate(() => {
    (window as unknown as WindowWithLoseExt).__ftdLoseExt?.loseContext();
  });

  const recoveryAlert = page.locator('[role="alert"]', { hasText: /WebGL/ });
  await expect(recoveryAlert).toBeVisible();

  // Context loss must auto-pause a running sim.
  let pausedAt = -1;
  await expect
    .poll(
      async () => {
        const a = await readTick();
        await page.waitForTimeout(250);
        const b = await readTick();
        pausedAt = a === b ? a : -1;
        return pausedAt;
      },
      { timeout: 10_000 },
    )
    .not.toBe(-1);
  await page.waitForTimeout(600);
  expect(await readTick()).toBe(pausedAt);

  // Restore context -> overlay disappears and remounted canvas renders non-flat pixels.
  await page.evaluate(() => {
    (window as unknown as WindowWithLoseExt).__ftdLoseExt?.restoreContext();
  });
  await expect(recoveryAlert).toBeHidden({ timeout: 10_000 });

  const restoredCanvas = page.locator('canvas').first();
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

test('host display SDK stub enables fullscreen button and toggles state cleanly', async ({
  page,
}) => {
  const failures: string[] = [];
  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.message}`);
  });
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.location().url.includes(SDK_404)) {
      failures.push(`console.error: ${message.text()}`);
    }
  });
  page.on('requestfailed', (request) => {
    if (!request.url().includes(SDK_404)) {
      failures.push(`requestfailed: ${request.url()}`);
    }
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().includes(SDK_404)) {
      failures.push(`http ${response.status()}: ${response.url()}`);
    }
  });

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
