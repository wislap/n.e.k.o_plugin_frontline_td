// Read the working tree, including edits that have not reached generated indexes yet.
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { splitLines } from './ratchet.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
const HELP = `npm run context -- <领域 | module 领域 | task 需求 | file 路径 | symbol 标识符 | diff>
领域：功能目录名、render、hud、audio、saves、tooling 等。路径相对插件或 frontend。
--brief / --deep 调整输出上限。symbol --precise 用 TypeScript 解析引用。
diff 包括已暂存、未暂存、未跟踪的路径。仅给出验证建议，不运行检查。`;

type Entry = { file: string; line: number; text: string };
type Source = { file: string; body: string };
const testFile = /\.(?:test|spec)\.tsx?$/;
const feature = /^frontend\/src\/features\/([^/]+)\//;
const slash = (s: string) => s.replaceAll('\\', '/');

function responsibilities(docs: Entry[]) {
  return docs.filter(
    (entry, i) =>
      feature.test(entry.file) &&
      docs[i - 1]?.text === '## 职责' &&
      docs[i - 1]?.file === entry.file,
  );
}

function collect(root: string) {
  const files = globSync(
    [
      'frontend/{src,e2e,tooling,eval}/**/*.{ts,tsx,css}',
      'frontend/*.ts',
      'frontend/package.json',
      '.github/workflows/frontend.yml',
      'frontend/src/features/*/README.md',
      'docs/specs/*.md',
      'README.md',
    ],
    { cwd: root, exclude: ['**/node_modules/**', 'frontend/tooling/fixtures/**'] },
  )
    .map(slash)
    .sort();
  const code: Source[] = [];
  const docs: Entry[] = [];
  for (const file of files) {
    const body = readFileSync(path.join(root, file), 'utf8');
    if (!file.endsWith('.md')) code.push({ file, body });
    else
      splitLines(body).forEach((text, i) => {
        if (text.trim()) docs.push({ file, line: i + 1, text: text.trim() });
      });
  }
  return { code, docs };
}

// Group related paths by engineering concern. A file can require several checks.
const domains = [
  {
    name: 'render',
    paths:
      /\/render\/|\/app\/(?:useMatchLifecycle|useHubStageData)|\/client\/(?:preload|camera)|\/tooling\/(?:browser-gl|shots|perf-probe)/,
    spec: 'stage-and-render',
    checks: [
      'npm run shots（相关视角读图）',
      'npm run perf:probe（冷启、出击、Hub/Battle 帧率）',
      'E2E smoke / resilience / camera-transition',
    ],
  },
  {
    name: 'hud',
    paths: /\/(?:ui|input|client)\/|\/e2e\/(?:hud-and-modes|system-menu)/,
    spec: 'client-hud-input',
    checks: ['npm run check:styles', 'E2E hud-and-modes / system-menu'],
  },
  {
    name: 'audio',
    paths:
      /\/audio\/|\/(?:app|client)\/audio-|\/ui\/audio\.|\/ui\/system-menu\/AudioSection\.tsx$|\/client\/preferences|\/e2e\/system-menu/,
    spec: 'audio',
    checks: ['音频引擎与贡献点单测', 'E2E system-menu（音频设置与静音持久化）'],
  },
  {
    name: 'saves',
    paths: /\/(?:host|meta)\/|\/app\/hub-|\/client\/preferences|\/ui\/hub\/|\/e2e\/hub\./,
    spec: 'meta-and-saves',
    checks: ['存储与控制器单测', 'E2E hub'],
  },
  {
    name: 'locomotion',
    paths:
      /\/features\/(?:terrain|movement|pathing|squads)\/(?:sim|rules|protocol|README)|\/eval\/locomotion\//,
    spec: 'locomotion',
    checks: ['npm run eval:locomotion', 'E2E command-waypoints'],
  },
  {
    name: 'tooling',
    paths: /^\.github\/workflows\/|^frontend\/(?:tooling\/|e2e\/|[^/]+\.config\.ts|package\.json)/,
    spec: '',
    checks: ['工具单测、对应脚本'],
  },
];

