// Build menu (ADR 0048 / ADR 0049, bottomCenter): shown only in build
// primary mode (F2). Filters buildable structures by category, supports 1-9
// quick-select hotkeys, wheel-to-horizontal scroll without bleeding canvas zoom,
// custom overflow chevron controls, and stock affordability feedback.
import { useCallback, useEffect, useMemo, useRef, useState, type FunctionComponent } from 'react';
import { useTranslation } from 'react-i18next';
import { useIntentRouter, type IntentDispatch } from '../../../client/intent';
import { useInteractionStore, type SecondaryTool } from '../../../client/interaction-store';
import { primaryKeyForAction, useKeybindingStore } from '../../../client/keybinding-store';
import { useRuntimeStore } from '../../../client/runtime-store';
import type { SnapshotPair } from '../../../client/sim-client';
import { useSnapshotValue } from '../../../client/use-snapshot';
import { formatActionKeys } from '../../../input/keymap';
import { usePausePlanStore } from './pause-plan';
import { localName, type ContentDb } from '../../../content/index';
import {
  FactionModifiersChannel,
  FactionUnlocksChannel,
  MILLI,
  readChannel,
  type FactionModifiersSnapshot,
  type FactionUnlocksSnapshot,
  type Snapshot,
} from '../../../core/index';
import { IconChevronLeft, IconChevronRight } from '../../../ui/icons';
import type { HudPanelProps } from '../../../ui/hud-panels';
import { ActionButton, SegmentedTabs, TacticalPanel, cx } from '../../../ui/kit/index';
import { LogisticsNetworkChannel } from '../../logistics/protocol';
import { BUILD_CATEGORIES } from '../content';
import { STATE_BLUEPRINT, STRUCT_FLAG_REBUILD, StructuresChannel } from '../protocol';
import { useBuildMenuStore } from './build-menu-store';
import {
  computeStructureBuildProfile,
  listBuildMenuStructures,
  type BuildCategoryFilter,
} from './structure-catalog';
import styles from './BuildMenu.module.css';

export type ThumbnailRenderer = (db: ContentDb) => ReadonlyMap<string, string>;

type CategoryFilter = BuildCategoryFilter;

interface BuildMenuSnapshotSlice {
  readonly snapshot: Snapshot | null;
  readonly observer: number;
  readonly modifiers: FactionModifiersSnapshot | null;
  readonly unlocks: FactionUnlocksSnapshot | null;
  readonly modifiersEpoch: number;
  readonly unlocksEpoch: number;
  readonly rebuildCount: number;
  readonly stockSignature: string;
}

export function selectBuildMenuSnapshot(pair: SnapshotPair): BuildMenuSnapshotSlice {
  const snapshot = pair.latest;
  if (snapshot === null) {
    return {
      snapshot: null,
      observer: 0,
      modifiers: null,
      unlocks: null,
      modifiersEpoch: 0,
      unlocksEpoch: 0,
      rebuildCount: 0,
      stockSignature: '',
    };
  }
  const modifiers = readChannel(snapshot, FactionModifiersChannel);
  const unlocks = readChannel(snapshot, FactionUnlocksChannel);
  const structures = readChannel(snapshot, StructuresChannel);
  const network = readChannel(snapshot, LogisticsNetworkChannel);
  const stockSignature =
    network !== null ? network.stock.map((v) => Math.floor(v / MILLI)).join(',') : '';
  let rebuildCount = 0;
  if (structures !== null) {
    for (let i = 0; i < structures.handles.length; i++) {
      if (
        (structures.faction[i] ?? 0) === snapshot.observer &&
        (structures.state[i] ?? 0) === STATE_BLUEPRINT &&
        ((structures.flags?.[i] ?? 0) & STRUCT_FLAG_REBUILD) !== 0
      ) {
        rebuildCount += 1;
      }
    }
  }
  return {
    snapshot,
    observer: snapshot.observer,
    modifiers,
    unlocks,
    modifiersEpoch: modifiers?.epoch ?? 0,
    unlocksEpoch: unlocks?.epoch ?? 0,
    rebuildCount,
    stockSignature,
  };
}

