import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RateBadge } from './RateBadge';
import { SegmentedTabs } from './SegmentedTabs';

describe('SegmentedTabs roving tabIndex and surface variants', () => {
  it('sets tabIndex=0 on the active tab and -1 on inactive tabs', () => {
    const html = renderToStaticMarkup(
      <SegmentedTabs
        ariaLabel="modes"
        value="build"
        onChange={() => undefined}
        items={[
          { value: 'command', label: 'Command', kbd: 'F1' },
          { value: 'build', label: 'Build', kbd: 'F2' },
          { value: 'logistics', label: 'Logistics', kbd: 'F3' },
        ]}
      />,
    );
    const tabs = [...html.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map((m) => m[0]);
    expect(tabs).toHaveLength(3);
    expect(tabs[0]).toContain('tabindex="-1"');
    expect(tabs[1]).toContain('tabindex="0"');
    expect(tabs[2]).toContain('tabindex="-1"');
    expect(html).not.toContain('inline');
  });

  it('applies the inline surface modifier when embedded inside an opaque HUD panel', () => {
    const html = renderToStaticMarkup(
      <SegmentedTabs
        surface="inline"
        ariaLabel="speed"
        value="1"
        onChange={() => undefined}
        items={[
          { value: '1', label: '×1' },
          { value: '2', label: '×2' },
        ]}
      />,
    );
    expect(html).toMatch(/role="tablist"[^>]*class="[^"]*inline[^"]*"/);
  });

  it('falls back tabIndex=0 to the first enabled tab when no value matches (e.g. paused speed)', () => {
    const html = renderToStaticMarkup(
      <SegmentedTabs
        ariaLabel="speed"
        value="0"
        onChange={() => undefined}
        items={[
          { value: '1', label: '×1' },
          { value: '2', label: '×2' },
          { value: '4', label: '×4' },
        ]}
      />,
    );
    const tabs = [...html.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map((m) => m[0]);
    expect(tabs).toHaveLength(3);
    expect(tabs[0]).toContain('tabindex="0"');
    expect(tabs[1]).toContain('tabindex="-1"');
    expect(tabs[2]).toContain('tabindex="-1"');
  });
});

describe('RateBadge formatting', () => {
  it('keeps one decimal below 10/s and rounds cleanly at >= 10/s', () => {
    expect(renderToStaticMarkup(<RateBadge milliPerSec={800} suffix="/s" />)).toContain('+0.8/s');
    expect(renderToStaticMarkup(<RateBadge milliPerSec={12500} suffix="/秒" />)).toContain(
      '+13/秒',
    );
    expect(renderToStaticMarkup(<RateBadge milliPerSec={-14200} suffix="/s" />)).toContain('-14/s');
    expect(renderToStaticMarkup(<RateBadge milliPerSec={0} suffix="/s" />)).toContain('0/s');
  });
});
