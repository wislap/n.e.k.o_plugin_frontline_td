// Browser resilience spec over the production build (static/ via vite preview):
// verifies WebGPU device loss / WebGL2 context loss pauses the sim, surfaces
// the recovery overlay, and cleanly remounts a non-flat canvas on restore.
import { expect, test } from '@playwright/test';
import {
  beginDeployment,
  collectFailures,
  deployFromHub,
  expectBattlefieldRendered,
  expectSimulationPaused,
  installGpuPipelineProbe,
  MAIN_STAGE_CANVAS_SELECTOR,
  openBattle,
  readGpuPipelineSummary,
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

for (const backend of ['default', 'webgl'] as const) {
  test(`${backend} renderer loss pauses sim, shows recovery overlay, and restores cleanly`, async ({
    page,
  }) => {
    let expectingDeviceLoss = false;
    const failures = collectFailures(page, {
      ignoreConsoleError: (text) => expectingDeviceLoss && EXPECTED_DEVICE_LOSS_RE.test(text),
    });

    page.on('console', (message) => {
      if (/INVALID_OPERATION:.*does not belong to this context/i.test(message.text())) {
        failures.push(message.text());
      }
    });
    await page.goto(backend === 'webgl' ? '/?renderer=webgl' : '/');
    await deployFromHub(page);

    await expect.poll(() => readSimTick(page), { timeout: 15_000 }).toBeGreaterThan(0);

    const lossMode = await page.evaluate(
      (canvasSelector): 'webgl-ext' | 'renderer-hook' | 'none' => {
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
      },
      MAIN_STAGE_CANVAS_SELECTOR,
    );
    expect(
      lossMode,
      'Neither WEBGL_lose_context nor __ftdTriggerRendererLoss hook is available on main stage canvas',
    ).not.toBe('none');

    const oldCanvas = await page.locator(MAIN_STAGE_CANVAS_SELECTOR).first().elementHandle();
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
      // Retire old WebGL handles before the browser restores this context.
      await expect.poll(() => oldCanvas.evaluate((el) => el.isConnected)).toBe(false);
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
}

for (const preset of ['low', 'high'] as const) {
  test(`${preset} preset keeps the battlefield visible after re-enabling real-time shadows`, async ({
    page,
  }) => {
    const failures = collectFailures(page);
    await installGpuPipelineProbe(page);
    await openBattle(page, 'full');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /系统设置|Settings/i }).click();
    await page.getByRole('tab', { name: /画面与性能|Graphics/i }).click();
    await page.getByText(preset === 'low' ? /^(流畅|Low)$/ : /^(高画质|High)$/).click();
    const shadows = page.getByRole('switch', { name: /实时阴影|Real.time Shadows/i });
    const high = preset === 'high';
    await expect(shadows).toHaveAttribute('aria-checked', String(high));
    await waitForLayoutSettle(page);
    const before = await readGpuPipelineSummary(page);
    for (const checked of high ? [false, true] : [true, false, true]) {
      await shadows.click();
      await expect(shadows).toHaveAttribute('aria-checked', String(checked));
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
    const after = await readGpuPipelineSummary(page);
    expect(after.uncapturedErrors).toEqual([]);
    if (high && before.webgpuActive) {
      expect(before.bloomTargets).toBeGreaterThan(0);
      expect(after.bloomTargets).toBe(before.bloomTargets);
    }
  });
}

test('changing Bloom and SMAA retains the scene AO target until GTAO changes', async ({ page }) => {
  const failures = collectFailures(page);
  await installGpuPipelineProbe(page);
  await openBattle(page, 'full');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /系统设置|Settings/i }).click();
  await page.getByRole('tab', { name: /画面与性能|Graphics/i }).click();
  await page.getByText(/^(高画质|High)$/).click();
  await waitForLayoutSettle(page);

  const cycle = async (name: RegExp) => {
    const toggle = page.getByRole('switch', { name });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    for (const checked of [false, true]) {
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-checked', String(checked));
      await waitForLayoutSettle(page);
    }
  };

  const before = await readGpuPipelineSummary(page);
  await cycle(/Bloom/i);
  await cycle(/SMAA/i);
  const output = await readGpuPipelineSummary(page);
  await cycle(/GTAO/i);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-system-overlay="pause"]')).toBeHidden();
  await expectBattlefieldRendered(page);
  const scene = await readGpuPipelineSummary(page);
  expect(failures).toEqual([]);
  expect(scene.uncapturedErrors).toEqual([]);
  if (before.webgpuActive) {
    expect(before.gtaoTargets).toBeGreaterThan(0);
    expect(output.bloomTargets).toBeGreaterThan(before.bloomTargets);
    expect(output.gtaoTargets).toBe(before.gtaoTargets);
    expect(scene.gtaoTargets).toBeGreaterThan(output.gtaoTargets);
  }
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

for (const [kind, action] of [
  ['sim', 'resume'],
  ['sim', 'cancel'],
  ['terrain', 'resume'],
  ['terrain', 'cancel'],
  ['terrain-atlas', 'resume'],
  ['terrain-atlas', 'cancel'],
  ['battle-detail', 'resume'],
  ['battle-detail', 'cancel'],
] as const) {
  test(`delayed ${kind} worker keeps the Hub visible through resize and supports ${action}`, async ({
    page,
  }) => {
    const failures = collectFailures(page);
    const worker = `**/${kind}-worker-*.js`;
    let releaseWorker!: () => void;
    const pending = new Promise<void>((resolve) => {
      releaseWorker = resolve;
    });
    let requests = 0;
    await page.route(worker, async (route) => {
      requests++;
      await pending;
      await route.continue();
    });
    try {
      await page.goto('/');
      await beginDeployment(page);
      await expect.poll(() => requests).toBe(1);
      const cancel = page.getByTestId('deployment-wait').getByRole('button');
      // No terrain yet, even after the compiler deadline and animation cap.
      await expect(cancel).toBeVisible({ timeout: 12_000 });
      await page.setViewportSize({ width: 960, height: 600 });
      await expectBattlefieldRendered(page);
      await expect(page.locator('[data-sim-tick]')).toHaveCount(0);
      if (action === 'cancel') {
        await cancel.click();
        await expect(page.getByTestId('hub-screen')).toBeVisible();
      }
    } finally {
      releaseWorker();
    }
    if (action === 'cancel') await deployFromHub(page);
    await expect.poll(() => readSimTick(page), { timeout: 15_000 }).toBeGreaterThan(0);
    // Both page-owned bakes survive cancellation and are shared by the next match.
    if (kind === 'terrain-atlas' || kind === 'battle-detail') expect(requests).toBe(1);
    await expect(page.getByTestId('deployment-wait').getByRole('button')).toHaveCount(0);
    await expectBattlefieldRendered(page);
    expect(failures).toEqual([]);
  });
}

for (const kind of ['terrain', 'terrain-atlas', 'battle-detail'] as const) {
  test(`a failed ${kind} worker still lets the player enter the battle`, async ({ page }) => {
    const failures = collectFailures(page);
    const failure = `Simulated ${kind} worker failure`;
    await page.route(`**/${kind}-worker-*.js`, async (route) => {
      await route.fulfill({
        contentType: 'application/javascript',
        body: `throw new Error('${failure}');`,
      });
    });
    const fallback = page.waitForEvent(
      'console',
      (message) =>
        message.type() === 'warning' &&
        message.text().includes('Render worker failed') &&
        message.text().includes(failure),
    );
    await openBattle(page, 'full');
    await fallback;
    await expectBattlefieldRendered(page);
    expect(failures).toEqual([]);
  });
}

test('restart retains the battlefield until the new worker snapshot arrives', async ({ page }) => {
  const failures = collectFailures(page);
  await openBattle(page, 'full');
  await page.getByTestId('system-menu-trigger').click();
  await page.getByRole('button', { name: /重新开始本局|Restart Match/i }).click();

  // A restart reuses the existing worker, so delaying its script URL would have no effect.
  const release = await page.evaluateHandle(() => {
    let resume: (() => void) | undefined;
    Worker.prototype.postMessage = new Proxy(Reflect.get(Worker.prototype, 'postMessage'), {
      apply(target, worker: Worker, args: unknown[]) {
        const message = args[0] as { kind?: string } | null;
        const send = () => {
          Reflect.apply(target, worker, args);
        };
        if (message?.kind !== 'restart') {
          send();
          return;
        }
        Worker.prototype.postMessage = target;
        resume = send;
      },
    });
    return () => {
      if (!resume) throw new Error('Restart was not intercepted');
      resume();
    };
  });
  await page.getByRole('button', { name: /^(确认重开|Restart)$/i }).click();
  await expect(page.locator('[data-system-overlay="pause"]')).toHaveCount(0);
  await waitForLayoutSettle(page);
  try {
    await expectBattlefieldRendered(page);
  } finally {
    await release.evaluate((resume) => {
      resume();
    });
  }
  await expect.poll(() => readSimTick(page), { timeout: 15_000 }).toBeGreaterThan(0);
  await expectBattlefieldRendered(page);
  expect(failures).toEqual([]);
});
