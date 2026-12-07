/**
 * check-styles: no raw colour literals in component stylesheets.
 *
 * Every `src/**\/*.module.css` must reference colours through the
 * semantic custom properties in `src/ui/styles/tokens.css` — hex
 * (#abc/#aabbcc/#aabbccdd), rgb()/rgba(), hsl()/hsla(), and CSS Color 4
 * functions (oklch(), oklab(), hwb(), color()) are rejected there after
 * stripping `/* ... *\/` comments. `tokens.css` itself is the exempt
 * source of truth.
 *
 * Usage: node tooling/check-styles.ts
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SRC_ROOT = path.resolve(import.meta.dirname, '..', 'src');

const LITERAL =
  /#[0-9a-fA-F]{3,8}\b|(?<![-\w])(?:rgb|hsl)a?\s*\(|(?<![-\w])(?:oklch|oklab|hwb|color)\s*\(/i;

export function stripCssComments(source: string): string {
  // Preserve newline positions so reported line numbers match the original file.
  return source.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ''));
}

export function findColorViolations(source: string, relPath: string): string[] {
  const violations: string[] = [];
  const rawLines = source.split('\n');
  stripCssComments(source)
    .split('\n')
    .forEach((line, i) => {
      if (LITERAL.test(line)) {
        violations.push(`${relPath}:${i + 1}: ${(rawLines[i] ?? line).trim()}`);
      }
    });
  return violations;
}

function collectModuleCss(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectModuleCss(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.module.css')) {
      out.push(full);
    }
  }
  return out;
}

export function checkStyles(srcRoot: string = SRC_ROOT): string[] {
  const violations: string[] = [];
  for (const file of collectModuleCss(srcRoot)) {
    const rel = path.relative(srcRoot, file).split(path.sep).join('/');
    violations.push(...findColorViolations(readFileSync(file, 'utf-8'), rel));
  }
  return violations;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const violations = checkStyles(SRC_ROOT);
  if (violations.length > 0) {
    console.error(
      `check-styles FAILED — ${violations.length} colour literal(s) in *.module.css` +
        ` (use the tokens in ui/styles/tokens.css):`,
    );
    for (const v of violations) {
      console.error(`  ${v}`);
    }
    process.exit(1);
  }
  console.log('check-styles OK — no colour literals in *.module.css');
}
