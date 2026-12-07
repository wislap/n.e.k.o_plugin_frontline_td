import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import type { Connect, Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const VRM_URL_PREFIX = '/static/vrm/';

function resolveVrmRoot(): string | null {
  const candidates = [
    path.resolve(import.meta.dirname, '../../../../static/vrm'),
    path.resolve(import.meta.dirname, '../../../static/vrm'),
  ];
  for (const dir of candidates) {
    if (existsSync(dir) && statSync(dir).isDirectory()) {
      return dir;
    }
  }
  return null;
}

function vrmMimeType(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.vrm')) {
    return 'model/gltf-binary';
  }
  if (lower.endsWith('.vrma') || lower.endsWith('.vrma.gz')) {
    return 'application/octet-stream';
  }
  if (lower.endsWith('.json')) {
    return 'application/json; charset=utf-8';
  }
  if (lower.endsWith('.js')) {
    return 'application/javascript; charset=utf-8';
  }
  return 'application/octet-stream';
}

function attachVrmStaticMiddleware(middlewares: Connect.Server): void {
  const vrmRoot = resolveVrmRoot();
  if (vrmRoot === null) {
    return;
  }
  const rootWithSep = vrmRoot.endsWith(path.sep) ? vrmRoot : `${vrmRoot}${path.sep}`;
  middlewares.use((req, res, next) => {
    const rawUrl = req.url;
    if (rawUrl === undefined) {
      next();
      return;
    }
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      next();
      return;
    }
    const urlPath = rawUrl.split('?')[0] ?? '';
    if (!urlPath.startsWith(VRM_URL_PREFIX)) {
      next();
      return;
    }
    let decodedRel: string;
    try {
      decodedRel = decodeURIComponent(urlPath.slice(VRM_URL_PREFIX.length));
    } catch {
      next();
      return;
    }
    if (decodedRel === '' || decodedRel.includes('\0')) {
      next();
      return;
    }
    const candidate = path.resolve(vrmRoot, decodedRel);
    if (!candidate.startsWith(rootWithSep)) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }
    let stat: ReturnType<typeof statSync>;
    try {
      if (!existsSync(candidate)) {
        next();
        return;
      }
      stat = statSync(candidate);
      if (!stat.isFile()) {
        next();
        return;
      }
    } catch {
      next();
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', vrmMimeType(candidate));
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Cache-Control', 'no-cache');
    if (method === 'HEAD') {
      res.end();
      return;
    }
    const stream = createReadStream(candidate);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.statusCode = 500;
      }
      res.end();
    });
    stream.pipe(res);
  });
}

function devVrmStaticPlugin(): Plugin {
  return {
    name: 'dev-vrm-static',
    // Omit `apply: 'serve'` so both `vite dev` (configureServer) and `vite preview`
    // (configurePreviewServer — used by Playwright E2E and shots.ts) serve /static/vrm/*.
    configureServer(server) {
      attachVrmStaticMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachVrmStaticMiddleware(server.middlewares);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), devVrmStaticPlugin()],
  build: {
    outDir: '../static',
    emptyOutDir: true,
    assetsDir: 'app',
    sourcemap: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-vrm', test: /node_modules[\\/]@pixiv[\\/]/ },
            { name: 'vendor-three', test: /node_modules[\\/]three[\\/]/ },
            { name: 'vendor-r3f', test: /node_modules[\\/]@react-three[\\/]/ },
            { name: 'vendor-react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'vendor-app', test: /node_modules[\\/](i18next|react-i18next|zustand)[\\/]/ },
          ],
        },
      },
    },
  },
  test: {
    // Why Not jsdom/happy-dom: unit and scenario tests run in pure Node.
    // Stateful subscriptions/controllers live in pure `.ts` helpers for direct
    // testing, static markup uses `renderToStaticMarkup`, real DOM/WebGL is
    // covered by Playwright `e2e/`, and `vi.mock('react')` hook doubles are
    // forbidden by `ratchet`.
    environment: 'node',
    // Two tiers: `unit` (fast, everything) and `scenario` (full-match /
    // property tests named *.scenario.test.ts, may run whole matches).
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: ['src/**/*.test.{ts,tsx}', 'tooling/**/*.test.ts', 'eval/**/*.test.ts'],
          exclude: ['**/*.scenario.test.{ts,tsx}', 'tooling/fixtures/**'],
        },
      },
      {
        extends: true,
        test: {
          name: 'scenario',
          environment: 'node',
          // Headroom over the 5s default: scenario tests simulate full
          // matches and slow down sharply when verify runs other CPU-heavy
          // checks concurrently.
          testTimeout: 15_000,
          include: [
            'src/**/*.scenario.test.{ts,tsx}',
            'tooling/**/*.scenario.test.ts',
            'eval/**/*.scenario.test.ts',
          ],
        },
      },
    ],
  },
});
