import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LONG_FILE_EXEMPTIONS, longFileOffenders, measure, run } from './ratchet.ts';

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'ratchet-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  mkdirSync(path.join(root, 'tooling'), { recursive: true });
  writeBaseline({
    asAny: 0,
    tsIgnore: 0,
    tsExpectError: 0,
    eslintDisable: 0,
    longFiles: 0,
    viMockReact: 0,
    customNodeMaterials: 0,
  });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeBaseline(metrics: Record<string, number>) {
  writeFileSync(path.join(root, 'ratchet.json'), JSON.stringify(metrics));
}

const AS_ANY = 'as' + ' any';
const TS_IGNORE = '@ts-' + 'ignore';
const ESLINT_DISABLE_LINE = 'eslint-' + 'disable-line';
const VI_MOCK_REACT_SINGLE = 'vi.mock(' + "'react')";
const VI_MOCK_REACT_DOUBLE = 'vi.mock(' + '"react", () => ({}))';
const VI_MOCK_I18N = 'vi.mock(' + "'react-i18next')";

describe('measure', () => {
  it('counts each metric and skips fixtures', () => {
    writeFileSync(
      path.join(root, 'src', 'a.ts'),
      `const x = 1 ${AS_ANY};\n// ${ESLINT_DISABLE_LINE}\n`,
    );
    mkdirSync(path.join(root, 'tooling', 'fixtures'), { recursive: true });
    writeFileSync(path.join(root, 'tooling', 'fixtures', 'f.ts'), `${AS_ANY} ${TS_IGNORE}\n`);
    const metrics = measure(root);
    expect(metrics.asAny).toBe(1);
    expect(metrics.eslintDisable).toBe(1);
    expect(metrics.tsIgnore).toBe(0);
    expect(metrics.viMockReact).toBe(0);
  });

  it('detects react module mocks with single or double quotes without matching other modules', () => {
    writeFileSync(
      path.join(root, 'src', 'a.test.ts'),
      `${VI_MOCK_REACT_SINGLE};\n${VI_MOCK_REACT_DOUBLE};\n${VI_MOCK_I18N};\n`,
    );
    const metrics = measure(root);
    expect(metrics.viMockReact).toBe(2);
  });

  const lines = (n: number): string => new Array(n).fill('// x').join('\n');

  it('counts only files over the 800-line red line', () => {
    writeFileSync(path.join(root, 'src', 'red.ts'), lines(801));
    writeFileSync(path.join(root, 'src', 'yellow.ts'), lines(700));
    const metrics = measure(root);
    expect(metrics.longFiles).toBe(1);
  });

  it('does not let trailing newline or CRLF inflate line counts', () => {
    const exact800Crlf = `${new Array(800).fill('// x').join('\r\n')}\r\n`;
    writeFileSync(path.join(root, 'src', 'exact800.ts'), exact800Crlf);
    const metrics = measure(root);
    expect(metrics.longFiles).toBe(0);
    expect(longFileOffenders(root)).toEqual([]);
  });

  it('exempts tests, specs, test-world, and kernel testing scaffolding from longFiles only', () => {
    writeFileSync(path.join(root, 'src', 'a.test.ts'), lines(900));
    writeFileSync(path.join(root, 'src', 'test-world.ts'), lines(900));
    mkdirSync(path.join(root, 'src', 'kernel', 'testing'), { recursive: true });
    writeFileSync(path.join(root, 'src', 'kernel', 'testing', 'harness.ts'), lines(900));
    mkdirSync(path.join(root, 'e2e'), { recursive: true });
    writeFileSync(
      path.join(root, 'e2e', 'suite.spec.ts'),
      `${lines(900)}\nconst y = 1 ${AS_ANY};\n// ${TS_IGNORE}\n// ${ESLINT_DISABLE_LINE}\n`,
    );
    const metrics = measure(root);
    expect(metrics.longFiles).toBe(0);
    expect(metrics.asAny).toBe(1);
    expect(metrics.tsIgnore).toBe(1);
    expect(metrics.eslintDisable).toBe(1);
    expect(longFileOffenders(root)).toEqual([]);
  });

  it('counts *.module.css over 800 lines into longFiles and ignores global.css', () => {
    const cssLines = (n: number): string => new Array(n).fill('.x { opacity: 1; }').join('\n');
    writeFileSync(path.join(root, 'src', 'red.module.css'), cssLines(801));
    writeFileSync(path.join(root, 'src', 'six50.module.css'), cssLines(650));
    writeFileSync(path.join(root, 'src', 'ok.module.css'), cssLines(600));
    writeFileSync(path.join(root, 'src', 'global.css'), cssLines(900));
    const metrics = measure(root);
    expect(metrics.longFiles).toBe(1);
    expect(metrics.asAny).toBe(0);
    expect(longFileOffenders(root)).toEqual([{ file: 'src/red.module.css', lines: 801 }]);
  });

  it('supports named exemptions for longFiles without exempting escape-hatch metrics', () => {
    for (const [relPath, reason] of Object.entries(LONG_FILE_EXEMPTIONS)) {
      expect(reason.trim().length, `${relPath} exemption needs a non-empty reason`).toBeGreaterThan(
        0,
      );
    }
    writeFileSync(
      path.join(root, 'src', 'exempt.ts'),
      `${lines(850)}\nconst a = 1 ${AS_ANY};\n// ${TS_IGNORE}\nconst m = new MeshBasicNodeMaterial({});\n`,
    );
    const exemptions = { 'src/exempt.ts': 'Naturally verbose declarative table' };
    const metrics = measure(root, exemptions);
    expect(metrics.longFiles).toBe(0);
    expect(metrics.asAny).toBe(1);
    expect(metrics.tsIgnore).toBe(1);
    expect(metrics.customNodeMaterials).toBe(1);
    expect(longFileOffenders(root, exemptions)).toEqual([]);
    expect(() => measure(root, { 'src/exempt.ts': '   ' })).toThrow(/Why reason/);
  });

  it('counts customNodeMaterials in production src files while skipping tests and tooling', () => {
    writeFileSync(
      path.join(root, 'src', 'a.ts'),
      'const m1 = new MeshBasicNodeMaterial({});\nconst m2 = new FtdStandardNodeMaterial({});\n',
    );
    writeFileSync(
      path.join(root, 'src', 'a.test.ts'),
      'const testMat = new MeshBasicNodeMaterial({});\n',
    );
    writeFileSync(
      path.join(root, 'tooling', 't.ts'),
      'const toolMat = new MeshBasicNodeMaterial({});\n',
    );
    const metrics = measure(root);
    expect(metrics.customNodeMaterials).toBe(2);
  });

  it('scans eval and e2e helpers for all metrics including longFiles', () => {
    mkdirSync(path.join(root, 'eval'), { recursive: true });
    mkdirSync(path.join(root, 'e2e'), { recursive: true });
    writeFileSync(path.join(root, 'eval', 'bench.ts'), `${lines(801)}\nconst a = 1 ${AS_ANY};\n`);
    writeFileSync(path.join(root, 'e2e', 'helpers.ts'), `${lines(801)}\n// ${TS_IGNORE}\n`);
    const metrics = measure(root);
    expect(metrics.longFiles).toBe(2);
    expect(metrics.asAny).toBe(1);
    expect(metrics.tsIgnore).toBe(1);
  });
});