export function sameBuildMenuSnapshot(
  a: BuildMenuSnapshotSlice,
  b: BuildMenuSnapshotSlice,
): boolean {
  return (
    a.observer === b.observer &&
    a.modifiers === b.modifiers &&
    a.unlocks === b.unlocks &&
    a.modifiersEpoch === b.modifiersEpoch &&
    a.unlocksEpoch === b.unlocksEpoch &&
    a.rebuildCount === b.rebuildCount &&
    a.stockSignature === b.stockSignature &&
    (a.snapshot === null) === (b.snapshot === null)
  );
}

// Defers thumbnail offscreen rendering to a macrotask so entering build
// mode paints immediately, and cancels cleanly if the panel leaves build
// mode or unmounts before the timer fires.
export function scheduleBuildMenuThumbnails(
  renderThumbnails: ThumbnailRenderer,
  db: ContentDb,
  onReady: (rendered: ReadonlyMap<string, string>) => void,
): () => void {
  let alive = true;
  const id = setTimeout(() => {
    const rendered = renderThumbnails(db);
    if (alive) {
      onReady(rendered);
    }
  }, 0);
  return () => {
    alive = false;
    clearTimeout(id);
  };
}

export interface BuildMenuViewProps {
  readonly db: ContentDb;
  readonly category: CategoryFilter;
  readonly onCategoryChange: (next: CategoryFilter) => void;
  readonly onHoverChange?: ((kindId: string | null) => void) | undefined;
  readonly tool: SecondaryTool;
  readonly thumbs: ReadonlyMap<string, string> | null;
  readonly dispatch: IntentDispatch;
  readonly snapshot?: Snapshot | null;
}

const SCROLL_STEP_PX = 220;

