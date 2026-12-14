import { expect, test, type Locator, type Page } from '@playwright/test';
import { collectFailures, openBattle, MAIN_STAGE_CANVAS_SELECTOR } from './helpers';

import { TRANSITION_MS, easeInOut } from '../src/client/camera-math';

const SAMPLE_PHASES = [0.25, 0.5, 0.75];
const MAX_ALLOWED_MEAN_LUMINANCE = 205;
const MAX_LUMINANCE_SPIKE = 60;

test.use({ locale: 'zh-CN' });

interface FrameMetrics {
  meanLuminance: number;
  topBandLuminance: number;
  distinctColors: number;
}

async function bootAndWaitForScene(page: Page): Promise<Locator> {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openBattle(page, 'full');
  return page.locator(MAIN_STAGE_CANVAS_SELECTOR).first();
}

async function analyzePngFrames(page: Page, buffers: readonly Buffer[]): Promise<FrameMetrics[]> {
  const b64List = buffers.map((buf) => buf.toString('base64'));
  return page.evaluate(async (encodedFrames) => {
    const off = document.createElement('canvas');
    const ctx = off.getContext('2d');
    if (ctx === null) {
      return encodedFrames.map(() => ({
        meanLuminance: -1,
        topBandLuminance: -1,
        distinctColors: -1,
      }));
    }

    const results: FrameMetrics[] = [];
    for (const b64 of encodedFrames) {
      const image = new Image();
      image.src = `data:image/png;base64,${b64}`;
      await image.decode();

      if (off.width !== image.width || off.height !== image.height) {
        off.width = image.width;
        off.height = image.height;
      }
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(0, 0, off.width, off.height);

      let lumSum = 0;
      let sampleCount = 0;
      const colors = new Set<number>();

      // Sample every 16th pixel (~57k pixels at 1280x720) for accurate mean luminance.
      for (let i = 0; i + 2 < data.length; i += 4 * 16) {
        const r = data[i] ?? 0;
        const g = data[i + 1] ?? 0;
        const b = data[i + 2] ?? 0;
        lumSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        sampleCount += 1;
        if (sampleCount % 64 === 0) {
          colors.add((r << 16) | (g << 8) | b);
        }
      }

      // Measure top 22% horizon band luminance (every 8th pixel) to catch far-distance white wash.
      let topLumSum = 0;
      let topCount = 0;
      const topBandLimit = Math.floor(off.height * 0.22) * off.width * 4;
      for (let i = 0; i + 2 < topBandLimit && i + 2 < data.length; i += 4 * 8) {
        const r = data[i] ?? 0;
        const g = data[i + 1] ?? 0;
        const b = data[i + 2] ?? 0;
        topLumSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        topCount += 1;
      }

      results.push({
        meanLuminance: sampleCount > 0 ? lumSum / sampleCount : -1,
        topBandLuminance: topCount > 0 ? topLumSum / topCount : -1,
        distinctColors: colors.size,
      });
    }
    return results;
  }, b64List);
}

// Advance time independently of PNG encoding while leaving RAF and timers live.
async function sampleTransitionFrames(
  page: Page,
  canvas: Locator,
  targetButton: Locator,
  mode: 'spectate' | 'tactical',
  reverse = false,
): Promise<FrameMetrics[]> {
  const shots: Buffer[] = [];
  const start = await canvas.evaluate((el) => {
    el.setAttribute('data-camera-transition', '');
    const now = Math.floor(performance.now());
    performance.now = () => now;
    return now;
  });
  try {
    await page.keyboard.press('Tab');
    await expect(targetButton).toBeVisible();
    const at = (phase: number) => (mode === 'tactical' ? easeInOut(phase) : 1 - easeInOut(phase));
    await expect(canvas).toHaveAttribute('data-camera-transition', `${mode}:${at(0)}`);
    for (const phase of reverse ? [0.5] : SAMPLE_PHASES) {
      await page.evaluate(
        (ms) => {
          performance.now = () => ms;
        },
        start + TRANSITION_MS * phase,
      );
      await expect(canvas).toHaveAttribute('data-camera-transition', `${mode}:${at(phase)}`);
      if (reverse) {
        await page.keyboard.press('Tab');
        await expect(canvas).toHaveAttribute('data-camera-transition', 'spectate:0.5');
      } else {
        shots.push(await canvas.screenshot({ animations: 'allow' }));
      }
    }
  } finally {
    await page.evaluate(() => {
      Reflect.deleteProperty(performance, 'now');
    });
  }
  await expect(canvas).toHaveAttribute(
    'data-camera-transition',
    reverse || mode === 'spectate' ? 'spectate:0' : 'tactical:1',
  );
  return analyzePngFrames(page, shots);
}

function assertTransitionFramesClean(
  label: string,
  frames: FrameMetrics[],
  maxBaselineMeanLum: number,
  maxBaselineTopBandLum: number,
): void {
  expect(frames).toHaveLength(SAMPLE_PHASES.length);
  for (const [idx, frame] of frames.entries()) {
    expect(frame.distinctColors, `${label} frame ${idx} should not be flat`).toBeGreaterThan(4);
    expect(
      frame.meanLuminance,
      `${label} frame ${idx} luminance=${frame.meanLuminance.toFixed(1)} flashed white`,
    ).toBeLessThan(MAX_ALLOWED_MEAN_LUMINANCE);
    expect(
      frame.meanLuminance,
      `${label} frame ${idx} spiked above baselines (${maxBaselineMeanLum.toFixed(1)})`,
    ).toBeLessThanOrEqual(maxBaselineMeanLum + MAX_LUMINANCE_SPIKE);
    expect(
      frame.topBandLuminance,
      `${label} frame ${idx} far horizon washed white (${frame.topBandLuminance.toFixed(1)} > ${(maxBaselineTopBandLum + 12).toFixed(1)})`,
    ).toBeLessThanOrEqual(maxBaselineTopBandLum + 12);
  }
}

