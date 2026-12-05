// Shell HUD panels (ADR 0062 step 2): shell-owned panels split into
// small components declared as HudPanelDefs; feature panels live under
// features/*/ui. In-slot `order` values reproduce the pre-registry DOM
// order exactly.
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useInteractionStore, type PrimaryMode } from '../client/interaction-store';
import { useIntentRouter } from '../client/intent';
import {
  primaryKeyForAction,
  useActionPrimaryKey,
  useKeybindingStore,
} from '../client/keybinding-store';
import { useRuntimeStore } from '../client/runtime-store';
import { useSelectionStore } from '../client/selection-store';
import type { SimClient } from '../client/sim-client';
import { subscribeSnapshotClock } from '../client/use-snapshot';
import { localName } from '../content/index';
import { COMMAND_REJECTED } from '../core/index';
import { formatActionKeys } from '../input/keymap';
import { GaugePill } from './GaugePill';
import styles from './HudShell.module.css';
import panelStyles from './shell-panels.module.css';
import type { HudPanelDef, HudPanelProps } from './hud-panels';
import { KeyGuideRail } from './KeyGuideRail';
import { RightRail } from './RightRail';
import { ActionButton, cx, SegmentedTabs, TacticalPanel, ToastStack } from './kit/index';
import { useToastStore } from './toast-store';

const PRIMARY_MODES: readonly { mode: PrimaryMode; actionId: string }[] = [
  { mode: 'command', actionId: 'global.mode_command' },
  { mode: 'build', actionId: 'global.mode_build' },
  { mode: 'logistics', actionId: 'global.mode_logistics' },
];

function ModeTabs() {
  const { t } = useTranslation();
  const router = useIntentRouter();
  const primaryMode = useInteractionStore((s) => s.mode);
  const kCmd = useActionPrimaryKey('global.mode_command');
  const kBld = useActionPrimaryKey('global.mode_build');
  const kLog = useActionPrimaryKey('global.mode_logistics');
  const keyLabels = { command: kCmd, build: kBld, logistics: kLog } as const;
  return (
    <TacticalPanel tone="mode" variant="frameless" compact>
      <SegmentedTabs
        size="sm"
        className={panelStyles['modeTabs']}
        ariaLabel={t('hud.mode_switcher')}
        value={primaryMode}
        items={PRIMARY_MODES.map(({ mode }) => ({
          value: mode,
          label: t(`hud.mode.${mode}`),
          kbd: keyLabels[mode],
        }))}
        onChange={(mode) => {
          router.dispatch({ kind: 'mode.select', mode });
        }}
      />
    </TacticalPanel>
  );
}

// Subscribes to the coalesced 100 ms snapshot clock and resets its cursor
// whenever client.restart() clears latest to null, forwarding each
// COMMAND_REJECTED event's reason to onRejected.
export function installRejectedToastDrain(
  client: SimClient,
  onRejected: (reason: string) => void,
  cursorRef?: { current: number },
): () => void {
  const ref = cursorRef ?? { current: 0 };
  const unsubRestart = client.subscribe(() => {
    if (client.snapshots().latest === null) {
      ref.current = 0;
    }
  });
  const drain = (): void => {
    const first = client.eventsSince(ref.current);
    const delivered = first.cursor < ref.current ? client.eventsSince(0) : first;
    ref.current = delivered.cursor;
    for (const event of delivered.events) {
      if (event.type === COMMAND_REJECTED.type) {
        const reason = (event.payload as { reason?: string }).reason ?? 'unknown';
        onRejected(reason);
      }
    }
  };
  drain();
  const unsubClock = subscribeSnapshotClock(client, 100, drain);
  return () => {
    unsubClock();
    unsubRestart();
  };
}

// Polls the client event log on the coalesced 100 ms snapshot clock and
// turns COMMAND_REJECTED events into danger toasts.
function ToastsPanel({ ctx }: HudPanelProps) {
  const { t } = useTranslation();
  const router = useIntentRouter();
  const workerError = useRuntimeStore((s) => s.error);
  const items = useToastStore((s) => s.items);
  const tRef = useRef(t);
  const cursorRef = useRef(0);
  const lastClientRef = useRef<SimClient | null>(null);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    if (lastClientRef.current !== ctx.client) {
      lastClientRef.current = ctx.client;
      cursorRef.current = 0;
    }
    return installRejectedToastDrain(
      ctx.client,
      (reason) => {
        const translate = tRef.current;
        useToastStore.getState().push(
          'danger',
          translate('hud.rejected', {
            reason: translate(`reason.${reason}`, {
              defaultValue: translate('hud.reject_reason.other'),
            }),
          }),
        );
      },
      cursorRef,
    );
  }, [ctx.client]);

  return (
    <ToastStack
      workerError={workerError}
      errorPrefix={t('dev.error')}
      items={items}
      restartLabel={t('end.restart')}
      onRestart={() => {
        router.dispatch({ kind: 'runtime.restart' });
      }}
    />
  );
}

function GaugePanel() {
  return <GaugePill />;
}

