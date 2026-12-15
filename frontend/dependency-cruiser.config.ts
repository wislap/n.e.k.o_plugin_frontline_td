import type { IConfiguration } from 'dependency-cruiser';

const CORE = 'src/core/';
const KERNEL = 'src/kernel/';
const CONTENT = 'src/content/';
const PROTOCOL = 'src/protocol/';
const META = 'src/meta/';

// Feature-relative escape hatches used in the sim / rules rules below.
const SIM_PUBLIC =
  'src/features/[^/]+/(sim/index[.]ts|rules/index[.]ts|protocol[.]ts|content[.]ts)';
const RULES_PUBLIC = 'src/features/[^/]+/(rules/index[.]ts|protocol[.]ts|content[.]ts)';
const CROSS_FEATURE_PUBLIC =
  'src/features/[^/]+/(sim/index[.]ts|rules/index[.]ts|render/index[.]tsx?|ui/index[.]tsx?|protocol[.]ts|content[.]ts)';

// Client-side directories that must never reach the simulation layer.
const CLIENT_SIDE =
  'src/(features/[^/]+/(render|ui)|modes/[^/]+/ui|audio|client|input|render|ui|host|i18n|dev)/';

const config: IConfiguration = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'R1: circular dependencies are forbidden (ADR 0007).',
      from: {},
      to: { circular: true },
    },
    {
      name: 'not-to-unresolvable',
      severity: 'error',
      comment: 'Imports must resolve to a real module.',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'core-is-leaf',
      severity: 'error',
      comment: 'R2: src/core may only import other src/core modules (ADR 0007).',
      from: { path: `^${CORE}` },
      to: { path: '^src/', pathNot: `^${CORE}` },
    },
    {
      name: 'kernel-deps',
      severity: 'error',
      comment: 'R3: src/kernel may only import src/core and src/kernel (ADR 0007).',
      from: { path: `^${KERNEL}` },
      to: {
        path: '^src/',
        pathNot: `^(${CORE}|${KERNEL})`,
      },
    },
    {
      name: 'meta-deps',
      severity: 'error',
      comment:
        'src/meta may only import src/meta, src/core/index.ts, src/content/index.ts, src/content/meta.ts and src/protocol/index.ts.',
      from: { path: `^${META}` },
      to: {
        path: '^src/',
        pathNot: '^src/(meta/|core/index[.]ts$|content/(index|meta)[.]ts$|protocol/index[.]ts$)',
      },
    },
    {
      name: 'content-deps',
      severity: 'error',
      comment:
        'src/content may only import src/content, src/core/index.ts, src/protocol/index.ts, and features/*/content.ts or features/*/protocol.ts.',
      from: { path: `^${CONTENT}` },
      to: {
        path: '^src/',
        pathNot:
          `^(${CONTENT}|src/testing/|src/core/index[.]ts$|src/protocol/index[.]ts$|` +
          'src/features/[^/]+/(content|protocol)[.]ts$)',
      },
    },
    {
      name: 'content-index-not-to-meta',
      severity: 'error',
      comment:
        'src/content/index.ts is the sim-safe content barrel and must not reach src/meta/ or meta-only content modules (ADR 0071).',
      from: { path: '^src/content/index[.]ts$' },
      to: {
        path: '^src/(meta/|content/(meta|meta-catalog|compose-setup|meta-schema)[.]ts$)',
        reachable: true,
      },
    },
    {
      name: 'protocol-deps',
      severity: 'error',
      comment:
        'src/protocol may only import src/protocol, src/core/index.ts, and features/*/protocol.ts.',
      from: { path: `^${PROTOCOL}`, pathNot: '\\.test\\.tsx?$' },
      to: {
        path: '^src/',
        pathNot: `^(${PROTOCOL}|src/core/index[.]ts$|src/features/[^/]+/protocol[.]ts$)`,
      },
    },
    {
      name: 'runtime-deps',
      severity: 'error',
      comment:
        'src/runtime may only import src/runtime, src/core/index.ts, src/kernel/index.ts, and src/protocol/index.ts.',
      from: { path: '^src/runtime/', pathNot: '\\.test\\.tsx?$' },
      to: {
        path: '^src/',
        pathNot: '^src/(runtime/|core/index[.]ts$|kernel/index[.]ts$|protocol/index[.]ts$)',
      },
    },
    {
      name: 'audio-deps',
      severity: 'error',
      comment:
        'src/audio is a pure leaf shell and may only import src/audio and src/core/index.ts.',
      from: { path: '^src/audio/' },
      to: {
        path: '^src/',
        pathNot: '^src/(audio/|core/index[.]ts$)',
      },
    },
    {
      name: 'no-npm-in-audio',
      severity: 'error',
      comment: 'src/audio must stay dependency-free and never import runtime npm libraries.',
      from: { path: '^src/audio/' },
      to: { dependencyTypes: ['npm'] },
    },
    {
      name: 'audio-public-only',
      severity: 'error',
      comment: 'External consumers of src/audio/ must import through src/audio/index.ts.',
      from: { path: '^src/', pathNot: '^src/audio/' },
      to: { path: '^src/audio/', pathNot: '^src/audio/index[.]ts$' },
    },
    {
      name: 'audio-consumers',
      severity: 'error',
      comment:
        'Only src/audio, src/app, src/client, and src/ui may import src/audio/; render, features, modes, sim, and other shells must not (ADR 0085).',
      from: { path: '^src/', pathNot: '^src/(audio|app|client|ui)/' },
      to: { path: '^src/audio/' },
    },
    {
      name: 'host-deps',
      severity: 'error',
      comment:
        'src/host is the thin host/browser adapter layer and may only import src/host, src/core/index.ts, and src/protocol/index.ts.',
      from: { path: '^src/host/' },
      to: {
        path: '^src/',
        pathNot: '^src/(host/|core/index[.]ts$|protocol/index[.]ts$)',
      },
    },
    {
      name: 'no-npm-in-host',
      severity: 'error',
      comment: 'src/host must stay framework-free and never import runtime npm libraries.',
      from: { path: '^src/host/' },
      to: { dependencyTypes: ['npm'] },
    },
    {
      name: 'sim-worker-not-to-meta',
      severity: 'error',
      comment:
        'sim-worker, resolve-setup, and sim-registry must not transitively reach src/meta/ or main-thread meta catalog/setup compilers (ADR 0071).',
      from: { path: '^src/app/(sim-worker|resolve-setup|sim-registry)[.]ts$' },
      to: {
        path: '^src/(meta/|content/(meta|meta-catalog|compose-setup)[.]ts$)',
        reachable: true,
      },
    },
    {
      name: 'sim-deps',
      severity: 'error',
      comment:
        'R4: features/<x>/sim may import core, kernel, content, the same feature' +
        " (sim/, rules/, content.ts, protocol.ts) and other features' public" +
        ' sim/index.ts / rules/index.ts / protocol.ts / content.ts (ADR 0007).',
      from: { path: '^src/features/([^/]+)/sim/' },
      to: {
        path: '^src/',
        pathNot:
          `^(${CORE}|${KERNEL}|${CONTENT}|src/testing/|` +
          'src/features/$1/(sim|rules)/|' +
          'src/features/$1/(content|protocol)[.]ts|' +
          `${SIM_PUBLIC})`,
      },
    },
    {
      name: 'rules-deps',
      severity: 'error',
      comment:
        'R5: features/<x>/rules may import core, content, the same feature' +
        " rules/, and any feature's protocol.ts / content.ts / rules/index.ts" +
        ' (ADR 0007).',
      from: { path: '^src/features/([^/]+)/rules/' },
      to: {
        path: '^src/',
        pathNot: `^(${CORE}|${CONTENT}|` + 'src/features/$1/rules/|' + `${RULES_PUBLIC})`,
      },
    },
    {
      name: 'client-not-to-sim',
      severity: 'error',
      comment:
        'R6: client-side code (features render/ui, modes ui, client, input, render, ui,' +
        ' host, i18n, dev) must not transitively reach sim/, kernel/, runtime/, or non-UI mode modules (ADR 0007).',
      from: { path: `^${CLIENT_SIDE}`, pathNot: '\\.test\\.tsx?$' },
      to: {
        path: '^src/((features/[^/]+/sim|kernel|runtime)/|modes/[^/]+/(?!ui/|protocol[.]ts$))',
        reachable: true,
      },
    },
    {
      name: 'client-test-not-to-sim',
      severity: 'error',
      comment:
        'R6: client-side tests may import src/testing/ helpers, but must not directly import sim/, kernel/, runtime/, or non-UI mode modules.',
      from: { path: `^${CLIENT_SIDE}.*\\.test\\.tsx?$` },
      to: {
        path: '^src/((features/[^/]+/sim|kernel|runtime)/|modes/[^/]+/(?!ui/|protocol[.]ts$))',
      },
    },
    {
      name: 'input-not-to-client',
      severity: 'error',
      comment:
        'ADR 0070: client/ -> input/ is strictly unidirectional; src/input/ must not import src/client/.',
      from: { path: '^src/input/' },
      to: { path: '^src/client/' },
    },
    {
      name: 'cross-feature-public-only',
      severity: 'error',
      comment:
        'R7: imports into a different feature may only target its public' +
        ' files (sim/index.ts, rules/index.ts, render/index.ts(x),' +
        ' ui/index.ts(x), protocol.ts, content.ts) (ADR 0007).',
      from: { path: '^src/features/([^/]+)/' },
      to: {
        path: '^src/features/',
        pathNot: `^(src/features/$1/|${CROSS_FEATURE_PUBLIC})`,
      },
    },
    {
      name: 'app-features-public-only',
      severity: 'error',
      comment:
        'src/app/ may only consume features through their public entry points' +
        ' (sim/index.ts, rules/index.ts, render/index.ts(x), ui/index.ts(x),' +
        ' protocol.ts, content.ts) — never deep feature internals (ADR 0007).',
      from: { path: '^src/app/' },
      to: {
        path: '^src/features/',
        pathNot: `^${CROSS_FEATURE_PUBLIC}$`,
      },
    },
    {
      name: 'shell-not-to-features',
      severity: 'error',
      comment:
        'R13: the client shell (audio/, render/, ui/, client/, input/, dev/, host/, i18n/) must not import' +
        ' features/* — type-only imports and tests included; feature wiring' +
        ' happens in src/app (ADR 0062).',
      from: { path: '^src/(audio|render|ui|client|input|dev|host|i18n)/' },
      to: { path: '^src/features/' },
    },
    {
      name: 'not-to-app',
      severity: 'error',
      comment: 'R8: only src/app may import src/app; app assembles everything.',
      from: { path: '^src/', pathNot: '^src/app/' },
      to: { path: '^src/app/' },
    },
    {
      name: 'not-to-meta',
      severity: 'error',
      comment: 'Only src/app and src/meta may import src/meta.',
      from: { path: '^src/', pathNot: '^src/(app|meta)/' },
      to: { path: `^${META}` },
    },
    {
      name: 'meta-public-only',
      severity: 'error',
      comment: 'External consumers of src/meta/ must import through src/meta/index.ts (ADR 0071).',
      from: { path: '^src/', pathNot: `^${META}` },
      to: { path: `^${META}`, pathNot: `^${META}index[.]ts$` },
    },
    {
      name: 'ui-hub-public-only',
      severity: 'error',
      comment:
        'External consumers of src/ui/hub/ must import through src/ui/hub/index.ts (ADR 0071).',
      from: { path: '^src/', pathNot: '^src/ui/hub/' },
      to: { path: '^src/ui/hub/', pathNot: '^src/ui/hub/index[.]ts$' },
    },
    {
      name: 'no-npm-in-sim-layer',
      severity: 'error',
      comment:
        'R9: core, content, protocol, meta, runtime, features sim/rules/content/protocol and non-UI modes may not import' +
        ' npm packages; kernel may only import bitecs (ADR 0007/0009).',
      from: {
        path: `^(${CORE}|${CONTENT}|${PROTOCOL}|${META}|src/runtime/|src/features/[^/]+/(sim|rules)/|src/features/[^/]+/(content|protocol)[.]ts$|src/modes/[^/]+/(?!ui/))`,
      },
      to: { dependencyTypes: ['npm'] },
    },
    {
      name: 'kernel-npm-only-bitecs',
      severity: 'error',
      comment: 'R9: src/kernel may only import the bitecs npm package (ADR 0009).',
      from: { path: `^${KERNEL}` },
      to: { dependencyTypes: ['npm'], pathNot: 'node_modules/bitecs/' },
    },
    {
      name: 'three-only-in-render',
      severity: 'error',
      comment:
        'three/@react-three/@pixiv/three-vrm* may only be imported under src/render/,' +
        ' src/features/*/render/, and src/app/ (M2 C0 / ADR 0082).',
      from: {
        path: '^src/',
        pathNot: '^(src/render/|src/features/[^/]+/render/|src/app/)',
      },
      to: { path: 'node_modules/(three|@react-three|@pixiv/three-vrm[^/]*)/' },
    },
    {
      name: 'no-three-reachable-outside-render',
      severity: 'error',
      comment:
        'Only src/render/, src/features/*/render/, and src/app/ may transitively' +
        ' depend on three, @react-three, or @pixiv/three-vrm* (M3A / ADR 0082).',
      from: {
        path: '^src/',
        pathNot: '^(src/render/|src/features/[^/]+/render/|src/app/)',
      },
      to: {
        path: 'node_modules/(three|@react-three|@pixiv/three-vrm[^/]*)/',
        reachable: true,
      },
    },
    {
      name: 'vrm-only-in-render-hub',
      severity: 'error',
      comment:
        '@pixiv/three-vrm* packages may only be directly imported under src/render/hub/' +
        ' (ADR 0080 / ADR 0082).',
      from: {
        path: '^src/',
        pathNot: '^src/render/hub/',
      },
      to: { path: 'node_modules/@pixiv/three-vrm[^/]*/' },
    },
    {
      name: 'no-vrm-reachable-outside-render-hub',
      severity: 'error',
      comment:
        '@pixiv/three-vrm* may only be transitively reached from src/render/hub/,' +
        ' the persistent stage shell (src/render/PersistentStage.tsx), and root app' +
        ' entrypoints (src/app/AppRoot.tsx, src/app/main.tsx) (ADR 0080 / ADR 0082).',
      from: {
        path: '^src/',
        pathNot:
          '^(src/render/hub/|src/render/PersistentStage[.]tsx$|src/app/(AppRoot|main)[.]tsx$|src/app/.*[.]test[.]tsx?$)',
      },
      to: {
        path: 'node_modules/@pixiv/three-vrm[^/]*/',
        reachable: true,
      },
    },
    {
      name: 'no-dev-deps-in-src',
      severity: 'error',
      comment: 'Production code under src/ must not import devDependencies (npm-dev).',
      from: {
        path: '^src/',
        pathNot: '(\\.test\\.tsx?$|test-world\\.ts$|^src/testing/)',
      },
      to: { dependencyTypes: ['npm-dev'] },
    },
    {
      name: 'ui-not-to-render',
      severity: 'error',
      comment:
        'UI and mode modules (src/ui/, features/*/ui/, modes/) must not import' +
        ' src/render/ or features/*/render/ (M3A).',
      from: { path: '^src/(ui|features/[^/]+/ui|modes)/' },
      to: { path: '^src/(render|features/[^/]+/render)/' },
    },
    {
      name: 'render-not-to-ui',
      severity: 'error',
      comment:
        'Render modules (src/render/, features/*/render/) must not import' +
        ' UI modules (src/ui/, features/*/ui/, modes/*/ui/); share pure logic' +
        ' via features/*/rules/ and client state via src/client/.',
      from: { path: '^src/(render|features/[^/]+/render)/' },
      to: { path: '^src/(ui|features/[^/]+/ui|modes/[^/]+/ui)/' },
    },
    {
      name: 'no-cross-feature-render',
      severity: 'error',
      comment:
        'Feature render modules must not import another feature render/; share' +
        ' via src/render/ or src/client/ or wire in src/app/ (M3A).',
      from: { path: '^src/features/([^/]+)/render/' },
      to: {
        path: '^src/features/[^/]+/render/',
        pathNot: '^src/features/$1/render/',
      },
    },
    {
      name: 'not-to-modes',
      severity: 'error',
      comment:
        'Modes are gameplay-specific code; only src/app and src/modes itself' +
        ' may import them (ADR 0019).',
      from: { path: '^src/', pathNot: '^src/(app|modes)/' },
      to: { path: '^src/modes/' },
    },
    {
      name: 'modes-sim-not-to-client',
      severity: 'error',
      comment:
        'Non-UI mode modules belong to the simulation layer and must not import audio/, client/, ui/, host/, input/, runtime/, i18n/, dev/, or render/.',
      from: { path: '^src/modes/[^/]+/(?!ui/)' },
      to: { path: '^src/(audio|client|ui|host|input|runtime|i18n|dev|render)/' },
    },
    {
      name: 'modes-public-only',
      severity: 'error',
      comment:
        'Non-UI mode modules may only consume features through sim-safe public' +
        ' files (sim/index.ts, rules/index.ts, protocol.ts, content.ts) — never ui/ or render/ (ADR 0019).',
      from: { path: '^src/modes/[^/]+/(?!ui/)' },
      to: { path: '^src/features/', pathNot: `^${SIM_PUBLIC}$` },
    },
    {
      name: 'modes-ui-public-only',
      severity: 'error',
      comment:
        'Mode UI modules may only consume features through client-safe public' +
        ' files (rules/index.ts, ui/index.ts(x), protocol.ts, content.ts).',
      from: { path: '^src/modes/[^/]+/ui/' },
      to: {
        path: '^src/features/',
        pathNot:
          '^src/features/[^/]+/(rules/index[.]ts|ui/index[.]tsx?|protocol[.]ts|content[.]ts)$',
      },
    },
    {
      name: 'no-node-builtins-in-src',
      severity: 'error',
      comment: 'R10: src/ must not import Node.js built-in modules.',
      from: { path: '^src/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'src-not-to-tooling',
      severity: 'error',
      comment: 'R11: src/ must not import tooling/.',
      from: { path: '^src/' },
      to: { path: '^tooling/' },
    },
    {
      name: 'src-not-to-eval',
      severity: 'error',
      comment: 'eval/ is a Node-side harness; src/ must never import it (ADR 0024).',
      from: { path: '^src/' },
      to: { path: '^eval/' },
    },
    {
      name: 'testing-imports',
      severity: 'error',
      comment:
        'R12: src/testing/ is test-only: importers must be *.test.ts(x)' +
        ' or **/test-world.ts (ADR 0043).',
      from: {
        path: '^src/',
        pathNot: '(\\.test\\.tsx?$|test-world\\.ts$|^src/testing/)',
      },
      to: { path: '^src/testing/' },
    },
    {
      name: 'testing-deps',
      severity: 'error',
      comment:
        'R12: src/testing/ may only import the public entry points tests' +
        ' use: core/kernel/content/protocol index.ts, features sim/index.ts' +
        ' / rules/index.ts / protocol.ts / content.ts (ADR 0043).',
      from: { path: '^src/testing/' },
      to: {
        path: '^src/',
        pathNot:
          '^src/testing/|' +
          '^src/(core|kernel|content|protocol)/index[.]ts$|' +
          '^src/features/[^/]+/(sim/index|rules/index|protocol|content)[.]ts$',
      },
    },
    {
      name: 'eval-src-public-only',
      severity: 'error',
      comment:
        'eval/ may only import the public barrels: core/kernel/content/' +
        "protocol/meta index.ts, content/meta.ts, features' sim/index.ts / rules/index.ts /" +
        ' protocol.ts / content.ts, app/resolve-setup.ts (match assembly)' +
        ' and modes/*/index.ts (mode setups) (ADR 0024, ADR 0078).',
      from: { path: '^eval/' },
      to: {
        path: '^src/',
        pathNot:
          '^src/(core|kernel|content|protocol|meta)/index[.]ts$|' +
          '^src/content/meta[.]ts$|' +
          '^src/features/[^/]+/(sim/index|rules/index|protocol|content)[.]ts$|' +
          '^src/app/resolve-setup[.]ts$|' +
          '^src/modes/[^/]+/index[.]ts$',
      },
    },
  ],
  options: {
    tsPreCompilationDeps: true,
    doNotFollow: { path: 'node_modules' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],
      mainFields: ['module', 'main', 'types'],
    },
  },
};

export default config;