describe('long-file red line and diagnostics', () => {
  const lines = (n: number): string => new Array(n).fill('// x').join('\n');

  it('does not emit console.warn for 601-800 line files', () => {
    writeFileSync(path.join(root, 'src', 'seven-hundred.ts'), lines(700));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(run([], root)).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
    log.mockRestore();
  });

  it('prints offending files and anti-slicing guidance when longFiles regresses', () => {
    writeFileSync(path.join(root, 'src', 'bloated.ts'), lines(825));
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(run([], root)).toBe(1);
    const stderr = err.mock.calls.flat().join('\n');
    expect(stderr).toMatch('src/bloated.ts: 825 lines (limit 800)');
    expect(stderr).toMatch('Do NOT split tightly coupled code');
    expect(stderr).toMatch('LONG_FILE_EXEMPTIONS');
    err.mockRestore();
  });
});

describe('run', () => {
  it('fails when a metric regresses', () => {
    writeFileSync(path.join(root, 'src', 'a.ts'), `const x = 1 ${AS_ANY};\n`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(run([], root)).toBe(1);
    expect(err.mock.calls.flat().join('\n')).toMatch('asAny');
    err.mockRestore();
  });

  it('fails when a metric improved but baseline was not updated', () => {
    writeBaseline({
      asAny: 1,
      tsIgnore: 0,
      tsExpectError: 0,
      eslintDisable: 0,
      longFiles: 0,
      viMockReact: 0,
      customNodeMaterials: 0,
    });
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(run([], root)).toBe(1);
    expect(err.mock.calls.flat().join('\n')).toMatch('ratchet:update');
    err.mockRestore();
  });

  it('update refuses to raise a baseline without --allow-increase', () => {
    writeFileSync(path.join(root, 'src', 'a.ts'), `const x = 1 ${AS_ANY};\n`);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(run(['--update'], root)).toBe(1);
    expect(run(['--update', '--allow-increase'], root)).toBe(0);
    const written = JSON.parse(readFileSync(path.join(root, 'ratchet.json'), 'utf8')) as {
      asAny: number;
    };
    expect(written.asAny).toBe(1);
  });
});