export function BuildMenuView({
  db,
  category,
  onCategoryChange,
  onHoverChange,
  tool,
  thumbs,
  dispatch,
  snapshot = null,
}: BuildMenuViewProps) {
  const { t } = useTranslation();
  const gridRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const selectedKindId = tool.kind === 'place' ? tool.structureKindId : null;

  const categoryTabs = useMemo(
    (): { value: CategoryFilter; label: string }[] => [
      { value: 'all', label: t('build.category.all') },
      ...BUILD_CATEGORIES.map((c) => ({
        value: c,
        label: t(`build.category.${c}`),
      })),
    ],
    [t],
  );

  const paused = useRuntimeStore((s) => s.stats?.paused === true);
  const resolvedBindings = useKeybindingStore((s) => s.resolved);
  const demolishKey = primaryKeyForAction(resolvedBindings, 'build.demolish');
  const demolishKeys = formatActionKeys(resolvedBindings, 'build.demolish');
  const demolishHint = t('build.demolish_hint', { keys: demolishKeys });
  const pauseCancels = usePausePlanStore((s) => s.cancels);
  const pauseActivates = usePausePlanStore((s) => s.activates);
  const observer = snapshot?.observer ?? 0;
  const buildables = useMemo(
    () => listBuildMenuStructures(db, snapshot, category),
    [db, snapshot, category],
  );

  const syncScrollOverflow = useCallback(() => {
    const el = gridRef.current;
    if (el === null) {
      return;
    }
    const maxScroll = el.scrollWidth - el.clientWidth;
    setCanScrollLeft(el.scrollLeft > 2);
    setCanScrollRight(maxScroll > 2 && el.scrollLeft < maxScroll - 2);
  }, []);

  useEffect(() => {
    const el = gridRef.current;
    if (el === null) {
      return;
    }
    el.scrollLeft = 0;
    syncScrollOverflow();
  }, [category, buildables.length, syncScrollOverflow]);

  useEffect(() => {
    if (selectedKindId === null) {
      return;
    }
    const activeCard = cardRefs.current.get(selectedKindId);
    if (activeCard !== undefined && typeof activeCard.scrollIntoView === 'function') {
      activeCard.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      syncScrollOverflow();
    }
  }, [selectedKindId, category, syncScrollOverflow]);

  useEffect(() => {
    const el = gridRef.current;
    if (el === null) {
      return;
    }
    syncScrollOverflow();
    const onWheel = (event: WheelEvent): void => {
      if (el.scrollWidth <= el.clientWidth + 1) {
        return;
      }
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (delta === 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      el.scrollLeft += delta;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('scroll', syncScrollOverflow, { passive: true });
    const ro =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncScrollOverflow) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('scroll', syncScrollOverflow);
      ro?.disconnect();
    };
  }, [syncScrollOverflow]);

  const demolishing = tool.kind === 'demolish';
  let rebuildCount = 0;
  const structures = readChannel(snapshot, StructuresChannel);
  if (structures !== null) {
    const skip = paused ? new Set([...pauseCancels, ...pauseActivates]) : null;
    for (let i = 0; i < structures.handles.length; i++) {
      const h = structures.handles[i] ?? 0;
      if (
        (structures.faction[i] ?? 0) === observer &&
        (structures.state[i] ?? 0) === STATE_BLUEPRINT &&
        ((structures.flags?.[i] ?? 0) & STRUCT_FLAG_REBUILD) !== 0 &&
        (skip === null || !skip.has(h))
      ) {
        rebuildCount += 1;
      }
    }
  }

  return (
    <TacticalPanel tone="mode" variant="frameless" compact className={styles['panel']}>
      <div className={styles['toolbar']}>
        <SegmentedTabs<CategoryFilter>
          size="sm"
          items={categoryTabs}
          value={category}
          onChange={onCategoryChange}
          ariaLabel={t('hud.mode.build')}
        />
        {rebuildCount > 0 && (
          <ActionButton
            size="sm"
            variant="primary"
            onClick={() => {
              dispatch({ kind: 'build.rebuild_all' });
            }}
          >
            {t('build.rebuild_all', { count: rebuildCount })}
          </ActionButton>
        )}
        <ActionButton
          size="sm"
          kbd={demolishKey}
          variant={demolishing ? 'danger' : 'default'}
          aria-pressed={demolishing}
          title={demolishHint}
          onClick={() => {
            dispatch({ kind: 'demolish.press' });
          }}
        >
          {t('build.demolish_btn')}
        </ActionButton>
      </div>
      <div
        className={cx(
          styles['gridShell'],
          (canScrollLeft || canScrollRight) && styles['gridShellScrollable'],
        )}
      >
        {canScrollLeft && (
          <button
            type="button"
            className={cx(styles['scrollBtn'], styles['scrollBtnLeft'])}
            aria-label={t('build.scroll_left')}
            onClick={() => {
              gridRef.current?.scrollBy({ left: -SCROLL_STEP_PX, behavior: 'smooth' });
            }}
          >
            <IconChevronLeft size={13} />
          </button>
        )}
        <div ref={gridRef} className={styles['grid']}>
          {buildables.map((kind, idx) => {
            const name = localName(kind.id);
            const build = kind.build;
            if (build === undefined) {
              return null;
            }
            const profile = computeStructureBuildProfile(db, snapshot, observer, kind);
            const cost = profile.costs
              .map(
                (c) => `${c.formatted} ${t(`cargo.${c.cargoKey}`, { defaultValue: c.cargoKey })}`,
              )
              .join(' · ');
            const timeText =
              profile.buildSecondsText === null
                ? '—'
                : t('build.time_sec', { s: profile.buildSecondsText });
            const selected = tool.kind === 'place' && tool.structureKindId === kind.id;
            const slotNumber = idx < 9 ? idx + 1 : null;
            return (
              <button
                key={kind.id}
                ref={(el) => {
                  if (el !== null) {
                    cardRefs.current.set(kind.id, el);
                  } else {
                    cardRefs.current.delete(kind.id);
                  }
                }}
                type="button"
                title={cost}
                aria-pressed={selected}
                onMouseEnter={() => {
                  onHoverChange?.(kind.id);
                }}
                onMouseLeave={() => {
                  onHoverChange?.(null);
                }}
                onFocus={() => {
                  onHoverChange?.(kind.id);
                }}
                onBlur={() => {
                  onHoverChange?.(null);
                }}
                onClick={() => {
                  dispatch(
                    selected ? { kind: 'tool.exit' } : { kind: 'build.select', kindId: kind.id },
                  );
                }}
                className={cx(
                  styles['card'],
                  selected && styles['cardActive'],
                  !profile.allAffordable && styles['cardUnaffordable'],
                )}
              >
                {slotNumber !== null && (
                  <span
                    className={cx(styles['slotKey'], selected && styles['slotKeyActive'])}
                    aria-hidden="true"
                  >
                    {slotNumber}
                  </span>
                )}
                {thumbs?.get(kind.id) !== undefined && (
                  <img className={styles['thumb']} src={thumbs.get(kind.id)} alt="" />
                )}
                <div className={styles['cardHeader']}>
                  <span className={styles['name']}>
                    {t(`structure.${name}`, { defaultValue: name })}
                  </span>
                  <span className={styles['footprint']}>
                    {t('build.footprint', { w: kind.footprint.w, h: kind.footprint.h })}
                  </span>
                </div>
                <div className={styles['meta']}>
                  <span
                    className={cx(styles['cost'], !profile.allAffordable && styles['costShort'])}
                  >
                    {cost}
                  </span>
                  <span className={styles['time']}>{timeText}</span>
                </div>
              </button>
            );
          })}
        </div>
        {canScrollRight && (
          <button
            type="button"
            className={cx(styles['scrollBtn'], styles['scrollBtnRight'])}
            aria-label={t('build.scroll_right')}
            onClick={() => {
              gridRef.current?.scrollBy({ left: SCROLL_STEP_PX, behavior: 'smooth' });
            }}
          >
            <IconChevronRight size={13} />
          </button>
        )}
      </div>
    </TacticalPanel>
  );
}

