import { defineConfig, devices } from '@playwright/test';
import { resolveChromiumGpuConfig } from './tooling/browser-gl.ts';

const isCI = process.env['CI'] !== undefined;
const gpu = resolveChromiumGpuConfig();

// Serves the real production build in static/ (npm run build output)
// via `vite preview` — the e2e suite never uses the dev server.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  // 4 workers locally avoid 9-way D3D11 GPU context contention during
  // WEBGL_lose_context recovery tests while keeping runs around 15s.
  // CI keeps 1 worker: concurrent SwiftShader + SimWorker browsers starve
  // main-thread timers and input events on 4-vCPU runners.
  workers: isCI ? 1 : 4,
  retries: isCI ? 1 : 0,
  // Software rendering on shared 4-vCPU CI VMs is ~2.5-3x slower than desktop CPUs.
  timeout: isCI ? 90_000 : 60_000,
  reporter: isCI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    // Avoid recording CDP traces on every passing CI test (+~24% overhead);
    // capture traces only when a failing test retries on CI, or on failure locally.
    trace: isCI ? 'on-first-retry' : 'retain-on-failure',
    ...(gpu.channel !== undefined ? { channel: gpu.channel } : {}),
    // Native bundled Chromium WebGPU locally on Windows (no-op under CI / non-Windows).
    launchOptions: { args: gpu.args },
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(gpu.channel !== undefined ? { channel: gpu.channel } : {}),
      },
    },
  ],
  webServer: {
    command: 'npx vite preview --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: process.env['CI'] === undefined,
    timeout: 30_000,
  },
});
