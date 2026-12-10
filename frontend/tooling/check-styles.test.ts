import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkStyles, findColorViolations, stripCssComments } from './check-styles.ts';

describe('check-styles', () => {
  it('strips single-line and multi-line CSS comments while preserving line numbers', () => {
    const css = [
      '/* #fff rgba(0, 0, 0, 0.5) oklch(0.7 0.1 200) */',
      '.a {',
      '  /* multi-line comment',
      '     background: #123456;',
      '     color: hwb(120 10% 20%); */',
      '  color: var(--text-primary);',
      '  background: oklch(0.65 0.15 240);',
      '}',
    ].join('\n');

    expect(stripCssComments(css).split('\n')).toHaveLength(8);
    expect(findColorViolations(css, 'a.module.css')).toEqual([
      'a.module.css:7: background: oklch(0.65 0.15 240);',
    ]);
  });

  it('flags hex, rgb/rgba, hsl/hsla, and CSS Color 4 functions (oklch/oklab/hwb/color)', () => {
    const css = [
      '.a { color: #abc; }',
      '.b { color: #aabbccdd; }',
      '.c { color: rgb(1 2 3); }',
      '.d { color: rgba(1, 2, 3, 0.5); }',
      '.e { color: hsl(180 50% 50%); }',
      '.f { color: hsla(180, 50%, 50%, 0.5); }',
      '.g { color: oklch(0.7 0.12 180); }',
      '.h { color: oklab(0.7 -0.1 0.1); }',
      '.i { color: hwb(194 0% 0%); }',
      '.j { color: color(display-p3 1 0.5 0); }',
      '.k { color: OKLCH(0.5 0.1 30); }',
    ].join('\n');

    const violations = findColorViolations(css, 'palette.module.css');
    expect(violations).toHaveLength(11);
    expect(violations[0]).toContain('palette.module.css:1:');
    expect(violations[6]).toContain('palette.module.css:7:');
    expect(violations[9]).toContain('palette.module.css:10:');
    expect(violations[10]).toContain('palette.module.css:11:');
  });

  it('allows token custom properties, color-mix() with tokens, and comments mentioning hex', () => {
    const css = [
      '/* Tokens resolve to #0a0f18 in tokens.css */',
      '.panel {',
      '  color: var(--text-primary);',
      '  border-color: var(--hub-hud-border);',
      '  background: color-mix(in srgb, var(--hub-fui-surface) 80%, transparent);',
      '}',
    ].join('\n');

    expect(findColorViolations(css, 'ok.module.css')).toEqual([]);
  });

  it('scans only *.module.css files under the target root directory', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'check-styles-'));
    try {
      mkdirSync(path.join(tmp, 'ui'), { recursive: true });
      writeFileSync(path.join(tmp, 'ui', 'tokens.css'), ':root { --x: #ffffff; }\n');
      writeFileSync(path.join(tmp, 'ui', 'Good.module.css'), '.x { color: var(--x); }\n');
      writeFileSync(
        path.join(tmp, 'ui', 'Bad.module.css'),
        '/* #111 */\n.x { background: oklab(0.6 0.1 -0.1); }\n',
      );
      expect(checkStyles(tmp)).toEqual([
        'ui/Bad.module.css:2: .x { background: oklab(0.6 0.1 -0.1); }',
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('isolates self-backed HUD chips (Kbd, RateBadge) from inherited container text-shadow', () => {
    const kitDir = path.resolve(import.meta.dirname, '..', 'src', 'ui', 'kit');
    const kbdCss = stripCssComments(readFileSync(path.join(kitDir, 'Kbd.module.css'), 'utf-8'));
    const rateCss = stripCssComments(
      readFileSync(path.join(kitDir, 'RateBadge.module.css'), 'utf-8'),
    );
    expect(kbdCss).toMatch(/text-shadow:\s*none\s*;/);
    expect(rateCss).toMatch(/text-shadow:\s*none\s*;/);
  });
});
