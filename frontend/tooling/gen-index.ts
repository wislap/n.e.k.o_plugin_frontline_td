/**
 * gen-index: regenerate machine-generated index files.
 *
 * Generators are an explicit array:
 *   - docs/generated/adr-index.md (ADR index)
 *   - docs/generated/contracts.md (SimManifest contracts)
 *   - docs/generated/exports.md (public TypeScript export surface)
 *
 * Usage:
 *   node tooling/gen-index.ts           write outputs that are stale
 *   node tooling/gen-index.ts --check   fail (non-zero) if any output is stale
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { GENERATED_HEADER, renderAdrIndex, scanAdrs } from './gen-adr-index.ts';
import { withViteSsr } from './ssr.ts';
import type { SsrLoad } from './ssr.ts';

const FRONTEND_ROOT = path.resolve(import.meta.dirname, '..');
const PLUGIN_ROOT = path.resolve(FRONTEND_ROOT, '..');

// ---------------------------------------------------------------------------
// contracts.md: SimManifest of the real assault sim, rendered as tables.
// ---------------------------------------------------------------------------

interface ManifestLike {
  phases: readonly string[];
  modules: {
    id: string;
    systems: {
      id: string;
      phase: string;
      everyTicks: number;
      offset: number;
      reads: string[];
      emits: string[];
    }[];
    commands: { id: string; emits: string[] }[];
    effects: { id: string; emits: string[] }[];
    channels: string[];
    states: string[];
    inspectors: string[];
    probes: string[];
    modifierDomains: string[];
    unlockDomains: string[];
  }[];
  components: {
    id: string;
    fields: Record<string, string>;
    owner: string | null;
    writer: string | null;
  }[];
  layers: { id: string; type: string; perFaction: boolean; writer: string | null }[];
  messages: { type: string; kind: string; visibility?: string }[];
}

interface CurveSpecLike {
  readonly kind: string;
  readonly mode?: 'mul' | 'offset';
  readonly scaleBp?: number;
  readonly capBp?: number;
  readonly halfAtBp?: number;
  readonly pivotBp?: number;
  readonly maxGainBp?: number;
  readonly slopeBp?: number;
}

export interface StatDefLike {
  readonly id: string;
  readonly curve: CurveSpecLike;
  readonly min: number | undefined;
  readonly max: number | undefined;
  readonly quantize: string;
  readonly lowerIsBetter: boolean;
  readonly displayUnit: string;
}

export interface ModifierDefLike {
  readonly id: string;
  readonly stat: { readonly id: string };
  readonly op: string;
}

const LIST_SEP = '、';
const EMPTY = '—';

function orEmpty(items: readonly string[]): string {
  return items.length === 0 ? EMPTY : items.map((i) => `\`${i}\``).join(LIST_SEP);
}

function formatCurve(curve: CurveSpecLike): string {
  const params: string[] = [];
  switch (curve.kind) {
    case 'linear':
      if (curve.scaleBp !== undefined && curve.scaleBp !== 10_000) {
        params.push(`scaleBp=${curve.scaleBp}`);
      }
      break;
    case 'hyperbolic':
      params.push(`capBp=${curve.capBp}`, `halfAtBp=${curve.halfAtBp}`);
      break;
    case 'log':
      params.push(`scaleBp=${curve.scaleBp}`);
      if (curve.pivotBp !== undefined && curve.pivotBp !== 10_000) {
        params.push(`pivotBp=${curve.pivotBp}`);
      }
      break;
    case 'sigmoid':
    case 'tanh':
      params.push(`maxGainBp=${curve.maxGainBp}`, `slopeBp=${curve.slopeBp}`);
      break;
  }
  if (curve.mode !== undefined && curve.mode !== 'mul') {
    params.push(`mode=${curve.mode}`);
  }
  return params.length === 0 ? curve.kind : `${curve.kind}(${params.join(', ')})`;
}

function formatBounds(min: number | undefined, max: number | undefined): string {
  if (min !== undefined && max !== undefined) {
    return `[${min}, ${max}]`;
  }
  if (min !== undefined) {
    return `≥ ${min}`;
  }
  if (max !== undefined) {
    return `≤ ${max}`;
  }
  return EMPTY;
}

// Every defined component must show up in the manifest with an owner:
// a defined-but-unowned component is dead schema (ADR 0047).
export function checkComponentOwnership(
  manifest: ManifestLike,
  registryIds: Iterable<string>,
): string[] {
  const owners = new Map(manifest.components.map((c) => [c.id, c.owner]));
  const errors: string[] = [];
  for (const id of registryIds) {
    if (!owners.has(id)) {
      errors.push(`component '${id}' is defined but does not appear in the manifest`);
    } else if (owners.get(id) === null) {
      errors.push(`component '${id}' is defined but no module owns it`);
    }
  }
  return errors;
}

export function renderContracts(
  manifest: ManifestLike,
  stats: readonly StatDefLike[] = [],
  modifiers: readonly ModifierDefLike[] = [],
): string {
  const out: string[] = [
    GENERATED_HEADER,
    '',
    '# 模拟契约清单',
    '',
    `阶段顺序：${manifest.phases.join(' → ')}`,
    '',
    '## 阶段执行顺序',
    '',
    '| 阶段 | 系统 | 模块 | 每 N tick | 偏移 |',
    '|---|---|---|---|---|',
  ];
  for (const phase of manifest.phases) {
    for (const module of manifest.modules) {
      for (const system of module.systems) {
        if (system.phase !== phase) {
          continue;
        }
        out.push(
          `| ${phase} | \`${system.id}\` | \`${module.id}\` | ${system.everyTicks} | ${system.offset} |`,
        );
      }
    }
  }

  out.push('', '## 模块');
  for (const module of manifest.modules) {
    out.push('', `### \`${module.id}\``, '');
    if (module.systems.length === 0) {
      out.push('无系统。');
    } else {
      out.push('| 系统 | 阶段 | 每 N tick | 偏移 | 读取 | 发出 |', '|---|---|---|---|---|---|');
      for (const system of module.systems) {
        out.push(
          `| \`${system.id}\` | ${system.phase} | ${system.everyTicks} | ${system.offset} | ` +
            `${orEmpty(system.reads)} | ${orEmpty(system.emits)} |`,
        );
      }
    }
    const list = (label: string, items: readonly string[]): void => {
      if (items.length > 0) {
        out.push('', `- ${label}：${orEmpty(items)}`);
      }
    };
    const listEmitting = (
      label: string,
      items: readonly { id: string; emits: string[] }[],
    ): void => {
      if (items.length > 0) {
        out.push(
          '',
          `- ${label}：${items
            .map(
              (item) =>
                `\`${item.id}\`` +
                (item.emits.length > 0 ? `（发出：${orEmpty(item.emits)}）` : ''),
            )
            .join(LIST_SEP)}`,
        );
      }
    };
    listEmitting('命令', module.commands);
    listEmitting('延迟效果', module.effects);
    list('快照通道', module.channels);
    list('模块状态', module.states);
    list('检查器', module.inspectors);
    list('探针', module.probes);
    list('修饰域', module.modifierDomains);
    list('解锁域', module.unlockDomains);
  }

  out.push('', '## 组件', '', '| 组件 | 字段 | 所属 | 写者 |', '|---|---|---|---|');
  for (const c of manifest.components) {
    const fields = Object.entries(c.fields)
      .map(([name, type]) => `${name}: ${type}`)
      .join(LIST_SEP);
    out.push(
      `| \`${c.id}\` | ${fields === '' ? EMPTY : fields} | ${c.owner ?? EMPTY} | ${c.writer ?? EMPTY} |`,
    );
  }

  out.push('', '## 网格层', '', '| 层 | 类型 | 按阵营 | 写者 |', '|---|---|---|---|');
  for (const l of manifest.layers) {
    out.push(`| \`${l.id}\` | ${l.type} | ${l.perFaction ? '是' : '否'} | ${l.writer ?? EMPTY} |`);
  }

  out.push('', '## 消息', '', '| 类型 | 种类 | 可见性 |', '|---|---|---|');
  for (const m of manifest.messages) {
    out.push(`| \`${m.type}\` | ${m.kind} | ${m.visibility ?? EMPTY} |`);
  }

  if (stats.length > 0) {
    out.push(
      '',
      '## 统计量',
      '',
      '| 统计量 | 曲线 | 范围 | 量化 | 单位 | 越低越好 |',
      '|---|---|---|---|---|---|',
    );
    const sortedStats = [...stats].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const stat of sortedStats) {
      out.push(
        `| \`${stat.id}\` | ${formatCurve(stat.curve)} | ${formatBounds(stat.min, stat.max)} | ` +
          `${stat.quantize} | ${stat.displayUnit} | ${stat.lowerIsBetter ? '是' : '否'} |`,
      );
    }
  }

  if (modifiers.length > 0) {
    out.push('', '## 实体修饰器', '', '| 修饰器 | 统计量 | 运算 |', '|---|---|---|');
    const sortedModifiers = [...modifiers].sort((a, b) =>
      a.stat.id < b.stat.id
        ? -1
        : a.stat.id > b.stat.id
          ? 1
          : a.id < b.id
            ? -1
            : a.id > b.id
              ? 1
              : 0,
    );
    for (const mod of sortedModifiers) {
      out.push(`| \`${mod.id}\` | \`${mod.stat.id}\` | ${mod.op} |`);
    }
  }

  return [...out, ''].join('\n');
}

// ---------------------------------------------------------------------------
// exports.md: public surface of every feature/kernel barrel via the TS
// compiler API — names, declaration kinds, first doc-comment line.
// ---------------------------------------------------------------------------

const CALLEE_KINDS: Record<string, string> = {
  defineComponent: 'component def',
  defineEvent: 'event def',
  defineIntent: 'intent def',
  defineCommand: 'command def',
  defineGridLayer: 'layer def',
  defineSnapshotChannel: 'channel def',
  defineStat: 'stat def',
  defineModifier: 'modifier def',
};

function exportKind(decl: ts.Declaration): string {
  if (ts.isFunctionDeclaration(decl) || ts.isFunctionExpression(decl)) {
    return 'function';
  }
  if (ts.isClassDeclaration(decl)) {
    return 'class';
  }
  if (ts.isInterfaceDeclaration(decl)) {
    return 'interface';
  }
  if (ts.isTypeAliasDeclaration(decl)) {
    return 'type';
  }
  if (ts.isEnumDeclaration(decl)) {
    return 'enum';
  }
  if (ts.isModuleDeclaration(decl)) {
    return 'namespace';
  }
  if (ts.isVariableDeclaration(decl)) {
    const init = decl.initializer;
    if (init !== undefined && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
      return 'function';
    }
    if (init !== undefined && ts.isCallExpression(init) && ts.isIdentifier(init.expression)) {
      return CALLEE_KINDS[init.expression.text] ?? 'const';
    }
    return 'const';
  }
  return 'export';
}

// 'e.g.', 'i.e.', 'etc.', 'vs.' end a token, not a sentence.
const SENTENCE_ABBREVIATIONS = new Set(['e.g.', 'i.e.', 'etc.', 'vs.']);

// First sentence of a doc block: cut at '。', or at '.' followed by a
// space / end of text unless it terminates a common abbreviation or sits
// inside parentheses. Otherwise truncate at 140 chars.
function firstSentence(block: string): string {
  let depth = 0;
  for (let i = 0; i < block.length; i += 1) {
    const ch = block[i];
    if (ch === '(' || ch === '（') {
      depth += 1;
    } else if (ch === ')' || ch === '）') {
      depth = Math.max(0, depth - 1);
    }
    if (depth !== 0) {
      continue;
    }
    if (ch === '。') {
      return block.slice(0, i + 1);
    }
    if (ch === '.' && (i + 1 >= block.length || block[i + 1] === ' ')) {
      const token = /[\w.]+$/.exec(block.slice(0, i + 1))?.[0] ?? '';
      if (!SENTENCE_ABBREVIATIONS.has(token)) {
        return block.slice(0, i + 1);
      }
    }
  }
  return block.length > 140 ? `${block.slice(0, 140)}…` : block;
}

function commentLines(range: ts.CommentRange, text: string): string[] {
  const raw = text.slice(range.pos, range.end);
  if (range.kind === ts.SyntaxKind.SingleLineCommentTrivia) {
    return [raw.slice(2)];
  }
  const inner = raw.replace(/^\/\*+/, '').replace(/\*\/$/, '');
  return inner.split(/\r?\n/).map((line) => line.replace(/^\s*\*\s?/, ''));
}

function startsLine(text: string, pos: number): boolean {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
  return /^[ \t]*$/.test(text.slice(lineStart, pos));
}

// The comment block immediately adjacent to the declaration's enclosing
// statement (leading comments attach to the VariableStatement, not the
// VariableDeclaration). A blank line ends the block, and a comment that
// does not start its own line is a trailing comment of the previous
// statement — neither counts. Supports '//' runs and '/* */'/'/** */'
// blocks; the joined text is cut to its first sentence.
function leadingComment(decl: ts.Declaration): string {
  const node: ts.Node = ts.isVariableDeclaration(decl) ? decl.parent.parent : decl;
  const text = decl.getSourceFile().getFullText();
  const ranges = ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [];
  const block: ts.CommentRange[] = [];
  let end = node.getStart();
  for (let i = ranges.length - 1; i >= 0; i -= 1) {
    const range = ranges[i];
    if (range === undefined) {
      break;
    }
    if (/\n\s*\n/.test(text.slice(range.end, end)) || !startsLine(text, range.pos)) {
      break;
    }
    block.unshift(range);
    end = range.pos;
  }
  const joined = block
    .flatMap((r) => commentLines(r, text))
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ');
  return firstSentence(joined).replace(/\|/g, '\\|');
}

