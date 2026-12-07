// War Table Focus HUD (Plan A: Left Mission Tree · Center 3D War Table ·
// Right Two-Level Loadout Slots · Bottom Fixed-Cardinality Action Bar).
// Briefings/KPIs/logistics live strictly on the 3D curved holo-screens.
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOverlayStore } from '../../client/overlay-store';
import {
  subscribeWarTableScreenAnchors,
  useWarTableStore,
  type WarTableLayer,
  type WarTablePlanetIntel,
  type WarTablePoiIntel,
} from '../../client/war-table-store';
import type { ContentId } from '../../core/index';
import { cx } from '../kit/index';
import styles from './WarTableFocusHud.module.css';
import { WarTableLoadoutWing } from './WarTableLoadoutWing';
import { WarTableMissionTree } from './WarTableMissionTree';
import type { HubDoctrineGroupView, HubPackView, HubProjectView, HubSectorView } from './types';

export interface WarTableFocusHudProps {
  readonly activeProject: HubProjectView | null;
  readonly sectors: readonly HubSectorView[];
  readonly selectedSector: HubSectorView | null;
  readonly activeDirectives: readonly HubPackView[];
  readonly doctrineGroups: readonly HubDoctrineGroupView[];
  readonly isReadOnly: boolean;
  readonly hasPendingOffer: boolean;
  readonly onExitFocus: () => void;
  readonly onSelectSector: (scenarioId: ContentId) => void;
  readonly onSelectProjectById?: ((projectId: ContentId) => void) | undefined;
  readonly onEquipDoctrine: (doctrineId: ContentId) => void;
  readonly onOpenContracts: () => void;
  readonly onDeploy: (scenarioId: ContentId) => void;
}

const HOLO_LAYERS: readonly (readonly [WarTableLayer, string])[] = [
  ['composite', 'hub.wartable.layer_composite'],
  ['elevation', 'hub.wartable.layer_elevation'],
  ['threat', 'hub.wartable.layer_threat'],
  ['resources', 'hub.wartable.layer_resources'],
];

function aimAzimuthForPlanet(planet: WarTablePlanetIntel): number {
  return Math.atan2(
    Math.cos(planet.orbitAngleRad) * planet.orbitRadius,
    Math.sin(planet.orbitAngleRad) * planet.orbitRadius,
  );
}

function planetDotClass(status: WarTablePlanetIntel['status']): string {
  if (status === 'conquered') return styles['dotOk'] ?? '';
  if (status === 'available') return styles['dotAvail'] ?? '';
  if (status === 'other_contract') return styles['dotWarn'] ?? '';
  return styles['dotLocked'] ?? '';
}

function poiTagTone(kind: WarTablePoiIntel['kind']): string {
  if (kind === 'enemy' || kind === 'outpost') return styles['microTagEnemy'] ?? '';
  if (kind === 'hq') return styles['microTagHq'] ?? '';
  return styles['microTagRuin'] ?? '';
}

