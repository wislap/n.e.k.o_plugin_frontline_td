/**
 * Shared Chromium GPU selection for shots, perf-probe, and Playwright E2E.
 *
 * Playwright 1.49+ splits headless Chromium into `chromium_headless_shell`
 * (default when `channel` is unset, which strips `dxcompiler.dll` on Windows
 * and silently forces WebGPURenderer into WebGL2 fallback) and the bundled
 * full `chromium` binary (`channel: 'chromium'`, `--headless=new`), which ships
 * full ANGLE/D3D11 + DXC WebGPU support.
 *
 * On local Windows without `CI`, we default to bundled native WebGPU
 * (`channel: 'chromium'` + `--enable-unsafe-webgpu`). `FTD_GPU=webgl` selects
 * hardware ANGLE/D3D11 WebGL2 fallback testing, while `FTD_GL=software`, `CI`,
 * and non-Windows hosts keep software defaults unless Linux opts into Vulkan
 * with FTD_GPU=webgpu or FTD_GPU=webgl.
 */
type ChromiumGpuMode = 'webgpu' | 'webgl' | 'software';

export interface ChromiumGpuConfig {
  readonly mode: ChromiumGpuMode;
  readonly channel?: 'chromium';
  readonly args: string[];
}

export interface ResolveChromiumGpuOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly forceMode?: 'webgpu' | 'webgl';
}

export function resolveChromiumGpuConfig(
  options: ResolveChromiumGpuOptions = {},
): ChromiumGpuConfig {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (env['FTD_GL'] === 'software' || env['CI'] !== undefined) {
    return { mode: 'software', args: [] };
  }
  const linuxMode = env['FTD_GPU'];
  if (
    platform === 'linux' &&
    (linuxMode === 'webgpu' || linuxMode === 'webgl') &&
    (options.forceMode === undefined || options.forceMode === linuxMode)
  ) {
    return {
      mode: linuxMode,
      args: [
        '--enable-gpu',
        '--use-angle=vulkan',
        '--enable-features=Vulkan',
        '--ignore-gpu-blocklist',
        linuxMode === 'webgpu' ? '--enable-unsafe-webgpu' : '--disable-webgpu',
      ],
    };
  }
  if (platform !== 'win32') return { mode: 'software', args: [] };
  const mode = options.forceMode ?? (env['FTD_GPU'] === 'webgl' ? 'webgl' : 'webgpu');
  if (mode === 'webgl') {
    return {
      mode: 'webgl',
      args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
    };
  }
  return {
    mode: 'webgpu',
    channel: 'chromium',
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
  };
}

export function chromiumLaunchOptions(config: ChromiumGpuConfig = resolveChromiumGpuConfig()): {
  readonly channel?: 'chromium';
  readonly args: string[];
} {
  return config.channel !== undefined
    ? { channel: config.channel, args: config.args }
    : { args: config.args };
}
