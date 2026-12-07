// Floating diegetic station interact prompt ribbon shown when approaching a bridge station.
import { useTranslation } from 'react-i18next';
import type { HubStationId } from '../../client/hub-stage-store';
import styles from './StationInteractPrompt.module.css';

const INTERACT_KEYS = {
  'war-table': ['hub.interact.code_war_table', 'hub.interact.action_war_table'],
  contracts: ['hub.interact.code_contracts', 'hub.interact.action_contracts'],
  foundry: ['hub.interact.code_foundry', 'hub.interact.action_foundry'],
  academy: ['hub.interact.code_academy', 'hub.interact.action_academy'],
  wardrobe: ['hub.interact.code_wardrobe', 'hub.interact.action_wardrobe'],
} as const satisfies Readonly<Record<HubStationId, readonly [string, string]>>;

function StationInteractIcon({ station }: { readonly station: HubStationId }) {
  if (station === 'war-table') {
    return (
      <svg viewBox="0 0 18 18" className={styles['interactIcon']} aria-hidden="true">
        <circle cx="9" cy="9" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <ellipse
          cx="9"
          cy="9"
          rx="7.5"
          ry="3.2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          transform="rotate(-24 9 9)"
        />
        <circle cx="14.5" cy="6.2" r="1.3" fill="currentColor" />
      </svg>
    );
  }
  if (station === 'contracts') {
    return (
      <svg viewBox="0 0 18 18" className={styles['interactIcon']} aria-hidden="true">
        <path d="M4 2.5h7.5L14 5v10.5H4V2.5z" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M6.5 8h5M6.5 11h5M6.5 13.5h3" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    );
  }
  if (station === 'foundry') {
    return (
      <svg viewBox="0 0 18 18" className={styles['interactIcon']} aria-hidden="true">
        <polygon
          points="9,2 15,5.5 15,12.5 9,16 3,12.5 3,5.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
        />
        <circle cx="9" cy="9" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    );
  }
  if (station === 'academy') {
    return (
      <svg viewBox="0 0 18 18" className={styles['interactIcon']} aria-hidden="true">
        <path
          d="M9 2.2l6 2.6v4.4c0 3.4-2.5 5.6-6 6.6-3.5-1-6-3.2-6-6.6V4.8l6-2.6z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
        />
        <path d="M9 6v5M6.8 8.5h4.4" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 18 18" className={styles['interactIcon']} aria-hidden="true">
      <circle cx="9" cy="5.5" r="2.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M4 15.5c.6-2.8 2.4-4.2 5-4.2s4.4 1.4 5 4.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
      />
    </svg>
  );
}

export function StationInteractPrompt({
  station,
  onActivate,
}: {
  readonly station: HubStationId;
  readonly onActivate: (station: HubStationId) => void;
}) {
  const { t } = useTranslation();
  const [codeKey, actionKey] = INTERACT_KEYS[station];

  return (
    <button
      type="button"
      data-testid="hub-interact-prompt"
      className={styles['interactPrompt']}
      onClick={() => {
        onActivate(station);
      }}
    >
      <span className={styles['interactKeyWrap']} aria-hidden="true">
        <span className={styles['interactKeyHalo']} />
        <span className={styles['interactKeyDiamond']}>
          <span className={styles['interactKeyGlyph']}>{t('hub.interact.key_glyph')}</span>
        </span>
      </span>
      <span className={styles['interactRibbon']}>
        <span className={styles['interactBar']} aria-hidden="true" />
        <StationInteractIcon station={station} />
        <span className={styles['interactTextCol']}>
          <span className={styles['interactCode']} aria-hidden="true">
            {t(codeKey)}
          </span>
          <span className={styles['interactLabel']}>{t(actionKey)}</span>
        </span>
        <svg viewBox="0 0 16 14" className={styles['interactChevrons']} aria-hidden="true">
          <path
            d="M2 2l4.5 5L2 12M8.5 2L13 7l-4.5 5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    </button>
  );
}