export function WarTableFocusHud(props: WarTableFocusHudProps) {
  const { t } = useTranslation();
  const mode = useWarTableStore((s) => s.mode);
  const layer = useWarTableStore((s) => s.layer);
  const selectedPlanetId = useWarTableStore((s) => s.selectedPlanetId);
  const hoveredPlanetId = useWarTableStore((s) => s.hoveredPlanetId);
  const selectedPoiId = useWarTableStore((s) => s.selectedPoiId);
  const hoveredPoiId = useWarTableStore((s) => s.hoveredPoiId);
  const intel = useWarTableStore((s) => s.intel);

  const [confirmContractId, setConfirmContractId] = useState<ContentId | null>(null);
  const calloutRefs = useRef(new Map<string, HTMLDivElement>());

  useEffect(() => {
    return subscribeWarTableScreenAnchors((snap) => {
      const seen = new Set<string>();
      for (const a of snap.callouts) {
        const el = calloutRefs.current.get(a.id);
        if (el === undefined) continue;
        seen.add(a.id);
        if (!a.visible) {
          el.style.opacity = '0';
          el.style.visibility = 'hidden';
          continue;
        }
        const depthFade = Math.max(0.55, Math.min(1, 1.48 - (a.depth - 2.0) * 0.22));
        el.style.opacity = depthFade.toFixed(2);
        el.style.visibility = 'visible';
        el.style.transform = `translate3d(${Math.round(a.x)}px, ${Math.round(a.y)}px, 0) translate(-50%, -100%)`;
      }
      for (const [id, el] of calloutRefs.current.entries()) {
        if (!seen.has(id)) {
          el.style.opacity = '0';
          el.style.visibility = 'hidden';
        }
      }
    });
  }, [mode]);

  const translate = t as unknown as (
    key: string,
    params?: Readonly<Record<string, unknown>>,
  ) => string;
  const tr = (key: string, params?: Readonly<Record<string, string | number>>): string =>
    translate(key, { defaultValue: key, ...params });

  const planets = intel?.planets ?? [];
  const tactical = intel?.tactical ?? null;
  const pois = tactical?.pois ?? [];
  const activeSector = props.selectedSector;
  const currentPlanetId = selectedPlanetId ?? activeSector?.scenarioId ?? null;
  const activePlanet = planets.find((p) => p.scenarioId === currentPlanetId) ?? null;
  const canInspectTactical =
    props.activeProject !== null &&
    activeSector !== null &&
    (activePlanet === null || activePlanet.status !== 'other_contract');
  const canDeploy =
    !props.isReadOnly &&
    !props.hasPendingOffer &&
    activeSector !== null &&
    activeSector.unlocked &&
    (activePlanet === null ||
      activePlanet.status === 'available' ||
      activePlanet.status === 'conquered');
  const hasOverlayAbove = useOverlayStore((s) => s.stack.length > 0);
  const isUnderlayInert = hasOverlayAbove || props.hasPendingOffer;
  const hasIncompleteActive = props.activeProject !== null && !props.activeProject.completed;
  const switchTargetContractId =
    activePlanet?.status === 'other_contract' ? activePlanet.contractId : null;
  const awaitingSwitchConfirm =
    !isUnderlayInert &&
    mode === 'galaxy' &&
    hasIncompleteActive &&
    switchTargetContractId !== null &&
    confirmContractId === switchTargetContractId;

  useEffect(() => {
    return useOverlayStore.subscribe((next) => {
      if (next.stack.length > 0) {
        setConfirmContractId(null);
      }
    });
  }, []);

  useEffect(() => {
    if (!awaitingSwitchConfirm) return;
    return useOverlayStore.getState().registerEscapeInterceptor(() => {
      setConfirmContractId(null);
      return true;
    }, null);
  }, [awaitingSwitchConfirm]);

  useEffect(() => {
    if (!canInspectTactical && mode === 'tactical') {
      useWarTableStore.getState().setMode('galaxy');
    }
  }, [canInspectTactical, mode]);

  const handleSelectPlanet = (planet: WarTablePlanetIntel): void => {
    const alreadySelected = selectedPlanetId === planet.scenarioId;
    const aim = aimAzimuthForPlanet(planet);
    useWarTableStore.getState().selectPlanet(planet.scenarioId, aim);
    if (planet.status !== 'other_contract') {
      props.onSelectSector(planet.scenarioId);
    }
    if (
      props.activeProject !== null &&
      alreadySelected &&
      (planet.status === 'available' || planet.status === 'conquered')
    ) {
      useWarTableStore.getState().setMode('tactical');
    }
  };

  const handleTogglePoi = (poi: WarTablePoiIntel): void => {
    const isSel = selectedPoiId === poi.id;
    if (isSel) {
      useWarTableStore.getState().selectPoi(null);
      return;
    }
    if (tactical !== null) {
      const nx = poi.x / Math.max(1, tactical.gridWidth) - 0.5;
      const nz = poi.y / Math.max(1, tactical.gridHeight) - 0.5;
      useWarTableStore.getState().selectPoi(poi.id, Math.atan2(nx, nz));
      return;
    }
    useWarTableStore.getState().selectPoi(poi.id);
  };

  return (
    <div className={styles['stage']} data-testid="war-table-focus-hud">
      {/* 3D->2D Projected Spatial Micro-Tag Layer */}
      <div className={styles['spatialLayer']}>
        {mode === 'galaxy' &&
          planets.map((p) => {
            const isActive = p.scenarioId === selectedPlanetId || p.scenarioId === hoveredPlanetId;
            return (
              <div
                key={p.scenarioId}
                ref={(el) => {
                  if (el !== null) calloutRefs.current.set(p.scenarioId, el);
                  else calloutRefs.current.delete(p.scenarioId);
                }}
                className={styles['calloutAnchor']}
              >
                <button
                  type="button"
                  className={cx(
                    styles['microTag'],
                    p.status === 'other_contract' && styles['microTagRuin'],
                    isActive && styles['microTagActive'],
                  )}
                  onMouseEnter={() => {
                    useWarTableStore.getState().setHoveredPlanet(p.scenarioId);
                  }}
                  onMouseLeave={() => {
                    useWarTableStore.getState().setHoveredPlanet(null);
                  }}
                  onClick={() => {
                    handleSelectPlanet(p);
                  }}
                >
                  <span
                    className={cx(styles['statusDot'], planetDotClass(p.status))}
                    aria-hidden="true"
                  />
                  <span className={styles['microTitle']}>{tr(p.titleKey)}</span>
                </button>
              </div>
            );
          })}

        {mode === 'tactical' &&
          pois.map((poi) => {
            const isSelected = poi.id === selectedPoiId;
            const isActive = isSelected || poi.id === hoveredPoiId;
            return (
              <div
                key={poi.id}
                ref={(el) => {
                  if (el !== null) calloutRefs.current.set(poi.id, el);
                  else calloutRefs.current.delete(poi.id);
                }}
                className={styles['calloutAnchor']}
              >
                <button
                  type="button"
                  className={cx(
                    styles['microTag'],
                    poiTagTone(poi.kind),
                    isActive && styles['microTagActive'],
                  )}
                  onMouseEnter={() => {
                    useWarTableStore.getState().setHoveredPoi(poi.id);
                  }}
                  onMouseLeave={() => {
                    useWarTableStore.getState().setHoveredPoi(null);
                  }}
                  onClick={() => {
                    handleTogglePoi(poi);
                  }}
                >
                  <span className={styles['microHead']}>
                    <span className={styles['microTitle']}>{tr(poi.titleKey)}</span>
                    {poi.totalUnits > 0 && (
                      <span className={styles['microStat']}>{poi.totalUnits}</span>
                    )}
                  </span>
                  {isSelected && poi.units.length > 0 && (
                    <span className={styles['microChips']}>
                      {poi.units.map((u) => (
                        <span key={u.localName} className={styles['microChip']}>
                          {`${tr(u.titleKey)} ×${u.count}`}
                        </span>
                      ))}
                    </span>
                  )}
                </button>
              </div>
            );
          })}
      </div>

      {/* Top Minimal Breadcrumb Bar */}
      <header className={styles['topBar']} aria-label={t('hub.wartable.mode_aria')}>
        <div className={styles['topGroup']}>
          {mode === 'galaxy' ? (
            <button
              type="button"
              className={styles['topBackBtn']}
              data-testid="hub-exit-focus-btn"
              onClick={props.onExitFocus}
            >
              {t('hub.exit_focus')}
            </button>
          ) : (
            <button
              type="button"
              className={styles['topBackBtn']}
              data-testid="wt-back-galaxy-btn"
              onClick={() => {
                useWarTableStore.getState().setMode('galaxy');
              }}
            >
              {t('hub.wartable.back_to_galaxy')}
            </button>
          )}

          <nav className={styles['stepper']} aria-label={t('hub.wartable.mode_aria')}>
            <button
              type="button"
              data-testid="wt-mode-galaxy"
              aria-pressed={mode === 'galaxy'}
              className={cx(styles['stepBtn'], mode === 'galaxy' && styles['stepBtnActive'])}
              onClick={() => {
                useWarTableStore.getState().setMode('galaxy');
              }}
            >
              <span className={styles['stepCode']}>01</span>
              <span>{t('hub.wartable.mode_galaxy')}</span>
            </button>
            <svg
              viewBox="0 0 8 10"
              width="8"
              height="10"
              aria-hidden="true"
              className={styles['stepSep']}
            >
              <path
                d="M2 1.5L6 5L2 8.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <button
              type="button"
              data-testid="wt-mode-tactical"
              aria-pressed={mode === 'tactical'}
              disabled={!canInspectTactical}
              className={cx(styles['stepBtn'], mode === 'tactical' && styles['stepBtnActive'])}
              onClick={() => {
                if (canInspectTactical) {
                  useWarTableStore.getState().setMode('tactical');
                }
              }}
            >
              <span className={styles['stepCode']}>02</span>
              <span>{t('hub.wartable.mode_tactical')}</span>
            </button>
          </nav>
        </div>

        {mode === 'tactical' && (
          <div className={styles['topGroup']}>
            <button
              type="button"
              className={styles['topActionBtn']}
              data-testid="hub-exit-focus-btn"
              onClick={props.onExitFocus}
            >
              {t('hub.wartable.exit_roam_short')}
            </button>
          </div>
        )}
      </header>

      {/* Left Wing: Hierarchical Mission Tree */}
      <WarTableMissionTree
        mode={mode}
        activeProject={props.activeProject}
        planets={planets}
        activeSector={activeSector}
        activePlanet={activePlanet}
        currentPlanetId={currentPlanetId}
        pois={pois}
        selectedPoiId={selectedPoiId}
        onSelectPlanet={handleSelectPlanet}
        onTogglePoi={handleTogglePoi}
        onOpenContracts={() => {
          setConfirmContractId(null);
          props.onOpenContracts();
        }}
      />

      {/* Right Wing: Two-Level Loadout Slots & Battlefield Modifiers */}
      <WarTableLoadoutWing
        mode={mode}
        doctrineGroups={props.doctrineGroups}
        activeDirectives={props.activeDirectives}
        activeSector={activeSector}
        isReadOnly={props.isReadOnly}
        onEquipDoctrine={props.onEquipDoctrine}
      />

      {/* Bottom Centered Fixed-Cardinality Action Bar */}
      <footer className={styles['bottomBar']}>
        {mode === 'galaxy' ? (
          switchTargetContractId !== null ? (
            props.onSelectProjectById !== undefined &&
            (awaitingSwitchConfirm ? (
              <div
                className={styles['confirmSwitchBar']}
                role="alert"
                data-testid="wt-switch-contract-confirm"
              >
                <span className={styles['confirmSwitchText']}>
                  {t('hub.contracts.confirm_switch')}
                </span>
                <button
                  type="button"
                  data-testid="wt-cancel-switch-btn"
                  className={styles['secondaryActionBtn']}
                  onClick={() => {
                    setConfirmContractId(null);
                  }}
                >
                  {t('menu.cancel')}
                </button>
                <button
                  type="button"
                  data-testid="wt-confirm-switch-btn"
                  className={styles['confirmDangerBtn']}
                  disabled={props.isReadOnly}
                  onClick={() => {
                    setConfirmContractId(null);
                    props.onSelectProjectById?.(switchTargetContractId);
                  }}
                >
                  {t('hub.contracts.confirm_switch_btn')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid="wt-switch-contract-btn"
                className={styles['amberActionBtn']}
                disabled={props.isReadOnly}
                onClick={() => {
                  if (hasIncompleteActive) {
                    setConfirmContractId(switchTargetContractId);
                    return;
                  }
                  props.onSelectProjectById?.(switchTargetContractId);
                }}
              >
                {t('hub.wartable.switch_contract_cta')}
              </button>
            ))
          ) : activePlanet?.status === 'locked' ||
            (activeSector !== null && !activeSector.unlocked) ? (
            <button type="button" className={styles['lockedActionBtn']} disabled>
              {t('hub.wartable.deploy_locked_label')}
            </button>
          ) : (
            <>
              <button
                type="button"
                data-testid="hub-deploy-btn"
                className={styles['secondaryActionBtn']}
                disabled={!canDeploy}
                onClick={() => {
                  if (activeSector !== null) {
                    useWarTableStore.getState().triggerDeployPress();
                    props.onDeploy(activeSector.scenarioId);
                  }
                }}
              >
                {t('hub.wartable.quick_deploy_btn')}
              </button>
              <button
                type="button"
                data-testid="wt-enter-tactical-btn"
                disabled={!canInspectTactical}
                className={
                  canInspectTactical ? styles['primaryActionBtn'] : styles['secondaryActionBtn']
                }
                onClick={() => {
                  if (canInspectTactical) {
                    useWarTableStore.getState().setMode('tactical');
                  }
                }}
              >
                <span>{t('hub.wartable.enter_tactical_cta')}</span>
                <span className={styles['actionArrow']} aria-hidden="true">
                  <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
                    <polygon points="2,1 8,5 2,9" fill="currentColor" />
                  </svg>
                </span>
              </button>
            </>
          )
        ) : (
          <>
            <div className={styles['layerSeg']} aria-label={t('hub.wartable.layers_label')}>
              {HOLO_LAYERS.map(([id, key]) => (
                <button
                  key={id}
                  type="button"
                  data-testid={`wt-layer-${id}`}
                  aria-pressed={layer === id}
                  className={cx(styles['segBtn'], layer === id && styles['segBtnActive'])}
                  onClick={() => {
                    useWarTableStore.getState().setLayer(id);
                  }}
                >
                  {tr(key)}
                </button>
              ))}
            </div>
            <span className={styles['barDivider']} aria-hidden="true" />
            <button
              type="button"
              data-testid="hub-deploy-btn"
              className={styles['deployActionBtn']}
              disabled={!canDeploy}
              onMouseEnter={() => {
                useWarTableStore.getState().setDeployHovered(true);
              }}
              onMouseLeave={() => {
                useWarTableStore.getState().setDeployHovered(false);
              }}
              onClick={() => {
                if (activeSector !== null) {
                  useWarTableStore.getState().triggerDeployPress();
                  props.onDeploy(activeSector.scenarioId);
                }
              }}
            >
              <span className={styles['deployLabel']}>{t('hub.deploy_btn')}</span>
              <span className={styles['deployCode']} aria-hidden="true">
                {t('hub.wartable.deploy_table_code')}
              </span>
            </button>
          </>
        )}
      </footer>
    </div>
  );
}
