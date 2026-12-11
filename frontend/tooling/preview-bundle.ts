/**
 * Ephemeral preview bundle builder for local visual/perf probes (`shots.ts`, `perf-probe.ts`).
 *
 * By default, builds current `src/` into `node_modules/.cache/preview-dist` via `FTD_OUT_DIR`
 * so iterative probes always test fresh code without dirtying the git-tracked `../static/`
 * release directory. Pass `{ useStatic: true }` (`--use-static`) only when explicitly
 * verifying an already-built `../static/` release bundle.
 */
import { spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const FRONTEND_ROOT = path.resolve(import.meta.dirname, '..');
const VITE_BIN = path.join(FRONTEND_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');

export const PREVIEW_CACHE_OUT_DIR = path.join(
  FRONTEND_ROOT,
  'node_modules',
  '.cache',
  'preview-dist',
);
export const RELEASE_STATIC_OUT_DIR = path.resolve(FRONTEND_ROOT, '..', 'static');

export interface PreviewBundleOptions {
  readonly useStatic?: boolean | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly quiet?: boolean | undefined;
}

export function resolvePreviewOutDir(opts?: PreviewBundleOptions): string {
  if (opts?.useStatic === true) {
    return RELEASE_STATIC_OUT_DIR;
  }
  const envOut = (opts?.env ?? process.env)['FTD_OUT_DIR']?.trim();
  if (envOut !== undefined && envOut !== '') {
    return path.resolve(FRONTEND_ROOT, envOut);
  }
  return PREVIEW_CACHE_OUT_DIR;
}

export function buildPreviewEnv(
  outDir: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return {
    ...baseEnv,
    FTD_OUT_DIR: outDir,
  };
}

export function preparePreviewBundle(opts?: PreviewBundleOptions): {
  readonly outDir: string;
  readonly env: NodeJS.ProcessEnv;
} {
  const outDir = resolvePreviewOutDir(opts);
  const env = buildPreviewEnv(outDir, opts?.env ?? process.env);

  if (opts?.useStatic === true) {
    const indexHtml = path.join(outDir, 'index.html');
    if (!existsSync(indexHtml)) {
      throw new Error(
        `release bundle not found at ${indexHtml}; run "npm run build" first or omit --use-static`,
      );
    }
    return { outDir, env };
  }

  const res = spawnSync(process.execPath, [VITE_BIN, 'build'], {
    cwd: FRONTEND_ROOT,
    env,
    encoding: 'utf8',
    stdio: opts?.quiet === true ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  if (res.error !== undefined) {
    throw res.error;
  }
  if (res.status !== 0) {
    if (opts?.quiet === true) {
      if (typeof res.stdout === 'string' && res.stdout !== '') {
        process.stderr.write(res.stdout);
      }
      if (typeof res.stderr === 'string' && res.stderr !== '') {
        process.stderr.write(res.stderr);
      }
    }
    throw new Error(`ephemeral preview build failed with exit code ${String(res.status)}`);
  }
  return { outDir, env };
}

export function killProcessTree(
  proc: Pick<ChildProcess, 'pid' | 'kill'> | null,
  platform: NodeJS.Platform = process.platform,
  runSync: typeof spawnSync = spawnSync,
): void {
  if (proc === null) {
    return;
  }
  if (proc.pid !== undefined) {
    if (platform === 'win32') {
      // `shell: true` on Windows spawns cmd.exe -> npx -> node (vite preview);
      // proc.kill() alone only terminates cmd.exe and leaves vite orphaned.
      const res = runSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
        stdio: 'ignore',
      });
      if (res.error === undefined) {
        return;
      }
    } else {
      try {
        process.kill(-proc.pid, 'SIGTERM');
        return;
      } catch {
        // Process group may already have exited; fall back to direct kill.
      }
    }
  }
  proc.kill();
}
