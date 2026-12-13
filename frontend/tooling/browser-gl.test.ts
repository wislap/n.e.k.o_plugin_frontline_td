import { describe, expect, it } from 'vitest';
import { chromiumLaunchOptions, resolveChromiumGpuConfig } from './browser-gl.ts';

describe('resolveChromiumGpuConfig', () => {
  it('defaults to bundled Chromium native WebGPU on local Windows', () => {
    const config = resolveChromiumGpuConfig({ platform: 'win32', env: {} });
    expect(config.mode).toBe('webgpu');
    expect(config.channel).toBe('chromium');
    expect(config.args).toContain('--enable-unsafe-webgpu');
    expect(chromiumLaunchOptions(config)).toEqual({
      channel: 'chromium',
      args: config.args,
    });
  });

  it('supports WebGL2 fallback via FTD_GPU=webgl or forceMode without channel override', () => {
    const fromEnv = resolveChromiumGpuConfig({
      platform: 'win32',
      env: { FTD_GPU: 'webgl' },
    });
    expect(fromEnv.mode).toBe('webgl');
    expect('channel' in fromEnv).toBe(false);
    expect(fromEnv.args).not.toContain('--enable-unsafe-webgpu');
    const launch = chromiumLaunchOptions(fromEnv);
    expect('channel' in launch).toBe(false);
    expect(launch.args).toEqual(fromEnv.args);

    const forced = resolveChromiumGpuConfig({
      platform: 'win32',
      env: {},
      forceMode: 'webgl',
    });
    expect(forced.mode).toBe('webgl');
    expect('channel' in forced).toBe(false);
    expect(forced.args).not.toContain('--enable-unsafe-webgpu');
  });

  it('falls back to software mode for FTD_GL=software, CI, and non-Windows platforms', () => {
    const softwareEnv = resolveChromiumGpuConfig({
      platform: 'win32',
      env: { FTD_GL: 'software' },
    });
    expect(softwareEnv).toEqual({ mode: 'software', args: [] });
    expect('channel' in chromiumLaunchOptions(softwareEnv)).toBe(false);

    const ciEnv = resolveChromiumGpuConfig({
      platform: 'win32',
      env: { CI: 'true' },
    });
    expect(ciEnv).toEqual({ mode: 'software', args: [] });
    expect('channel' in chromiumLaunchOptions(ciEnv)).toBe(false);

    const linux = resolveChromiumGpuConfig({ platform: 'linux', env: {} });
    expect(linux).toEqual({ mode: 'software', args: [] });
    expect('channel' in chromiumLaunchOptions(linux)).toBe(false);
  });
});

it('opts Linux into Vulkan explicitly and keeps software overrides', () => {
  const opts = { platform: 'linux', env: { FTD_GPU: 'webgpu' } } as const;
  expect(resolveChromiumGpuConfig(opts).args).toContain('--use-angle=vulkan');
  for (const override of [{ CI: 'true' }, { FTD_GL: 'software' }]) {
    expect(resolveChromiumGpuConfig({ ...opts, env: { ...opts.env, ...override } }).mode).toBe(
      'software',
    );
  }
  expect(resolveChromiumGpuConfig({ ...opts, forceMode: 'webgl' }).mode).toBe('software');
});

it('allows an explicit Linux hardware WebGL2 probe without changing software and CI runs', () => {
  const opts = { platform: 'linux', env: { FTD_GPU: 'webgl' }, forceMode: 'webgl' } as const;
  expect(resolveChromiumGpuConfig(opts).mode).toBe('webgl');
  expect(resolveChromiumGpuConfig(opts).args).toContain('--use-angle=vulkan');
  expect(resolveChromiumGpuConfig({ ...opts, env: { ...opts.env, CI: 'true' } }).mode).toBe(
    'software',
  );
  expect(resolveChromiumGpuConfig({ ...opts, env: { ...opts.env, FTD_GL: 'software' } }).mode).toBe(
    'software',
  );
});
