import type { KnipConfig } from 'knip';

const config: KnipConfig = {
  entry: [
    'src/core/index.ts',
    'src/kernel/index.ts',
    'src/content/index.ts',
    'src/content/meta.ts',
    'src/protocol/index.ts',
    'src/meta/index.ts',
    'src/audio/index.ts',
    'eval/run.ts',
    'eval/perf/*.ts',
    'eval/balance/matches.ts',
    'eval/locomotion/run.ts',
    'tooling/*.ts',
    '!tooling/**/*.test.ts',
  ],
  project: ['src/**/*.{ts,tsx}', 'tooling/**/*.ts', 'eval/**/*.ts', 'e2e/**/*.ts'],
  ignore: ['tooling/fixtures/**'],
  includeEntryExports: true,
};

export default config;
