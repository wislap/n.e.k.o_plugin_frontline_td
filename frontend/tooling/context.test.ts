import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { context } from './context.ts';

let root: string;
const source = 'frontend/src/features/sample/sim/module.ts';
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const run = (...args: string[]) => context(args, root);
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'frontline-context-'));
  write(source, 'export function scoreValue() { return 42; }');
  write('docs/specs/sample.md', '积分计算见[实现](../../' + source + '#L1)');
  write('docs/generated/exports.md', '## sample\nscoreValue');
  write('docs/generated/contracts.md', '');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it('follows spec links and reads current files with either path separator', async () => {
  expect(await run('task', '调整积分计算')).toContain(source);
  expect(await run('sample')).toContain('test:scenario');
  expect(await run('module', 'sample')).toContain('积分计算');
  write(source, 'export const updated = 23;');
  expect(await run('file', 'src\\features\\sample\\sim\\module.ts')).toContain('updated');
  await expect(run('file', '../README.md')).rejects.toThrow();
});

it('keeps exact textual matches, tests and generated entries separate', async () => {
  write('frontend/src/used.test.ts', 'scoreValue();');
  write('frontend/src/other.ts', 'scoreValueExtra();');
  write('frontend/tooling/fixtures/sample.ts', 'scoreValue();');
  const text = await run('symbol', 'scoreValue');
  expect(text).toContain(source + ':1');
  expect(text).toContain('used.test.ts:1');
  expect(text).toContain('exports.md:2');
  expect(text).not.toMatch(/fixtures|scoreValueExtra/);
  write('frontend/src/shared.css', '--ink: blue;\n--ink-dark: black;');
  expect(await run('symbol', '--ink')).not.toContain('black');
});

it('resolves renamed exports and ignores unrelated local bindings in both projects', async () => {
  const config = { compilerOptions: { noLib: true, types: [] } };
  write('frontend/tsconfig.json', JSON.stringify({ ...config, include: ['src'] }));
  write('frontend/tooling/tsconfig.json', JSON.stringify(config));
  write(
    'frontend/src/barrel.ts',
    "export { scoreValue as calculate } from './features/sample/sim/module';",
  );
  write('frontend/src/use.ts', "import { calculate } from './barrel';\ncalculate();");
  write(
    'frontend/src/other.ts',
    'export function unrelated(scoreValue:number){return scoreValue;}',
  );
  write('frontend/tooling/score.ts', 'export function scoreValue() { return 2; }');
  write('frontend/tooling/use.ts', "import {scoreValue as total} from './score';\ntotal();");
  const text = await run('symbol', 'scoreValue', '--precise');
  expect(text).toContain('同名合并');
  expect(text).toContain('src/use.ts:2');
  expect(text).toContain('tooling/use.ts:2');
  expect(text).not.toContain('unrelated');
});

it('reports staged, unstaged, removed and new paths with verification guidance', async () => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
  git('init', '-q');
  git('add', '.');
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'fixture',
  );
  expect(await run('diff')).toContain('无改动');
  write('frontend/src/render/three space.ts', '');
  git('add', '.');
  write(source, 'export const value = 0;');
  rmSync(path.join(root, 'docs/specs/sample.md'));
  write('frontend/src/ui/style.css', '');
  const text = await run('diff');
  for (const s of [
    source,
    'three space.ts',
    'sample.md',
    'style.css',
    'perf:probe',
    'check:styles',
    'check:docs',
    'test:scenario',
  ])
    expect(text).toContain(s);
});

it('bounds large results while keeping checks and counting omissions', async () => {
  write(source, 'export const value = 1;\n' + ('value(' + '0'.repeat(300) + ');\n').repeat(100));
  for (const [flag, max] of [
    ['--brief', 1600],
    ['', 4800],
    ['--deep', 12000],
  ] as const) {
    const text = await run('symbol', 'value', ...[flag].filter(Boolean));
    expect(text.length).toBeLessThanOrEqual(max);
    expect(text).toContain('另有');
    expect(text).toContain('test:scenario');
  }
  await expect(run('diff', '--precise')).rejects.toThrow();
  await expect(run('symbol', 'none', '--precise')).rejects.toThrow();
  await expect(run('sample', '--brief', '--deep')).rejects.toThrow();
});