// Demolish confirmation (danger) or the active secondary-tool banner
// (mode): mutually exclusive, matching the pre-registry JSX.
function ToolBannerPanel({ ctx }: HudPanelProps) {
  const { t } = useTranslation();
  const router = useIntentRouter();
  const tool = useInteractionStore((s) => s.tool);
  const demolishConfirm = useInteractionStore((s) => s.demolishConfirm);
  const demolishHover = useInteractionStore((s) => s.demolishHover);
  const resolvedBindings = useKeybindingStore((s) => s.resolved);
  const escKey = primaryKeyForAction(resolvedBindings, 'global.escape');
  const roadConfirmKeys = formatActionKeys(resolvedBindings, 'logistics.road_confirm');
  const demolishKeys = formatActionKeys(resolvedBindings, 'build.demolish');

  const toolBanner: {
    readonly title: string;
    readonly hint: string;
    readonly danger: boolean;
  } | null = (() => {
    switch (tool.kind) {
      case 'place': {
        const name = localName(tool.structureKindId);
        return {
          title: t('hud.tool.place', {
            name: t(`structure.${name}`, { defaultValue: name }),
          }),
          hint: t('hud.tool.place_hint'),
          danger: false,
        };
      }
      case 'demolish': {
        let hint = t('hud.tool.demolish_hint');
        if (demolishHover !== null) {
          const refundText = demolishHover.refunds
            .map((r) => {
              const cargo = ctx.db.cargos.byIndex(r.cargo);
              const cname = cargo !== undefined ? localName(cargo.id) : String(r.cargo);
              const label = t(`cargo.${cname}`, { defaultValue: cname });
              return `${Math.floor(r.milli / 1000)} ${label}`;
            })
            .filter((part) => !part.startsWith('0 '))
            .join(', ');
          hint =
            refundText.length > 0
              ? t('hud.tool.demolish_hover_refund', { refunds: refundText })
              : t('hud.tool.demolish_hover_cancel');
        }
        return {
          title: t('hud.tool.demolish'),
          hint,
          danger: true,
        };
      }
      case 'road':
        return {
          title: t('hud.tool.road'),
          hint: t('hud.tool.road_hint', { confirm: roadConfirmKeys }),
          danger: false,
        };
      case 'none':
        return null;
    }
  })();

  if (demolishConfirm !== null) {
    const demolishConfirmPrompt = t('hud.demolish_confirm_prompt', {
      count: demolishConfirm.targets.length,
      keys: demolishKeys,
    });
    return (
      <TacticalPanel tone="danger" variant="capsule">
        <div className={styles['bannerRow']}>
          <span className={styles['bannerTextDanger']}>{demolishConfirmPrompt}</span>
          <ActionButton
            size="sm"
            variant="danger"
            onClick={() => {
              router.dispatch({ kind: 'demolish.confirm' });
            }}
          >
            {t('hud.demolish_confirm_btn')}
          </ActionButton>
          <ActionButton
            size="sm"
            variant="ghost"
            onClick={() => {
              useInteractionStore.getState().clearDemolishConfirm();
            }}
          >
            {t('hud.demolish_cancel_btn')}
          </ActionButton>
        </div>
      </TacticalPanel>
    );
  }
  if (toolBanner === null) {
    return null;
  }
  return (
    <TacticalPanel
      tone={toolBanner.danger ? 'danger' : 'mode'}
      variant="capsule"
      className={cx(styles['toolBannerPanel'], !toolBanner.danger && styles['toolBannerAccent'])}
      bodyClassName={styles['toolBannerBody']}
    >
      <div className={styles['toolBannerRow']}>
        <span className={styles['toolBadge']}>
          <span
            className={cx(styles['toolDot'], toolBanner.danger && styles['toolDotDanger'])}
            aria-hidden="true"
          />
          <span className={styles['toolTitle']}>{toolBanner.title}</span>
        </span>
        <span className={styles['toolSep']} aria-hidden="true" />
        <span className={styles['toolHint']}>{toolBanner.hint}</span>
        <ActionButton
          size="sm"
          variant="ghost"
          kbd={escKey}
          onClick={() => {
            router.dispatch({ kind: 'tool.exit' });
          }}
        >
          {t('hud.tool.exit')}
        </ActionButton>
      </div>
    </TacticalPanel>
  );
}

function GhostWarnPanel() {
  const { t } = useTranslation();
  const tool = useInteractionStore((s) => s.tool);
  const ghost = useInteractionStore((s) => s.ghost);
  if (tool.kind !== 'place' || ghost === null || ghost.code === 'ok') {
    return null;
  }
  return (
    <TacticalPanel tone="warn" variant="capsule">
      <span className={styles['bannerTextWarn']}>
        {t(`reason.${ghost.code}`, { defaultValue: ghost.code })}
      </span>
    </TacticalPanel>
  );
}

function SelectionBadgePanel() {
  const { t } = useTranslation();
  const selected = useSelectionStore((s) => s.selected);
  return (
    <TacticalPanel tone="mode" variant="capsule">
      <span className={styles['selectionBadge']}>
        {t('hud.selected', { count: selected.size })}
      </span>
    </TacticalPanel>
  );
}

function KeyGuidePanel() {
  return <KeyGuideRail />;
}

function RightRailPanel() {
  return <RightRail />;
}

export const SHELL_HUD_PANELS: readonly HudPanelDef[] = [
  { id: 'shell.modeTabs', slot: 'topLeft', order: 10, Component: ModeTabs },
  { id: 'shell.toasts', slot: 'topLeft', order: 30, Component: ToastsPanel },
  { id: 'shell.gauge', slot: 'topCenter', order: 10, Component: GaugePanel },
  { id: 'shell.toolBanner', slot: 'topCenter', order: 30, Component: ToolBannerPanel },
  { id: 'shell.ghostWarn', slot: 'topCenter', order: 40, Component: GhostWarnPanel },
  { id: 'shell.selectionBadge', slot: 'bottomLeft', order: 20, Component: SelectionBadgePanel },
  { id: 'shell.keyGuideRail', slot: 'middleLeft', order: 10, Component: KeyGuidePanel },
  { id: 'shell.rightRail', slot: 'middleRight', order: 10, Component: RightRailPanel },
];