function changed(root: string) {
  const git = (args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  return [
    ...new Set([
      ...git(['diff', 'HEAD', '--no-renames', '--name-only', '-z', '--']),
      ...git(['ls-files', '--others', '--exclude-standard', '-z']),
    ]),
  ].sort();
}

function indexed(root: string, needle: RegExp): Entry[] {
  const hits: Entry[] = [];
  for (const name of ['exports', 'contracts']) {
    const file = 'docs/generated/' + name + '.md';
    let section = '';
    splitLines(readFileSync(path.join(root, file), 'utf8')).forEach((text, i) => {
      if (text.startsWith('##')) section = text.replace(/^#+ /, '');
      if (needle.test(text))
        hits.push({
          file,
          line: i + 1,
          text: section === text.replace(/^#+ /, '') ? section : section + ' ' + text,
        });
    });
  }
  return hits;
}

function symbolPattern(name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const boundary = name.startsWith('--') ? '[\\w-]' : '[\\w$]';
  return new RegExp('(?<!' + boundary + ')' + escaped + '(?!' + boundary + ')');
}

function references(code: Source[], needle: RegExp) {
  const hits: Entry[] = [];
  for (const { file, body } of code) {
    if (!needle.test(body)) continue;
    splitLines(body).forEach((text, i) => {
      if (needle.test(text)) hits.push({ file, line: i + 1, text: text.trim() });
    });
  }
  return hits;
}

function definitions(hits: Entry[], name: string) {
  const pattern = symbolPattern(name);
  return hits.filter(({ file, text }) => {
    if (testFile.test(file)) return false;
    const index = text.search(pattern);
    const prefix = text.slice(0, index);
    if (name.startsWith('--'))
      return (
        !prefix.trim() &&
        text
          .slice(index + name.length)
          .trimStart()
          .startsWith(':')
      );
    return (
      /\b(?:function\*?|class|const|let|enum|interface|type|var)\s+$/.test(prefix) ||
      (/^(?:(?:public|private|protected|static|async|readonly|get|set)\s+)*$/.test(prefix) &&
        /^\s*(?:\??:|\([^;]*\)\s*(?::|\{))/.test(text.slice(index + name.length)))
    );
  });
}

// Rank lines from maintained docs, then follow their source links. CJK bigrams
// allow partial matches without a translation table or a remote embedding model.
function rankTask(query: string, docs: Entry[], code: Source[]) {
  const words = new Set<string>();
  for (const [word] of query.toLowerCase().matchAll(/[a-z_][a-z\d_-]*|[\p{Script=Han}]+/gu)) {
    if (/^[a-z_]/.test(word)) words.add(word);
    else for (let i = 0; i < word.length - 1; i++) words.add(word.slice(i, i + 2));
  }
  const score = (s: string) => {
    const lower = s.toLowerCase();
    let n = 0;
    for (const word of words) if (lower.includes(word)) n++;
    return n;
  };
  const ranked = docs
    .map((entry) => ({ entry, n: score(entry.text) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n);
  // Prefer direct links, then rare identifiers mentioned in the same paragraph.
  const weights = new Map<string, number>();
  const boost = (file: string, n: number) => weights.set(file, (weights.get(file) ?? 0) + n);
  for (const { entry, n } of ranked.slice(0, 12)) {
    for (const link of linkedFiles(entry)) boost(link, n * 6);
    for (const neighbor of docs) {
      if (n > 1 && neighbor.file === entry.file && Math.abs(neighbor.line - entry.line) === 1)
        for (const link of linkedFiles(neighbor)) boost(link, n * 2);
    }
    for (const [, file] of entry.text.matchAll(/`([\w/-]+\.tsx?)`/g))
      if (file) boost('frontend/src/' + file, n * 5);
    if (feature.test(entry.file)) boost(path.posix.dirname(entry.file) + '/sim/module.ts', n * 3);
    for (const [, id] of entry.text.matchAll(/`([a-zA-Z_$][\w$]{4,})(?:\(\))?`/g)) {
      if (!id) continue;
      const matches = code.filter((s) => !testFile.test(s.file) && s.body.includes(id));
      if (matches.length <= 4) for (const m of matches) boost(m.file, n / matches.length);
    }
  }
  for (const entry of responsibilities(docs)) {
    if (score(entry.text))
      boost(path.posix.dirname(entry.file) + '/sim/module.ts', score(entry.text) * 6);
  }
  const sources = code
    .map(({ file }) => ({ file, n: (weights.get(file) ?? 0) + score(file) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || Number(testFile.test(a.file)) - Number(testFile.test(b.file)))
    .map((x) => x.file);
  return { docs: ranked.map((x) => x.entry), sources };
}

function linkedFiles(entry: Entry) {
  return [...entry.text.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)].map((m) =>
    path.posix.join(path.posix.dirname(entry.file), m[1] ?? ''),
  );
}

function summarize(entry: Entry) {
  const text = entry.text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  return (
    entry.file +
    ':' +
    String(entry.line) +
    '  ' +
    (text.length > 200 ? text.slice(0, 199) + '…' : text)
  );
}

function format(groups: Map<string, string[]>, budget: number, limit: number) {
  const sections: string[] = [];
  let remaining = budget;
  const active = [...groups].filter(([, lines]) => lines.length);
  for (const [i, [title, lines]] of active.entries()) {
    const rows = [...new Set(lines)];
    const head = '【' + title + '】';
    // Reserve room for downstream sections even with a high-fanout symbol.
    const allowance = remaining - (active.length - i - 1) * Math.floor(budget / active.length);
    let used = head.length + 32;
    const shown: string[] = [];
    for (const row of rows) {
      if (shown.length >= limit || used + row.length > allowance) {
        if (!shown.length && allowance > used + 1)
          shown.push(row.slice(0, allowance - used - 1) + '…');
        break;
      }
      shown.push(row);
      used += row.length + 1;
    }
    const suffix =
      rows.length > shown.length ? '（另有 ' + String(rows.length - shown.length) + ' 条）' : '';
    const section = [head + suffix, ...shown].join('\n');
    remaining -= section.length + 1;
    sections.push(section);
  }
  return sections.join('\n');
}

// Use the owning tsconfig, resolving barrel aliases and shadowed names by
// declaration identity. Keep the ordinary CLI path free of compiler startup.
async function preciseReferences(root: string, name: string, defs: Entry[]) {
  const ts = (await import('typescript')).default;
  const hits: Entry[] = [];
  const project = path.join(root, 'frontend');
  for (const dir of [project, path.join(project, 'tooling')]) {
    const config = ts.readConfigFile(path.join(dir, 'tsconfig.json'), (file) =>
      ts.sys.readFile(file),
    );
    if (config.error) throw Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
    const { fileNames, options } = ts.parseJsonConfigFileContent(config.config, ts.sys, slash(dir));
    const targets = defs.filter((d) => fileNames.includes(slash(path.join(root, d.file))));
    if (!targets.length) continue;
    const service = ts.createLanguageService({
      ...ts.sys,
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
      getCompilationSettings: () => options,
      getCurrentDirectory: () => dir,
      getScriptFileNames: () => fileNames,
      getScriptVersion: () => '0',
      getScriptSnapshot: (f) => {
        const body = ts.sys.readFile(f);
        return body === undefined ? undefined : ts.ScriptSnapshot.fromString(body);
      },
      getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    });
    try {
      for (const d of targets) {
        const file = slash(path.join(root, d.file));
        const source = service.getProgram()?.getSourceFile(file);
        if (!source) continue;
        const start = source.getPositionOfLineAndCharacter(d.line - 1, 0);
        const pos = start + source.text.slice(start).search(symbolPattern(name));
        for (const ref of service.getReferencesAtPosition(file, pos) ?? []) {
          const rel = slash(path.relative(root, ref.fileName));
          if (!rel.startsWith('frontend/') || rel.includes('/node_modules/')) continue;
          const src = service.getProgram()?.getSourceFile(ref.fileName);
          if (!src) continue;
          const { line } = src.getLineAndCharacterOfPosition(ref.textSpan.start);
          const text = src.text
            .slice(src.getLineStarts()[line], src.getLineStarts()[line + 1])
            .trim();
          hits.push({ file: rel, line: line + 1, text });
        }
      }
    } finally {
      service.dispose();
    }
  }
  return hits;
}

function relatedTests(
  operation: string,
  code: Source[],
  paths: string[],
  refs: Entry[],
  linkedTests: Set<string>,
) {
  const tests = new Map<string, string>();
  const scope = new Set(paths);
  for (const r of refs)
    if (testFile.test(r.file) && !tests.has(r.file))
      tests.set(r.file, r.file + ':' + String(r.line));
  const stems = new Set(paths.map((f) => f.replace(/\.tsx?$/, '')));
  const candidates = code.filter(({ file }) => testFile.test(file));
  const addTests = (match: (s: Source) => boolean) => {
    for (const s of candidates) if (!tests.has(s.file) && match(s)) tests.set(s.file, s.file);
  };
  addTests(({ file }) => scope.has(file) || stems.has(file.replace(/\.(?:test|spec)\.tsx?$/, '')));
  addTests(({ file }) => linkedTests.has(file));
  if (operation === 'file' || operation === 'diff') {
    const names = [...stems]
      .map((f) => path.posix.basename(f))
      .filter((n) => n.length > 4 && n !== 'index');
    addTests(({ body }) => names.some((n) => body.includes('/' + n)));
    const dependencies = new Set<string>();
    for (const { file, body } of code)
      if (scope.has(file)) {
        for (const [, id] of body.matchAll(/from ['"](\.[^'"]+)['"]/g))
          if (id) dependencies.add(path.posix.join(path.posix.dirname(file), id));
      }
    addTests(({ file }) => dependencies.has(file.replace(/\.test\.tsx?$/, '')));
  }
  if (operation === 'module') {
    const features = new Set(paths.map((f) => feature.exec(f)?.[1]).filter(Boolean));
    addTests(({ file }) => feature.test(file) && features.has(feature.exec(file)?.[1]));
  }
  return [...tests.values()];
}

export async function context(args: string[], root = ROOT): Promise<string> {
  if (!args.length || args.includes('--help')) return HELP;
  const flags = new Set(args.filter((a) => ['--brief', '--deep', '--precise'].includes(a)));
  const words = args.filter((a) => !flags.has(a));
  const [command = '', ...rest] = words;
  const operation = ['symbol', 'module', 'file', 'diff', 'task'].includes(command)
    ? command
    : 'module';
  const query = (operation === 'module' && command !== 'module' ? words : rest).join(' ').trim();
  if (
    (operation === 'diff' ? words.length !== 1 : !query) ||
    (operation !== 'symbol' && flags.has('--precise')) ||
    (flags.has('--brief') && flags.has('--deep')) ||
    (operation !== 'task' && operation !== 'file' && words.length > 2)
  )
    throw Error(HELP);
  const { code, docs } = collect(root);
  const groups = new Map<string, string[]>();
  let paths: string[];
  let rules: Entry[] = [];
  let refs: Entry[] = [];
  let indexes: Entry[] = [];
  let moduleName = '';
  if (operation === 'diff') {
    paths = changed(root);
    if (!paths.length) return '工作区无改动。';
    groups.set('相对 HEAD 的路径（含未跟踪）', paths);
  } else if (operation === 'symbol') {
    const pattern = symbolPattern(query);
    refs = references(code, pattern);
    const defs = definitions(refs, query);
    if (flags.has('--precise')) {
      const symbols = defs.filter((d) => /\.tsx?$/.test(d.file));
      if (!symbols.length)
        throw Error('未找到可解析的 TypeScript 声明。请去掉 --precise 查询文本。');
      refs = await preciseReferences(root, query, symbols);
      if (!refs.length) throw Error('当前 TS 工程未解析到引用，请去掉 --precise。');
    }
    groups.set('声明候选' + (defs.length > 1 ? '（同名合并）' : ''), defs.map(summarize));
    const uses = refs.filter(
      (r) => !testFile.test(r.file) && !defs.some((d) => d.file === r.file && d.line === r.line),
    );
    const isImport = (r: Entry) => /^(?:import |export \{|[\w$]+,?$)/.test(r.text);
    uses.sort((a, b) => Number(isImport(a)) - Number(isImport(b)));
    groups.set(
      flags.has('--precise') ? 'TS 引用（非调用图）' : '文本引用候选',
      uses.map(summarize),
    );
    paths = [...new Set([...defs, ...refs].map((r) => r.file))];
    rules = docs.filter((d) => pattern.test(d.text));
    indexes = indexed(root, pattern);
  } else if (operation === 'task') {
    const result = rankTask(query, docs, code);
    paths = result.sources.slice(0, 5);
    rules = result.docs;
    groups.set('相关路径候选', result.sources);
  } else if (operation === 'file') {
    const rel = path.posix.normalize(slash(query));
    paths = [...new Set([...code, ...docs].map((s) => s.file))].filter(
      (f) => f === rel || f === 'frontend/' + rel,
    );
    if (!paths.length) throw Error('找不到工作区源码或现行文档：' + query);
  } else {
    moduleName = query;
    const domain = domains.find((d) => d.name === query);
    const prefix =
      'frontend/src/' +
      (code.some((s) => s.file.startsWith('frontend/src/features/' + query + '/'))
        ? 'features/'
        : '') +
      query +
      '/';
    paths = code
      .filter((s) => (domain ? domain.paths.test(s.file) : s.file.startsWith(prefix)))
      .map((s) => s.file);
    if (!paths.length) throw Error('未知领域：' + query + '。自然语言请用 task。');
    indexes = indexed(root, symbolPattern('frontline_td:' + query));
  }

  const focus = paths.filter((f) => !testFile.test(f));
  const domainScope = operation === 'task' ? paths.slice(0, 3) : paths;
  const domain = domains.find((d) => d.name === moduleName);
  const concerns = domain
    ? [domain]
    : domains.filter((d) =>
        domainScope.some((f) => d.paths.test(f) || f === 'docs/specs/' + d.spec + '.md'),
      );
  const features = new Set(paths.map((f) => feature.exec(f)?.[1]).filter(Boolean));
  const scope = new Set(paths);
  const related = docs.filter(
    (d) => (operation === 'file' && scope.has(d.file)) || linkedFiles(d).some((f) => scope.has(f)),
  );
  const readmes = docs.filter(
    (d) => feature.test(d.file) && features.has(feature.exec(d.file)?.[1]),
  );
  const specs = docs.filter((d) => concerns.some((c) => d.file === 'docs/specs/' + c.spec + '.md'));
  if (operation === 'module') {
    const linked = related.flatMap(linkedFiles).filter((f) => scope.has(f) && !testFile.test(f));
    const entries = focus.filter((f) => /\/(?:index|module|protocol)\.tsx?$/.test(f));
    const priority = feature.test(paths[0] ?? '') && !domain;
    groups.set(
      '源码入口',
      priority ? [...entries, ...linked, ...focus] : [...linked, ...entries, ...focus],
    );
  }
  if (operation === 'file') {
    groups.set('文件', paths);
    groups.set(
      '导出声明',
      references(
        code.filter((s) => scope.has(s.file)),
        /^export\s+/m,
      ).map(summarize),
    );
  }
  const selected = [
    ...rules,
    ...related,
    ...responsibilities(readmes),
    ...specs.filter((d) => d.text.startsWith('## ')),
  ];
  groups.set('现行文档', selected.map(summarize));
  groups.set('生成索引（以工作区为准）', indexes.map(summarize));
  const linkedTests = new Set([...rules.slice(0, 4), ...related].flatMap(linkedFiles));
  const checks = concerns.flatMap((c) => c.checks);
  if (domainScope.some((f) => !testFile.test(f) && /\/(?:sim|rules|kernel|core|content)\//.test(f)))
    checks.push('npm run test:scenario');
  if (
    domainScope.some(
      (f) => !testFile.test(f) && /\/features\/(?:pathing|movement|logistics)\/sim\//.test(f),
    )
  )
    checks.push('npm run eval:perf');
  if (operation === 'diff') {
    if (paths.some((f) => /^frontend\//.test(f))) checks.push('npm run verify（阶段收口）');
    if (paths.some((f) => f.endsWith('.md'))) checks.push('npm run check:docs');
    if (paths.some((f) => /\.py$|^(?:plugin|pyproject)\.toml$/.test(f)))
      checks.push('插件检查见 AGENTS.md「验证与 Git」');
  }
  groups.set('专项验证建议（frontend/）', checks);
  groups.set('相关测试候选', relatedTests(operation, code, paths, refs, linkedTests));
  const brief = flags.has('--brief');
  const deep = flags.has('--deep');
  return (
    format(groups, brief ? 1600 : deep ? 12000 : 4800, brief ? 5 : deep ? 24 : 8) ||
    '无匹配。请尝试领域名或更短的关键词。'
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(await context(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