function BuildMenuConnected({
  ctx,
  thumbs,
}: {
  readonly ctx: HudPanelProps['ctx'];
  readonly thumbs: ReadonlyMap<string, string> | null;
}) {
  const { db, client } = ctx;
  const router = useIntentRouter();
  const tool = useInteractionStore((s) => s.tool);
  const category = useBuildMenuStore((s) => s.category);
  const { snapshot } = useSnapshotValue(
    client,
    selectBuildMenuSnapshot,
    sameBuildMenuSnapshot,
    100,
  );

  return (
    <BuildMenuView
      db={db}
      category={category}
      onCategoryChange={(next) => {
        useBuildMenuStore.getState().setCategory(next);
      }}
      onHoverChange={(id) => {
        useBuildMenuStore.getState().setHoveredKindId(id);
      }}
      tool={tool}
      thumbs={thumbs}
      dispatch={router.dispatch}
      snapshot={snapshot}
    />
  );
}

export function createBuildMenuPanel(
  renderThumbnails?: ThumbnailRenderer,
): FunctionComponent<HudPanelProps> {
  return function BuildMenu({ ctx }: HudPanelProps) {
    const { db } = ctx;
    const mode = useInteractionStore((s) => s.mode);

    // Structure thumbnails render lazily on first entry into build mode
    // via the injected renderer (wired in app/hud-panels.tsx); ui/ never
    // imports render/ or three.
    const [thumbsState, setThumbsState] = useState<{
      db: ContentDb;
      map: ReadonlyMap<string, string>;
    } | null>(null);
    const thumbs = thumbsState?.db === db ? thumbsState.map : null;

    useEffect(() => {
      if (mode !== 'build' || renderThumbnails === undefined || thumbs !== null) {
        return;
      }
      return scheduleBuildMenuThumbnails(renderThumbnails, db, (rendered) => {
        setThumbsState({ db, map: rendered });
      });
    }, [mode, db, thumbs]);

    if (mode !== 'build') {
      return null;
    }

    return <BuildMenuConnected ctx={ctx} thumbs={thumbs} />;
  };
}