function assertNoPageFailures(failures: readonly string[]): void {
  for (const failure of failures) {
    expect(failure).not.toContain('ShaderCompileError');
  }
  expect(failures).toEqual([]);
}

async function captureBaselineFrame(
  page: Page,
  canvas: Locator,
  label: string,
): Promise<FrameMetrics> {
  const shot = await canvas.screenshot({ animations: 'allow' });
  const [metrics] = await analyzePngFrames(page, [shot]);
  expect(metrics, `Missing baseline ${label} frame metrics`).toBeDefined();
  if (metrics === undefined) {
    throw new Error(`Missing baseline ${label} frame metrics`);
  }
  expect(metrics.distinctColors).toBeGreaterThan(4);
  expect(metrics.meanLuminance).toBeGreaterThanOrEqual(0);
  expect(metrics.meanLuminance).toBeLessThan(MAX_ALLOWED_MEAN_LUMINANCE);
  return metrics;
}

test('3D -> 2D camera transition never flashes or washes the far horizon white', async ({
  page,
}) => {
  const failures = collectFailures(page);
  const canvas = await bootAndWaitForScene(page);
  const middleRight = page.locator('[data-hud-slot="middleRight"]');

  await expect(middleRight.getByRole('button', { name: /观战视角/ })).toBeVisible();
  const baseline3d = await captureBaselineFrame(page, canvas, '3D');

  const forwardMetrics = await sampleTransitionFrames(
    page,
    canvas,
    middleRight.getByRole('button', { name: /战术视角/ }),
    'tactical',
  );
  const baseline2d = await captureBaselineFrame(page, canvas, '2D');

  const maxBaselineMeanLum = Math.max(baseline3d.meanLuminance, baseline2d.meanLuminance);
  const maxBaselineTopBandLum = Math.max(baseline3d.topBandLuminance, baseline2d.topBandLuminance);
  assertTransitionFramesClean('3D->2D', forwardMetrics, maxBaselineMeanLum, maxBaselineTopBandLum);
  assertNoPageFailures(failures);
});

test('2D -> 3D camera transition never flashes white and survives mid-transition reversal', async ({
  page,
}) => {
  const failures = collectFailures(page);
  const canvas = await bootAndWaitForScene(page);
  const middleRight = page.locator('[data-hud-slot="middleRight"]');

  await expect(middleRight.getByRole('button', { name: /观战视角/ })).toBeVisible();
  const baseline3d = await captureBaselineFrame(page, canvas, '3D');

  await canvas.evaluate((el) => {
    el.setAttribute('data-camera-transition', '');
  });
  await page.keyboard.press('Tab');
  await expect(middleRight.getByRole('button', { name: /战术视角/ })).toBeVisible();
  await expect(canvas).toHaveAttribute('data-camera-transition', 'tactical:1');
  const baseline2d = await captureBaselineFrame(page, canvas, '2D');

  const returnMetrics = await sampleTransitionFrames(
    page,
    canvas,
    middleRight.getByRole('button', { name: /观战视角/ }),
    'spectate',
  );
  const maxBaselineMeanLum = Math.max(baseline3d.meanLuminance, baseline2d.meanLuminance);
  const maxBaselineTopBandLum = Math.max(baseline3d.topBandLuminance, baseline2d.topBandLuminance);
  assertTransitionFramesClean('2D->3D', returnMetrics, maxBaselineMeanLum, maxBaselineTopBandLum);

  await sampleTransitionFrames(
    page,
    canvas,
    middleRight.getByRole('button', { name: /战术视角/ }),
    'tactical',
    true,
  );
  await expect(middleRight.getByRole('button', { name: /观战视角/ })).toBeVisible();
  await captureBaselineFrame(page, canvas, 'reversed 3D');
  assertNoPageFailures(failures);
});

test('the first Hub frame includes the room when a long frame skips the exit curtain', async ({
  page,
}) => {
  const failures = collectFailures(page);
  const canvas = await bootAndWaitForScene(page);
  await canvas.evaluate((el) => {
    el.setAttribute('data-camera-transition', '');
  });
  await page.keyboard.press('Tab');
  await expect(canvas).toHaveAttribute('data-camera-transition', 'tactical:1');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '返回指挥中心' }).click();

  // Jump the exit clock across both midpoint and completion in one RAF.
  // Read the drawing buffer before a second frame can hide a missing room.
  const first = await page
    .getByRole('button', { name: /确认返回/ })
    .evaluate(async (button, selector) => {
      const stage = document.querySelector<HTMLCanvasElement>(selector);
      if (!stage || !(button instanceof HTMLButtonElement))
        throw new Error('Missing stage or exit button');
      const now = performance.now.bind(performance);
      button.click();
      performance.now = () => now() + 800;
      try {
        return await new Promise<string>((resolve) => {
          requestAnimationFrame(() => {
            resolve(stage.toDataURL().split(',')[1] ?? '');
          });
        });
      } finally {
        performance.now = now;
      }
    }, MAIN_STAGE_CANVAS_SELECTOR);
  await expect(page.getByTestId('hub-screen')).toBeVisible();
  const [frame] = await analyzePngFrames(page, [Buffer.from(first, 'base64')]);
  const settled = await captureBaselineFrame(page, canvas, 'Hub');
  // The avatar alone occupies the bottom of the canvas. The top band sees only the room.
  expect(frame?.topBandLuminance).toBeGreaterThan(settled.topBandLuminance * 0.4);
  assertNoPageFailures(failures);
});