const REQUIRED_SURFACE_FILES = [
  'src/audio/index.ts',
  'src/core/index.ts',
  'src/kernel/index.ts',
  'src/content/index.ts',
  'src/content/meta.ts',
  'src/protocol/index.ts',
  'src/meta/index.ts',
  'src/testing/index.ts',
  'src/ui/kit/index.ts',
  'src/ui/hub/index.ts',
  'src/ui/loading/index.ts',
  'src/ui/hud-panels.ts',
  'src/ui/inspector/index.ts',
  'src/ui/minimap/index.tsx',
  'src/render/scene.ts',
  'src/render/theme/index.ts',
  'src/client/audio-contributions.ts',
  'src/client/audio-events.ts',
  'src/client/contributions.ts',
  'src/client/canvas-input.ts',
  'src/host/storage.ts',
  'src/host/display.ts',
  'src/host/hub-assets.ts',
  'src/host/vrm-storage.ts',
];

function subdirs(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function addIfExists(
  files: Set<string>,
  candidates: readonly string[],
  frontendRoot: string,
): void {
  for (const candidate of candidates) {
    if (existsSync(path.join(frontendRoot, candidate))) files.add(candidate);
  }
}

// Why not include src/i18n/index.ts in exportSurfaceFiles(): it is a pure side-effect
// i18next.init + module augmentation file with 0 TypeScript exports.
export function exportSurfaceFiles(frontendRoot: string = FRONTEND_ROOT): string[] {
  const missing = REQUIRED_SURFACE_FILES.filter((rel) => !existsSync(path.join(frontendRoot, rel)));
  if (missing.length > 0) {
    throw new Error(`missing declared export surface file(s): ${missing.join(', ')}`);
  }
  const files = new Set<string>(REQUIRED_SURFACE_FILES);
  for (const feature of subdirs(path.join(frontendRoot, 'src', 'features'))) {
    addIfExists(
      files,
      [
        `src/features/${feature}/protocol.ts`,
        `src/features/${feature}/content.ts`,
        ...['sim', 'rules', 'render', 'ui'].flatMap((sub) => [
          `src/features/${feature}/${sub}/index.ts`,
          `src/features/${feature}/${sub}/index.tsx`,
        ]),
      ],
      frontendRoot,
    );
  }
  for (const mode of subdirs(path.join(frontendRoot, 'src', 'modes'))) {
    addIfExists(
      files,
      [
        `src/modes/${mode}/index.ts`,
        `src/modes/${mode}/index.tsx`,
        `src/modes/${mode}/protocol.ts`,
        `src/modes/${mode}/ui/index.ts`,
        `src/modes/${mode}/ui/index.tsx`,
      ],
      frontendRoot,
    );
  }
  return [...files].sort();
}

export function renderExports(
  files: readonly string[],
  frontendRoot: string = FRONTEND_ROOT,
): string {
  const program = ts.createProgram(
    files.map((f) => path.join(frontendRoot, f)),
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
      noEmit: true,
      jsx: ts.JsxEmit.ReactJSX,
      types: [],
    },
  );
  const checker = program.getTypeChecker();
  const out: string[] = [GENERATED_HEADER, '', '# 公共导出清单'];
  for (const rel of files) {
    const source = program.getSourceFile(path.join(frontendRoot, rel));
    if (source === undefined) {
      throw new Error(`export surface file not found: ${rel}`);
    }
    const symbol = checker.getSymbolAtLocation(source);
    if (symbol === undefined) {
      throw new Error(`export surface file has no module exports: ${rel}`);
    }
    out.push('', `## ${rel}`, '', '| 名称 | 种类 | 说明 |', '|---|---|---|');
    const rows = checker
      .getExportsOfModule(symbol)
      .map((exported) => {
        const resolved =
          (exported.flags & ts.SymbolFlags.Alias) !== 0
            ? checker.getAliasedSymbol(exported)
            : exported;
        const decl = resolved.declarations?.[0];
        return {
          name: exported.name,
          kind: decl !== undefined ? exportKind(decl) : 'export',
          comment: decl !== undefined ? leadingComment(decl) : '',
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind));
    for (const row of rows) {
      out.push(`| \`${row.name}\` | ${row.kind} | ${row.comment} |`);
    }
  }
  return [...out, ''].join('\n');
}

interface Generator {
  name: string;
  outputPath: string;
  generate: () =>
    { content: string; errors: string[] } | Promise<{ content: string; errors: string[] }>;
}

const GENERATORS: Generator[] = [
  {
    name: 'adr-index',
    outputPath: path.join(PLUGIN_ROOT, 'docs', 'generated', 'adr-index.md'),
    generate: () => {
      const result = scanAdrs(path.join(PLUGIN_ROOT, 'docs', 'adr'));
      return { content: renderAdrIndex(result.entries), errors: result.errors };
    },
  },
  {
    name: 'contracts',
    outputPath: path.join(PLUGIN_ROOT, 'docs', 'generated', 'contracts.md'),
    generate: async () => {
      const result = await withViteSsr(async (load: SsrLoad) => {
        const assault = (await load('/src/modes/assault/index.ts')) as {
          defaultSetup: (seed: number) => unknown;
        };
        const app = (await load('/src/app/resolve-setup.ts')) as {
          resolveSetup: (
            setup: unknown,
          ) => { sim: { describe(): ManifestLike } } | { error: string };
        };
        const resolved = app.resolveSetup(assault.defaultSetup(1));
        if ('error' in resolved) {
          throw new Error(`resolveSetup(defaultSetup(1)) failed: ${resolved.error}`);
        }
        // Same module instance as the sim: the registry holds every
        // defineComponent the app transitively loaded.
        const kernel = (await load('/src/kernel/components.ts')) as {
          COMPONENT_REGISTRY: Map<string, unknown>;
        };
        const statsMod = (await load('/src/kernel/stats.ts')) as {
          allStatDefs: () => readonly StatDefLike[];
          allModifierSources: () => readonly ModifierDefLike[];
        };
        const manifest = resolved.sim.describe();
        return {
          content: renderContracts(manifest, statsMod.allStatDefs(), statsMod.allModifierSources()),
          errors: checkComponentOwnership(manifest, kernel.COMPONENT_REGISTRY.keys()),
        };
      });
      return result;
    },
  },
  {
    name: 'exports',
    outputPath: path.join(PLUGIN_ROOT, 'docs', 'generated', 'exports.md'),
    generate: () => ({ content: renderExports(exportSurfaceFiles()), errors: [] }),
  },
];

async function runGenerators(check: boolean): Promise<number> {
  let failed = false;
  for (const generator of GENERATORS) {
    const { content, errors } = await generator.generate();
    if (errors.length > 0) {
      failed = true;
      console.error(`${generator.name}: validation errors:`);
      for (const error of errors) {
        console.error(`  - ${error}`);
      }
      continue;
    }
    let current: string | null;
    try {
      current = readFileSync(generator.outputPath, 'utf8');
    } catch {
      current = null;
    }
    if (current === content) {
      console.log(`${generator.name}: up to date`);
      continue;
    }
    if (check) {
      failed = true;
      console.error(`${generator.name}: ${generator.outputPath} is stale; run npm run gen:index`);
      continue;
    }
    mkdirSync(path.dirname(generator.outputPath), { recursive: true });
    writeFileSync(generator.outputPath, content);
    console.log(`${generator.name}: wrote ${generator.outputPath}`);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await runGenerators(process.argv.includes('--check')));
}
