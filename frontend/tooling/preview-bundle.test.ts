import type { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  PREVIEW_CACHE_OUT_DIR,
  RELEASE_STATIC_OUT_DIR,
  buildPreviewEnv,
  killProcessTree,
  resolvePreviewOutDir,
} from './preview-bundle.ts';

describe('preview-bundle resolution helpers', () => {
  it('defaults to gitignored node_modules/.cache/preview-dist instead of ../static', () => {
    expect(resolvePreviewOutDir({ env: {} })).toBe(PREVIEW_CACHE_OUT_DIR);
    expect(PREVIEW_CACHE_OUT_DIR).toContain(path.join('node_modules', '.cache', 'preview-dist'));
  });

  it('switches to ../static when useStatic is true and honors explicit FTD_OUT_DIR otherwise', () => {
    expect(resolvePreviewOutDir({ useStatic: true, env: { FTD_OUT_DIR: 'ignored' } })).toBe(
      RELEASE_STATIC_OUT_DIR,
    );
    const custom = resolvePreviewOutDir({ env: { FTD_OUT_DIR: 'node_modules/.cache/custom' } });
    expect(custom).toContain(path.join('node_modules', '.cache', 'custom'));
  });

  it('injects FTD_OUT_DIR into child process env without mutating caller env', () => {
    const base: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
    const env = buildPreviewEnv(PREVIEW_CACHE_OUT_DIR, base);
    expect(env['FTD_OUT_DIR']).toBe(PREVIEW_CACHE_OUT_DIR);
    expect(env['PATH']).toBe('/usr/bin');
    expect(base['FTD_OUT_DIR']).toBeUndefined();
  });

  it('terminates preview process tree cleanly across Windows and fallback paths', () => {
    const runSync = vi.fn(() => ({ error: undefined })) as unknown as typeof spawnSync;
    const kill = vi.fn(() => true);
    killProcessTree({ pid: 4321, kill }, 'win32', runSync);
    expect(runSync).toHaveBeenCalledWith('taskkill', ['/PID', '4321', '/T', '/F'], {
      stdio: 'ignore',
    });
    expect(kill).not.toHaveBeenCalled();

    const failSync = vi.fn(() => ({ error: new Error('missing') })) as unknown as typeof spawnSync;
    killProcessTree({ pid: 4321, kill }, 'win32', failSync);
    expect(kill).toHaveBeenCalledTimes(1);

    killProcessTree(null, 'win32', runSync);
  });
});
