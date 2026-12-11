import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const customOutDir = process.env['FTD_OUT_DIR']?.trim();
const resolvedOutDir =
  customOutDir !== undefined && customOutDir !== '' ? customOutDir : '../static';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: resolvedOutDir,
    emptyOutDir: true,
    assetsDir: 'app',
    sourcemap: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          // Bottom-to-top priority order so Rolldown's default
          // `includeDependenciesRecursively: true` claims leaf libraries
          // (react, three) before higher-level wrappers (r3f, @pixiv/three-vrm).
          groups: [
            {
              name: 'vendor-react',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 50,
            },
            {
              name: 'vendor-three',
              test: /node_modules[\\/]three[\\/]/,
              priority: 40,
            },
            {
              name: 'vendor-app',
              test: /node_modules[\\/](i18next|react-i18next|zustand)[\\/]/,
              priority: 30,
            },
            {
              name: 'vendor-r3f',
              test: /node_modules[\\/]@react-three[\\/]/,
              priority: 20,
            },
            {
              name: 'vendor-vrm',
              test: /node_modules[\\/]@pixiv[\\/]/,
              priority: 10,
            },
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
