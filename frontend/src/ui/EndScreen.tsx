// Match end overlay (M4 / ARCH-05): once MatchSummaryChannel reports `ended`,
// registers a non-dismissible `'end-screen'` overlay (receding + making HudShell
// inert), traps Tab focus inside the frosted debrief dialog, and shows
// observer-relative outcome, duration, summary counters, and settlement CTA.
import { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { formatClock, matchOutcome } from '../client/match-info';
import { isOverlayTopMost, overlayZIndex, useOverlayStore } from '../client/overlay-store';
import type { SimClient, SnapshotPair } from '../client/sim-client';
import { useSnapshotValue } from '../client/use-snapshot';
import { readChannel } from '../core/index';
import { MatchSummaryChannel, type MatchSummary } from '../protocol/index';
import type { EndSettlementSummary } from './hub/index';
import { ActionButton, TacticalPanel, cx } from './kit/index';
import { useModalFocusTrap } from './use-modal-focus-trap';
import styles from './EndScreen.module.css';

interface EndSlice {
  readonly summary: MatchSummary | null;
  readonly observer: number;
}

function sameEndSlice(a: EndSlice, b: EndSlice): boolean {
  return (
    a.observer === b.observer &&
    a.summary?.ended === b.summary?.ended &&
    a.summary?.winner === b.summary?.winner &&
    a.summary?.tick === b.summary?.tick &&
    a.summary?.factions.length === b.summary?.factions.length
  );
}

export function EndScreen({
  client,
  onRestart,
  onExitToHub,
  settlementSummary,
  hasPendingOffer,
}: {
  client: SimClient;
  onRestart: () => void;
  onExitToHub?: (() => void) | undefined;
  settlementSummary?: EndSettlementSummary | null | undefined;
  hasPendingOffer?: boolean | undefined;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);
  const stack = useOverlayStore((s) => s.stack);

  const selectEnd = useCallback((pair: SnapshotPair): EndSlice => {
    const latest = pair.latest;
    const summary = readChannel(latest, MatchSummaryChannel);
    if (summary === null || !summary.ended) {
      return { summary: null, observer: -1 };
    }
    return { summary, observer: latest?.observer ?? -1 };
  }, []);

  const end = useSnapshotValue(client, selectEnd, sameEndSlice, 250);
  const outcome = matchOutcome(
    end.summary !== null ? { ended: end.summary.ended ? 1 : 0, winner: end.summary.winner } : null,
    end.observer,
  );
  const ended = end.summary !== null && outcome !== null;

  useEffect(() => {
    const store = useOverlayStore.getState();
    if (ended) {
      if (!store.stack.some((entry) => entry.id === 'end-screen')) {
        store.openEndScreen();
      }
    } else if (store.stack.some((entry) => entry.id === 'end-screen')) {
      store.closeEndScreen();
    }
  }, [ended]);

  useEffect(() => {
    return () => {
      const store = useOverlayStore.getState();
      if (store.stack.some((entry) => entry.id === 'end-screen')) {
        store.closeEndScreen();
      }
    };
  }, []);

  const inStack = stack.some((entry) => entry.id === 'end-screen');
  const isTopMost = inStack ? isOverlayTopMost(stack, 'end-screen') : stack.length === 0;
  const zIndex = overlayZIndex(stack, 'end-screen');

  useModalFocusTrap({
    containerRef: dialogRef,
    active: ended,
    isTopMost,
  });

  if (end.summary === null || outcome === null) {
    return null;
  }

  const playerSummary = end.summary.factions.find((f) => f.faction === end.observer) ?? null;
  const enemyWaves = end.summary.factions
    .filter((f) => f.faction !== end.observer)
    .reduce((sum, f) => sum + f.wavesLaunched, 0);
  const stockEntries = Object.entries(playerSummary?.stock ?? {}).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );

  const showSettlement =
    settlementSummary !== undefined &&
    settlementSummary !== null &&
    (settlementSummary.rewardCredits > 0 ||
      (settlementSummary.rewardResearch ?? 0) > 0 ||
      (settlementSummary.rewardPractice ?? 0) > 0 ||
      (settlementSummary.kpiResults?.length ?? 0) > 0 ||
      settlementSummary.offerGenerated ||
      settlementSummary.campaignCompleted);
  const mustClaimOffer =
    onExitToHub !== undefined &&
    (settlementSummary?.offerGenerated === true || hasPendingOffer === true);
  const panelTone = outcome === 'defeat' ? 'danger' : outcome === 'draw' ? 'warn' : 'mode';

  return (
    <div
      ref={dialogRef}
      className={styles['backdrop']}
      role="dialog"
      aria-modal="true"
      aria-label={t(`end.${outcome}`)}
      data-overlay-id="end-screen"
      style={{ zIndex }}
      inert={!isTopMost || undefined}
    >
      <TacticalPanel
        tone={panelTone}
        className={cx(styles['card'], styles[`outcome-${outcome}`])}
        bodyClassName={styles['body']}
      >
        <div className={styles['hero']}>
          <div className={styles['outcomeTitle']}>{t(`end.${outcome}`)}</div>
          <div className={styles['duration']}>
            {t('end.duration', { time: formatClock(end.summary.tick) })}
          </div>
        </div>

        <div className={styles['statsGrid']}>
          <div className={styles['statCell']}>
            {t('end.units', { count: playerSummary?.unitsAlive ?? 0 })}
          </div>
          <div className={styles['statCell']}>
            {t('end.structures', { count: playerSummary?.structuresAlive ?? 0 })}
          </div>
          <div className={styles['statCell']}>{t('end.waves', { count: enemyWaves })}</div>
          {(playerSummary?.capturesCompleted ?? 0) > 0 && (
            <div className={styles['statCell']}>
              {t('end.captures', { count: playerSummary?.capturesCompleted ?? 0 })}
            </div>
          )}
          {(playerSummary?.constructionsCompleted ?? 0) > 0 && (
            <div className={styles['statCell']}>
              {t('end.constructions', { count: playerSummary?.constructionsCompleted ?? 0 })}
            </div>
          )}
          {(playerSummary?.roadSegmentsCompleted ?? 0) > 0 && (
            <div className={styles['statCell']}>
              {t('end.roads', { count: playerSummary?.roadSegmentsCompleted ?? 0 })}
            </div>
          )}
          {stockEntries.map(([cargoName, count]) => (
            <div key={cargoName} className={styles['statCell']}>
              {t(`end.stock.${cargoName}`, {
                count,
                defaultValue: `${cargoName}: ${count}`,
              })}
            </div>
          ))}
        </div>

        {showSettlement && (
          <div className={styles['settlementStrip']} data-testid="end-settlement-summary">
            {settlementSummary.rewardCredits > 0 && (
              <span className={styles['settlementTag']}>
                {t('end.settlement_credits', { credits: settlementSummary.rewardCredits })}
              </span>
            )}
            {(settlementSummary.rewardResearch ?? 0) > 0 && (
              <span className={styles['settlementTag']} data-testid="end-settlement-research">
                {t('end.settlement_research', { count: settlementSummary.rewardResearch ?? 0 })}
              </span>
            )}
            {(settlementSummary.rewardPractice ?? 0) > 0 && (
              <span className={styles['settlementTag']} data-testid="end-settlement-practice">
                {t('end.settlement_practice', { count: settlementSummary.rewardPractice ?? 0 })}
              </span>
            )}
            {settlementSummary.offerGenerated && (
              <span className={styles['settlementAccent']}>{t('end.settlement_offer')}</span>
            )}
            {settlementSummary.campaignCompleted && (
              <span className={styles['settlementAccent']}>{t('end.settlement_project_done')}</span>
            )}
          </div>
        )}

        {(settlementSummary?.kpiResults?.length ?? 0) > 0 && (
          <div className={styles['kpiList']} data-testid="end-kpi-list">
            <div className={styles['kpiHeading']}>{t('end.kpi_heading')}</div>
            {settlementSummary?.kpiResults?.map((kpi) => (
              <div
                key={kpi.kpiId}
                className={cx(styles['kpiRow'], kpi.met ? styles['kpiMet'] : styles['kpiMissed'])}
              >
                <div>
                  <div className={styles['kpiTitle']}>
                    {t(kpi.titleKey, { defaultValue: kpi.titleKey })}
                  </div>
                  <div className={styles['duration']}>
                    {t(kpi.descKey, { threshold: kpi.threshold, defaultValue: kpi.descKey })}
                  </div>
                </div>
                <div>
                  <div className={styles['kpiStatus']}>
                    {kpi.met ? t('end.kpi_met') : t('end.kpi_missed')}
                  </div>
                  <div className={styles['duration']}>
                    {t('end.kpi_ratio', { actual: kpi.actual, threshold: kpi.threshold })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className={styles['actions']}>
          {onExitToHub !== undefined && (
            <ActionButton
              variant={mustClaimOffer ? 'primary' : 'default'}
              size="md"
              onClick={onExitToHub}
              className={styles['hubBtn']}
            >
              {t(mustClaimOffer ? 'end.return_to_claim_offer' : 'end.return_to_hub')}
            </ActionButton>
          )}
          {!mustClaimOffer && (
            <ActionButton
              variant="primary"
              size="md"
              onClick={onRestart}
              className={styles['restartBtn']}
            >
              {t('end.restart')}
            </ActionButton>
          )}
        </div>
      </TacticalPanel>
    </div>
  );
}
