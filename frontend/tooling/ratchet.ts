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
// File-length policy (ADR 0041 / ADR 0083): non-exempt *.ts(x) and
// *.module.css files over LONG_FILE_RED_LINES count into the ratcheted
// `longFiles` metric. The old 600-line yellow warning band was removed in
// ADR 0083 to avoid incentivizing mechanical slicing; explicit, justified
// exemptions live in LONG_FILE_EXEMPTIONS below (similar to Rust `// SAFETY:`).
const LONG_FILE_RED_LINES = 800;
const LONG_FILE_EXEMPT = /\.(?:test|spec)\.tsx?$|test-world\.ts$/;
const LONG_FILE_EXEMPT_DIR = `${path.sep}src${path.sep}kernel${path.sep}testing${path.sep}`;
const TS_SOURCE_EXT = /\.(ts|tsx)$/;
const CSS_MODULE_EXT = /\.module\.css$/;

/**
 * Explicit named exemptions from the 800-line `longFiles` red line (never
 * exempts `asAny`/`tsIgnore`/`tsExpectError`/`eslintDisable`/`viMockReact`).
 * Keys are POSIX paths relative to `frontend/`; values must state a non-empty
 * architectural reason (`Why`).
 */
export const LONG_FILE_EXEMPTIONS: Readonly<Record<string, string>> = {};

interface ScannedFile {
  readonly file: string;
  readonly kind: 'ts' | 'css';
}

function toPosixRelative(frontendRoot: string, file: string): string {
  return path.relative(frontendRoot, file).split(path.sep).join('/');
}

function assertValidExemptions(exemptions: Readonly<Record<string, string>>): void {
  for (const [relPath, reason] of Object.entries(exemptions)) {
    if (reason.trim() === '') {
      throw new Error(`LONG_FILE_EXEMPTIONS['${relPath}'] requires a non-empty Why reason`);
    }
  }
}

function isBuiltInTestOrScaffoldFile(file: string): boolean {
  return LONG_FILE_EXEMPT.test(file) || file.includes(LONG_FILE_EXEMPT_DIR);
}

function isLongFileExempt(
  frontendRoot: string,
  file: string,
  exemptions: Readonly<Record<string, string>>,
): boolean {
  if (isBuiltInTestOrScaffoldFile(file)) {
    return true;
  }
  return Object.prototype.hasOwnProperty.call(exemptions, toPosixRelative(frontendRoot, file));
}

export interface Metrics {
  asAny: number;
  tsIgnore: number;
  tsExpectError: number;
  eslintDisable: number;
  longFiles: number;
  viMockReact: number;
  customNodeMaterials: number;
}

const METRIC_NAMES = Object.keys({
  asAny: 0,
  tsIgnore: 0,
  tsExpectError: 0,
  eslintDisable: 0,
  longFiles: 0,
  viMockReact: 0,
  customNodeMaterials: 0,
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
  customNodeMaterials: /\bnew\s+[A-Z]\w*NodeMaterial\s*\(/g,
} as const;

export function measure(
  frontendRoot: string = FRONTEND_ROOT,
  exemptions: Readonly<Record<string, string>> = LONG_FILE_EXEMPTIONS,
): Metrics {
  assertValidExemptions(exemptions);
  const metrics: Metrics = {
    asAny: 0,
    tsIgnore: 0,
    tsExpectError: 0,
    eslintDisable: 0,
    longFiles: 0,
    viMockReact: 0,
    customNodeMaterials: 0,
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
        if (dir === 'src' && !isBuiltInTestOrScaffoldFile(file)) {
          metrics.customNodeMaterials += countInText(text, PATTERNS.customNodeMaterials);
        }
      }
      if (
        !isLongFileExempt(frontendRoot, file, exemptions) &&
        splitLines(text).length > LONG_FILE_RED_LINES
      ) {
        metrics.longFiles += 1;
      }
    }
  }
  return metrics;
}

export interface LongFileOffender {
  readonly file: string;
  readonly lines: number;
}

export function longFileOffenders(
  frontendRoot: string = FRONTEND_ROOT,
  exemptions: Readonly<Record<string, string>> = LONG_FILE_EXEMPTIONS,
): LongFileOffender[] {
  assertValidExemptions(exemptions);
  const offenders: LongFileOffender[] = [];
  for (const dir of SCANNED_DIRS) {
    const dirPath = path.join(frontendRoot, dir);
    if (!existsSync(dirPath)) {
      continue;
    }
    for (const { file } of scannedFiles(dirPath)) {
      if (isLongFileExempt(frontendRoot, file, exemptions)) {
        continue;
      }
      const lines = splitLines(readFileSync(file, 'utf8')).length;
      if (lines > LONG_FILE_RED_LINES) {
        offenders.push({ file: toPosixRelative(frontendRoot, file), lines });
      }
    }
  }
  return offenders.sort((a, b) => b.lines - a.lines || a.file.localeCompare(b.file));
}

function printLongFileGuidance(offenders: readonly LongFileOffender[]): void {
  console.error('longFiles exceeded 800-line red line:');
  for (const entry of offenders) {
    console.error(`  - ${entry.file}: ${entry.lines} lines (limit ${LONG_FILE_RED_LINES})`);
  }
  console.error(
    [
      'How to respond (do NOT mechanically slice files just to pass):',
      '  1. Do NOT split tightly coupled code into `*-draw.ts` / `*-fx.ts` / `*-helpers.ts`',
      '     siblings exporting dozens of internal symbols.',
      '  2. Diagnose whether an abstraction belongs in another layer, a giant procedural',
      '     function grew unchecked, or exploratory clutter can be distilled simpler.',
      '  3. Extract a new module ONLY when it owns an independent concept with a narrow interface.',
      '  4. For genuinely cohesive, naturally verbose files (data tables, shaders, 3D scene',
      '     assets), register an explicit named `Why` exemption in LONG_FILE_EXEMPTIONS',
      '     inside `frontend/tooling/ratchet.ts` for review.',
    ].join('\n'),
  );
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

export function run(
  argv: string[],
  frontendRoot: string = FRONTEND_ROOT,
  exemptions: Readonly<Record<string, string>> = LONG_FILE_EXEMPTIONS,
): number {
  const baselinePath = path.join(frontendRoot, 'ratchet.json');
  const current = measure(frontendRoot, exemptions);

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

  const baseline = readBaseline(baselinePath);
  const problems = compare(current, baseline);
  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(`- ${problem}`);
    }
    if (current.longFiles > baseline.longFiles) {
      printLongFileGuidance(longFileOffenders(frontendRoot, exemptions));
    }
    return 1;
  }
  console.log('ratchet: ok');
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(run(process.argv.slice(2)));
}
