import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useBoxStore } from '../client/box-store';
import { useInteractionStore } from '../client/interaction-store';
import { useOverlayStore } from '../client/overlay-store';
import type { SimClient } from '../client/sim-client';
import type { ContentDb, ResolvedMap } from '../content/index';
import { HudShell } from './HudShell';
import styles from './HudShell.module.css';
import type { HudContext, HudPanelGroups, HudSlot } from './hud-panels';

function defaultIsHostile(observer: number, faction: number): boolean {
  return faction !== 0 && faction !== observer;
}

// The initial command HUD mixes shortcut keys, clock/stock figures and
// localized labels. Browser text shaping is specific to family, weight and
// size. Let normal layout warm one combination per frame during the dive.
const HUD_TEXT_STYLES = [
  '600 var(--text-xs) var(--font-mono)',
  '400 var(--text-sm) var(--font-mono)',
  '600 var(--text-sm) var(--font-mono)',
  '400 var(--text-md) var(--font-mono)',
  '500 var(--text-sm) var(--font-sans)',
  '500 var(--text-xs) var(--font-sans)',
  '600 var(--text-xs) var(--font-sans)',
  '400 var(--text-base) var(--font-sans)',
];

export function HudTextPrewarm() {
  const { t } = useTranslation();
  const sample = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let index = 0;
    let frame = requestAnimationFrame(step);
    function step() {
      const font = HUD_TEXT_STYLES[index++];
      if (!sample.current || !font) return;
      sample.current.style.font = font;
      if (index < HUD_TEXT_STYLES.length) frame = requestAnimationFrame(step);
    }
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <span ref={sample} aria-hidden="true" className={styles['textSample']}>
      {t('hud.clock_tick', { tick: 0 })}
      {t('hud.mode.command')}
    </span>
  );
}

export function Hud({
  client,
  db,
  map,
  isHostile,
  modeUi,
  panels,
}: {
  client: SimClient;
  db: ContentDb;
  map?: ResolvedMap | null | undefined;
  isHostile?: ((observer: number, faction: number) => boolean) | undefined;
  modeUi?: ReactNode | undefined;
  panels: HudPanelGroups;
}) {
  const primaryMode = useInteractionStore((s) => s.mode);
  const overlayOpen = useOverlayStore((s) => s.stack.length > 0);
  const box = useBoxStore((s) => s.box);

  const ctx = useMemo<HudContext>(
    () => ({
      client,
      db,
      map: map ?? null,
      isHostile: isHostile ?? defaultIsHostile,
    }),
    [client, db, map, isHostile],
  );

  const renderSlot = (slot: HudSlot) =>
    panels[slot].map(({ id, Component }) => <Component key={id} ctx={ctx} />);

  return (
    <>
      <HudShell
        primaryMode={primaryMode}
        receded={overlayOpen}
        topLeft={renderSlot('topLeft')}
        topCenter={renderSlot('topCenter')}
        topRight={renderSlot('topRight')}
        middleLeft={renderSlot('middleLeft')}
        middleRight={renderSlot('middleRight')}
        bottomLeft={renderSlot('bottomLeft')}
        bottomCenter={renderSlot('bottomCenter')}
        bottomRight={renderSlot('bottomRight')}
      />
      {modeUi}
      {box !== null && (
        <div
          className={styles['marqueeBox']}
          style={{
            left: box.x0,
            top: box.y0,
            width: box.x1 - box.x0,
            height: box.y1 - box.y0,
          }}
        />
      )}
    </>
  );
}
