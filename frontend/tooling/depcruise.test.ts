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

  it('flags vrm-only-in-render-hub and prevents @pixiv/three-vrm* reachability outside render', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'depcruise-vrm-'));
    try {
      mkdirSync(path.join(tmp, 'node_modules', '@pixiv', 'three-vrm'), { recursive: true });
      mkdirSync(path.join(tmp, 'node_modules', '@pixiv', 'three-vrm-animation'), {
        recursive: true,
      });
      writeFileSync(
        path.join(tmp, 'node_modules', '@pixiv', 'three-vrm', 'package.json'),
        '{"name":"@pixiv/three-vrm","main":"index.js","exports":{".":"./index.js","./nodes":"./nodes.js"}}\n',
      );
      writeFileSync(
        path.join(tmp, 'node_modules', '@pixiv', 'three-vrm', 'index.js'),
        'export const VRM = 1;\n',
      );
      writeFileSync(
        path.join(tmp, 'node_modules', '@pixiv', 'three-vrm', 'nodes.js'),
        'export const MToonNodeMaterial = 1;\n',
      );
      writeFileSync(
        path.join(tmp, 'node_modules', '@pixiv', 'three-vrm-animation', 'package.json'),
        '{"name":"@pixiv/three-vrm-animation","main":"index.js"}\n',
      );
      writeFileSync(
        path.join(tmp, 'node_modules', '@pixiv', 'three-vrm-animation', 'index.js'),
        'export const VRMAnimation = 1;\n',
      );

      mkdirSync(path.join(tmp, 'src', 'render', 'hub'), { recursive: true });
      mkdirSync(path.join(tmp, 'src', 'app'), { recursive: true });
      mkdirSync(path.join(tmp, 'src', 'client'), { recursive: true });

      writeFileSync(
        path.join(tmp, 'src', 'render', 'hub', 'ok_vrm.ts'),
        "import { VRM } from '@pixiv/three-vrm';\nimport { MToonNodeMaterial } from '@pixiv/three-vrm/nodes';\nimport { VRMAnimation } from '@pixiv/three-vrm-animation';\nexport const ok = [VRM, MToonNodeMaterial, VRMAnimation];\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'render', 'bad_vrm.ts'),
        "import { VRM } from '@pixiv/three-vrm';\nexport const bad = VRM;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'app', 'bad_vrm_anim.ts'),
        "import { VRMAnimation } from '@pixiv/three-vrm-animation';\nexport const bad = VRMAnimation;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'client', 'bad_vrm_client.ts'),
        "import { VRM } from '@pixiv/three-vrm';\nexport const bad = VRM;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'client', 'bad_vrm_transitive.ts'),
        "import { ok } from '../render/hub/ok_vrm';\nexport const bad = ok;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'render', 'bad_vrm_transitive_render.ts'),
        "import { ok } from './hub/ok_vrm';\nexport const bad = ok;\n",
      );

      const { cruise } = await import('dependency-cruiser');
      const result = await cruise(['src'], {
        ruleSet: loadedConfig,
        validate: true,
        baseDir: tmp,
      });
      const all = (result.output as ICruiseResult).summary.violations;
      const rulesFor = (file: string) => all.filter((v) => v.from === file).map((v) => v.rule.name);

      expect(rulesFor('src/render/hub/ok_vrm.ts')).toEqual([]);
      expect(rulesFor('src/render/bad_vrm.ts')).toContain('vrm-only-in-render-hub');
      expect(rulesFor('src/app/bad_vrm_anim.ts')).toContain('vrm-only-in-render-hub');
      expect(rulesFor('src/client/bad_vrm_client.ts')).toContain('vrm-only-in-render-hub');
      expect(rulesFor('src/client/bad_vrm_client.ts')).toContain('three-only-in-render');
      expect(rulesFor('src/client/bad_vrm_transitive.ts')).toContain(
        'no-three-reachable-outside-render',
      );
      expect(rulesFor('src/client/bad_vrm_transitive.ts')).toContain(
        'no-vrm-reachable-outside-render-hub',
      );
      expect(rulesFor('src/render/bad_vrm_transitive_render.ts')).toContain(
        'no-vrm-reachable-outside-render-hub',
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('flags no-dev-deps-in-src on production src/ imports of devDependencies while allowing tests', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'depcruise-dev-deps-'));
    try {
      writeFileSync(
        path.join(tmp, 'package.json'),
        '{"name":"fixture","devDependencies":{"fake-dev-pkg":"1.0.0"}}\n',
      );
      mkdirSync(path.join(tmp, 'node_modules', 'fake-dev-pkg'), { recursive: true });
      writeFileSync(
        path.join(tmp, 'node_modules', 'fake-dev-pkg', 'package.json'),
        '{"name":"fake-dev-pkg","main":"index.js"}\n',
      );
      writeFileSync(
        path.join(tmp, 'node_modules', 'fake-dev-pkg', 'index.js'),
        'export const devOnly = 1;\n',
      );

      mkdirSync(path.join(tmp, 'src', 'client'), { recursive: true });
      writeFileSync(
        path.join(tmp, 'src', 'client', 'bad_dev.ts'),
        "import { devOnly } from 'fake-dev-pkg';\nexport const bad = devOnly;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'client', 'ok_dev.test.ts'),
        "import { devOnly } from 'fake-dev-pkg';\nexport const ok = devOnly;\n",
      );

      const { cruise } = await import('dependency-cruiser');
      const result = await cruise(['src'], {
        ruleSet: loadedConfig,
        validate: true,
        baseDir: tmp,
      });
      const all = (result.output as ICruiseResult).summary.violations;
      const rulesFor = (file: string) => all.filter((v) => v.from === file).map((v) => v.rule.name);

      expect(rulesFor('src/client/bad_dev.ts')).toContain('no-dev-deps-in-src');
      expect(rulesFor('src/client/ok_dev.test.ts')).not.toContain('no-dev-deps-in-src');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('flags app-features-public-only on deep feature imports from src/app/ while allowing public barrels', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'depcruise-app-features-'));
    try {
      mkdirSync(path.join(tmp, 'src', 'app'), { recursive: true });
      mkdirSync(path.join(tmp, 'src', 'features', 'f1', 'render'), { recursive: true });
      writeFileSync(
        path.join(tmp, 'src', 'features', 'f1', 'render', 'internal.ts'),
        'export const internal = 1;\n',
      );
      writeFileSync(
        path.join(tmp, 'src', 'features', 'f1', 'render', 'index.ts'),
        "export { internal as pub } from './internal';\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'features', 'f1', 'protocol.ts'),
        'export const proto = 1;\n',
      );
      writeFileSync(
        path.join(tmp, 'src', 'app', 'bad_feature_internal.ts'),
        "import { internal } from '../features/f1/render/internal';\nexport const bad = internal;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'app', 'ok_feature_public.ts'),
        "import { pub } from '../features/f1/render/index';\nimport { proto } from '../features/f1/protocol';\nexport const ok = [pub, proto];\n",
      );

      const { cruise } = await import('dependency-cruiser');
      const result = await cruise(['src'], {
        ruleSet: loadedConfig,
        validate: true,
        baseDir: tmp,
      });
      const all = (result.output as ICruiseResult).summary.violations;
      const rulesFor = (file: string) => all.filter((v) => v.from === file).map((v) => v.rule.name);

      expect(rulesFor('src/app/bad_feature_internal.ts')).toContain('app-features-public-only');
      expect(rulesFor('src/app/ok_feature_public.ts')).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('flags render-not-to-ui when render or feature render imports UI modules', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'depcruise-render-ui-'));
    try {
      mkdirSync(path.join(tmp, 'src', 'render'), { recursive: true });
      mkdirSync(path.join(tmp, 'src', 'ui'), { recursive: true });
      mkdirSync(path.join(tmp, 'src', 'features', 'f1', 'render'), { recursive: true });
      mkdirSync(path.join(tmp, 'src', 'features', 'f1', 'ui'), { recursive: true });
      mkdirSync(path.join(tmp, 'src', 'modes', 'm1', 'ui'), { recursive: true });

      writeFileSync(path.join(tmp, 'src', 'ui', 'widget.ts'), 'export const w = 1;\n');
      writeFileSync(
        path.join(tmp, 'src', 'features', 'f1', 'ui', 'index.ts'),
        'export const fu = 1;\n',
      );
      writeFileSync(
        path.join(tmp, 'src', 'modes', 'm1', 'ui', 'panel.ts'),
        'export const mp = 1;\n',
      );
      writeFileSync(
        path.join(tmp, 'src', 'render', 'bad_ui.ts'),
        "import { w } from '../ui/widget';\nexport const bad = w;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'features', 'f1', 'render', 'bad_feat_ui.ts'),
        "import { fu } from '../ui/index';\nexport const bad = fu;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'features', 'f1', 'render', 'bad_mode_ui.ts'),
        "import { mp } from '../../../modes/m1/ui/panel';\nexport const bad = mp;\n",
      );

      const { cruise } = await import('dependency-cruiser');
      const result = await cruise(['src'], {
        ruleSet: loadedConfig,
        validate: true,
        baseDir: tmp,
      });
      const all = (result.output as ICruiseResult).summary.violations;
      const rulesFor = (file: string) => all.filter((v) => v.from === file).map((v) => v.rule.name);

      expect(rulesFor('src/render/bad_ui.ts')).toContain('render-not-to-ui');
      expect(rulesFor('src/features/f1/render/bad_feat_ui.ts')).toContain('render-not-to-ui');
      expect(rulesFor('src/features/f1/render/bad_mode_ui.ts')).toContain('render-not-to-ui');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('flags audio-deps, no-npm-in-audio, audio-public-only, and audio-consumers while allowing app/client/ui imports of src/audio/index.ts', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'depcruise-audio-'));
    try {
      writeFileSync(
        path.join(tmp, 'package.json'),
        '{"name":"fixture","dependencies":{"fake-pkg":"1.0.0"}}\n',
      );
      mkdirSync(path.join(tmp, 'node_modules', 'fake-pkg'), { recursive: true });
      writeFileSync(
        path.join(tmp, 'node_modules', 'fake-pkg', 'package.json'),
        '{"name":"fake-pkg","main":"index.js"}\n',
      );
      writeFileSync(
        path.join(tmp, 'node_modules', 'fake-pkg', 'index.js'),
        'export const fakePkg = 1;\n',
      );

      mkdirSync(path.join(tmp, 'src', 'core'), { recursive: true });
      mkdirSync(path.join(tmp, 'src', 'client'), { recursive: true });
      mkdirSync(path.join(tmp, 'src', 'ui'), { recursive: true });
      mkdirSync(path.join(tmp, 'src', 'render'), { recursive: true });
      mkdirSync(path.join(tmp, 'src', 'features', 'f1', 'ui'), { recursive: true });
      mkdirSync(path.join(tmp, 'src', 'audio'), { recursive: true });

      writeFileSync(path.join(tmp, 'src', 'core', 'index.ts'), 'export const coreSym = 1;\n');
      writeFileSync(path.join(tmp, 'src', 'client', 'other.ts'), 'export const clientSym = 1;\n');
      writeFileSync(
        path.join(tmp, 'src', 'audio', 'internal.ts'),
        'export const audioInternal = 1;\n',
      );
      writeFileSync(
        path.join(tmp, 'src', 'audio', 'index.ts'),
        "export { audioInternal as audioPub } from './internal';\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'audio', 'ok.ts'),
        "import { coreSym } from '../core/index';\nimport { audioInternal } from './internal';\nexport const ok = [coreSym, audioInternal];\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'audio', 'bad_deps.ts'),
        "import { clientSym } from '../client/other';\nexport const bad = clientSym;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'audio', 'bad_npm.ts'),
        "import { fakePkg } from 'fake-pkg';\nexport const bad = fakePkg;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'client', 'bad_audio_internal.ts'),
        "import { audioInternal } from '../audio/internal';\nexport const bad = audioInternal;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'client', 'ok_audio_public.ts'),
        "import { audioPub } from '../audio/index';\nexport const ok = audioPub;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'ui', 'ok_audio_public.ts'),
        "import { audioPub } from '../audio/index';\nexport const ok = audioPub;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'render', 'bad_audio.ts'),
        "import { audioPub } from '../audio/index';\nexport const bad = audioPub;\n",
      );
      writeFileSync(
        path.join(tmp, 'src', 'features', 'f1', 'ui', 'bad_audio.ts'),
        "import { audioPub } from '../../../audio/index';\nexport const bad = audioPub;\n",
      );

      const { cruise } = await import('dependency-cruiser');
      const result = await cruise(['src'], {
        ruleSet: loadedConfig,
        validate: true,
        baseDir: tmp,
      });
      const all = (result.output as ICruiseResult).summary.violations;
      const rulesFor = (file: string) => all.filter((v) => v.from === file).map((v) => v.rule.name);

      expect(rulesFor('src/audio/ok.ts')).toEqual([]);
      expect(rulesFor('src/client/ok_audio_public.ts')).toEqual([]);
      expect(rulesFor('src/ui/ok_audio_public.ts')).toEqual([]);
      expect(rulesFor('src/audio/bad_deps.ts')).toContain('audio-deps');
      expect(rulesFor('src/audio/bad_npm.ts')).toContain('no-npm-in-audio');
      expect(rulesFor('src/client/bad_audio_internal.ts')).toContain('audio-public-only');
      expect(rulesFor('src/render/bad_audio.ts')).toContain('audio-consumers');
      expect(rulesFor('src/features/f1/ui/bad_audio.ts')).toContain('audio-consumers');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('exercises every declared forbidden rule in dependency-cruiser.config.ts', () => {
    const tested = new Set([
      ...FIXTURE_RULE_CASES.map(([ruleName]) => ruleName),
      'audio-deps',
      'no-npm-in-audio',
      'audio-public-only',
      'audio-consumers',
      'content-index-not-to-meta',
      'vrm-only-in-render-hub',
      'no-vrm-reachable-outside-render-hub',
      'no-dev-deps-in-src',
      'app-features-public-only',
      'render-not-to-ui',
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
