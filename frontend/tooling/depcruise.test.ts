import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { IConfiguration, ICruiseResult, IViolation } from 'dependency-cruiser';

const FRONTEND_ROOT = path.resolve(import.meta.dirname, '..');
const FIXTURE_ROOT = path.join(FRONTEND_ROOT, 'tooling', 'fixtures', 'depcruise');

let loadedConfig: IConfiguration;
let violations: IViolation[] = [];

beforeAll(async () => {
  const { cruise } = await import('dependency-cruiser');
  const configUrl = pathToFileURL(path.join(FRONTEND_ROOT, 'dependency-cruiser.config.ts')).href;
  const { default: config } = (await import(configUrl)) as { default: IConfiguration };
  loadedConfig = config;
  const result = await cruise(['src', 'eval'], {
    ruleSet: config,
    validate: true,
    baseDir: FIXTURE_ROOT,
  });
  violations = (result.output as ICruiseResult).summary.violations;
}, 60_000);

function ruleNamesFor(fromPattern: RegExp): string[] {
  return violations.filter((v) => fromPattern.test(v.from)).map((v) => v.rule.name);
}

const FIXTURE_RULE_CASES: readonly [string, RegExp][] = [
  ['no-circular', /misc\/a\.ts/],
  ['not-to-unresolvable', /client\/bad_unresolvable\.ts/],
  ['core-is-leaf', /core\/leak\.ts/],
  ['kernel-deps', /kernel\/leak\.ts/],
  ['meta-deps', /meta\/leak\.ts/],
  ['content-deps', /content\/leak\.ts/],
  ['protocol-deps', /protocol\/leak\.ts/],
  ['runtime-deps', /runtime\/leak\.ts/],
  ['host-deps', /host\/leak\.ts/],
  ['no-npm-in-host', /host\/npm\.ts/],
  ['sim-worker-not-to-meta', /app\/sim-worker\.ts/],
  ['sim-deps', /features\/f1\/sim\/leak\.ts/],
  ['rules-deps', /features\/f1\/rules\/leak\.ts/],
  ['client-not-to-sim', /features\/f1\/render\/leak_sim\.ts/],
  ['client-not-to-sim', /modes\/m1\/ui\/leak_sim\.ts/],
  ['client-not-to-sim', /modes\/m1\/ui\/leak_mode_sim\.ts/],
  ['client-not-to-sim', /dev\/leak_sim\.ts/],
  ['client-not-to-sim', /client\/leak_transitive_sim\.ts/],
  ['client-test-not-to-sim', /client\/leak_sim\.test\.ts/],
  ['input-not-to-client', /input\/leak\.ts/],
  ['cross-feature-public-only', /features\/f1\/render\/leak_private\.ts/],
  ['shell-not-to-features', /dev\/leak_feature\.ts/],
  ['not-to-app', /client\/bad_app\.ts/],
  ['not-to-meta', /client\/bad_meta\.ts/],
  ['meta-public-only', /app\/bad_meta_internal\.ts/],
  ['ui-hub-public-only', /ui\/bad_hub_internal\.ts/],
  ['no-npm-in-sim-layer', /core\/npm\.ts/],
  ['no-npm-in-sim-layer', /runtime\/npm\.ts/],
  ['kernel-npm-only-bitecs', /kernel\/npmbad\.ts/],
  ['three-only-in-render', /client\/bad_three\.ts/],
  ['no-three-reachable-outside-render', /client\/bad_transitive_three\.ts/],
  ['no-three-reachable-outside-render', /features\/f1\/ui\/leak_render\.ts/],
  ['ui-not-to-render', /ui\/bad_render\.ts/],
  ['ui-not-to-render', /features\/f1\/ui\/leak_render\.ts/],
  ['no-cross-feature-render', /features\/f1\/render\/leak_cross_render\.ts/],
  ['not-to-modes', /client\/bad_mode\.ts/],
  ['modes-sim-not-to-client', /modes\/m1\/leak_client\.ts/],
  ['modes-public-only', /modes\/m1\/leak\.ts/],
  ['modes-public-only', /modes\/m1\/leak_ui\.ts/],
  ['modes-ui-public-only', /modes\/m1\/ui\/leak_feature_internal\.ts/],
  ['no-node-builtins-in-src', /client\/bad_node\.ts/],
  ['src-not-to-tooling', /client\/bad_tooling\.ts/],
  ['src-not-to-eval', /client\/bad_eval\.ts/],
  ['testing-imports', /client\/bad_testing\.ts/],
  ['testing-deps', /testing\/leak\.ts/],
  ['eval-src-public-only', /^eval\/leak\.ts$/],
];

describe('dependency rules on the fixture tree', () => {
  it.each(FIXTURE_RULE_CASES)('flags %s (%s)', (ruleName, fromPattern) => {
    expect(ruleNamesFor(fromPattern)).toContain(ruleName);
  });

  it('flags content-index-not-to-meta when src/content/index.ts transitively reaches meta', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'depcruise-content-meta-'));
    try {
      mkdirSync(path.join(tmp, 'src', 'content'), { recursive: true });
      writeFileSync(path.join(tmp, 'src', 'content', 'meta.ts'), 'export const m = 1;\n');
      writeFileSync(
        path.join(tmp, 'src', 'content', 'helper.ts'),
        "import { m } from './meta';\nexport const h = m;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'content', 'index.ts'),
        "export { h } from './helper';\n",
      );
      const { cruise } = await import('dependency-cruiser');
      const result = await cruise(['src'], {
        ruleSet: loadedConfig,
        validate: true,
        baseDir: tmp,
      });
      const rules = (result.output as ICruiseResult).summary.violations
        .filter((v) => v.from === 'src/content/index.ts')
        .map((v) => v.rule.name);
      expect(rules).toContain('content-index-not-to-meta');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('exercises every declared forbidden rule in dependency-cruiser.config.ts', () => {
    const tested = new Set([
      ...FIXTURE_RULE_CASES.map(([ruleName]) => ruleName),
      'content-index-not-to-meta',
    ]);
    const declared = (loadedConfig.forbidden ?? []).map((rule) => rule.name ?? '');
    const untested = declared.filter((name) => !tested.has(name));
    expect(untested).toEqual([]);
  });

  it.each([
    'src/core/util.ts',
    'src/core/index.ts',
    'src/kernel/x.ts',
    'src/kernel/bitecs.ts',
    'src/kernel/index.ts',
    'src/content/index.ts',
    'src/content/meta.ts',
    'src/protocol/index.ts',
    'src/meta/index.ts',
    'src/meta/internal.ts',
    'src/runtime/ok.ts',
    'src/host/ok.ts',
    'src/input/ok.ts',
    'src/testing/index.ts',
    'src/features/f1/sim/ok.ts',
    'src/features/f1/rules/r.ts',
    'src/features/f1/render/ok.ts',
    'src/render/r.ts',
    'src/ui/ok_hub.ts',
    'src/app/x.ts',
    'src/app/use_mode.ts',
    'src/app/resolve-setup.ts',
    'src/app/ok_meta.ts',
    'src/modes/m1/ok.ts',
    'src/modes/m1/ui/ok.ts',
    'src/client/c.ts',
    'src/client/ok.test.ts',
    'eval/ok.ts',
  ])('does not flag allowed imports from %s', (from) => {
    expect(
      violations.filter((v) => v.from === from),
      `expected no violations from ${from}`,
    ).toEqual([]);
  });
});
