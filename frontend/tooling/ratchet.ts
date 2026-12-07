/**
 * ratchet: code-health metrics that may only improve.
 *
 * Metrics are counted over frontend/src, frontend/tooling (fixtures
 * excluded), frontend/eval, and frontend/e2e and compared against
 * ratchet.json:
 *   ratchet            fail if any metric regressed; also fail if a metric
 *                      improved without the baseline being updated
 *   ratchet --update   write current values to ratchet.json; refuses to raise
 *                      a baseline unless --allow-increase is also passed
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const FRONTEND_ROOT = path.resolve(import.meta.dirname, '..');
const BASELINE_PATH = path.join(FRONTEND_ROOT, 'ratchet.json');
const SCANNED_DIRS = ['src', 'tooling', 'eval', 'e2e'];
// File-length policy (replaces ADR 0017's flat 400-line limit): non-exempt
// *.ts(x) and *.module.css files over LONG_FILE_RED_LINES count into the
// ratcheted `longFiles` metric; files in the yellow band are only printed as
// warnings. Unit/E2E tests (*.test.ts(x), *.spec.ts(x)) and kernel testing
// scaffolding are exempt from line-count limits ONLY (never from
// asAny/tsIgnore/eslintDisable).
const LONG_FILE_RED_LINES = 800;
const LONG_FILE_YELLOW_LINES = 600;
const LONG_FILE_EXEMPT = /\.(?:test|spec)\.tsx?$|test-world\.ts$/;
const LONG_FILE_EXEMPT_DIR = `${path.sep}src${path.sep}kernel${path.sep}testing${path.sep}`;
const TS_SOURCE_EXT = /\.(ts|tsx)$/;
const CSS_MODULE_EXT = /\.module\.css$/;

interface ScannedFile {
  readonly file: string;
  readonly kind: 'ts' | 'css';
}

function isLongFileExempt(file: string): boolean {
  return LONG_FILE_EXEMPT.test(file) || file.includes(LONG_FILE_EXEMPT_DIR);
}

export interface Metrics {
  asAny: number;
  tsIgnore: number;
  tsExpectError: number;
  eslintDisable: number;
  longFiles: number;
  viMockReact: number;
}

const METRIC_NAMES = Object.keys({
  asAny: 0,
  tsIgnore: 0,
  tsExpectError: 0,
  eslintDisable: 0,
  longFiles: 0,
  viMockReact: 0,
} satisfies Metrics) as (keyof Metrics)[];

function* scannedFiles(root: string): Generator<ScannedFile> {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'fixtures' || entry.name === 'node_modules') {
        continue;
      }
      yield* scannedFiles(full);
    } else if (TS_SOURCE_EXT.test(entry.name)) {
      yield { file: full, kind: 'ts' };
    } else if (CSS_MODULE_EXT.test(entry.name)) {
      yield { file: full, kind: 'css' };
    }
  }
}

export function splitLines(text: string): string[] {
  const norm = text.replace(/\r\n/g, '\n').replace(/\n$/, '');
  return norm === '' ? [] : norm.split('\n');
}

function countInText(text: string, pattern: RegExp): number {
  return [...text.matchAll(pattern)].length;
}

const PATTERNS = {
  asAny: /\bas\s+any\b/g,
  tsIgnore: /@ts-(?:ignore)\b/g,
  tsExpectError: /@ts-(?:expect-error)\b/g,
  eslintDisable: /eslint-(?:disable)(?:-next-line|-line)?\b/g,
  viMockReact: /\bvi\.mock\(\s*['"]react['"]\s*[,)]/g,
} as const;

export function measure(frontendRoot: string = FRONTEND_ROOT): Metrics {
  const metrics: Metrics = {
    asAny: 0,
    tsIgnore: 0,
    tsExpectError: 0,
    eslintDisable: 0,
    longFiles: 0,
    viMockReact: 0,
  };
  for (const dir of SCANNED_DIRS) {
    const dirPath = path.join(frontendRoot, dir);
    if (!existsSync(dirPath)) {
      continue;
    }
    for (const { file, kind } of scannedFiles(dirPath)) {
      const text = readFileSync(file, 'utf8');
      if (kind === 'ts') {
        metrics.asAny += countInText(text, PATTERNS.asAny);
        metrics.tsIgnore += countInText(text, PATTERNS.tsIgnore);
        metrics.tsExpectError += countInText(text, PATTERNS.tsExpectError);
        metrics.eslintDisable += countInText(text, PATTERNS.eslintDisable);
        metrics.viMockReact += countInText(text, PATTERNS.viMockReact);
      }
      if (!isLongFileExempt(file) && splitLines(text).length > LONG_FILE_RED_LINES) {
        metrics.longFiles += 1;
      }
    }
  }
  return metrics;
}

// Files in the yellow band (> yellow, <= red): advisory only — printed
// by `run`, never counted, never fails, never ratcheted.
export function longFileWarnings(frontendRoot: string = FRONTEND_ROOT): string[] {
  const warnings: string[] = [];
  for (const dir of SCANNED_DIRS) {
    const dirPath = path.join(frontendRoot, dir);
    if (!existsSync(dirPath)) {
      continue;
    }
    for (const { file } of scannedFiles(dirPath)) {
      if (isLongFileExempt(file)) {
        continue;
      }
      const lines = splitLines(readFileSync(file, 'utf8')).length;
      if (lines > LONG_FILE_YELLOW_LINES && lines <= LONG_FILE_RED_LINES) {
        warnings.push(`${path.relative(frontendRoot, file)}: ${lines} lines`);
      }
    }
  }
  return warnings.sort();
}

function readBaseline(baselinePath: string = BASELINE_PATH): Metrics {
  return JSON.parse(readFileSync(baselinePath, 'utf8')) as Metrics;
}

function compare(current: Metrics, baseline: Metrics): string[] {
  const problems: string[] = [];
  for (const name of METRIC_NAMES) {
    if (current[name] > baseline[name]) {
      problems.push(`${name}: ${current[name]} > baseline ${baseline[name]} (regression)`);
    } else if (current[name] < baseline[name]) {
      problems.push(
        `${name}: ${current[name]} < baseline ${baseline[name]}; ` +
          'run npm run ratchet:update to lock in the improvement',
      );
    }
  }
  return problems;
}

export function run(argv: string[], frontendRoot: string = FRONTEND_ROOT): number {
  const baselinePath = path.join(frontendRoot, 'ratchet.json');
  const current = measure(frontendRoot);

  if (argv.includes('--update')) {
    const baseline = readBaseline(baselinePath);
    const allowIncrease = argv.includes('--allow-increase');
    const increases = METRIC_NAMES.filter((name) => current[name] > baseline[name]);
    if (increases.length > 0 && !allowIncrease) {
      for (const name of increases) {
        console.error(
          `${name}: refusing to raise baseline ${baseline[name]} -> ${current[name]} ` +
            '(pass --allow-increase with a PR justification)',
        );
      }
      return 1;
    }
    writeFileSync(baselinePath, `${JSON.stringify(current, null, 2)}\n`);
    console.log('ratchet baseline updated');
    return 0;
  }

  const problems = compare(current, readBaseline(baselinePath));
  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(`- ${problem}`);
    }
    return 1;
  }
  for (const warning of longFileWarnings(frontendRoot)) {
    console.warn(`long-file warning (>${LONG_FILE_YELLOW_LINES} lines): ${warning}`);
  }
  console.log('ratchet: ok');
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(run(process.argv.slice(2)));
}
