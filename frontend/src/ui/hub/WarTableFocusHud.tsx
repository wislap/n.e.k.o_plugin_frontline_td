// War Table Focus HUD: Left two-way mode switcher ("01 Mission" | "02 Map") +
// mode controls, Right Planet / Tactical POI Jump navigator, smooth 60fps
// projected 3D laser callouts, and the Diegetic Table Launch Pad overlay.
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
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

function poiCardTone(kind: WarTablePoiIntel['kind']): string {
  if (kind === 'enemy' || kind === 'outpost') return styles['calloutCardEnemy'] ?? '';
  if (kind === 'hq') return styles['calloutCardHq'] ?? '';
  return styles['calloutCardRuin'] ?? '';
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

  const deployAnchorRef = useRef<HTMLDivElement>(null);
  const calloutRefs = useRef(new Map<string, HTMLDivElement>());

  useEffect(() => {
    return subscribeWarTableScreenAnchors((snap) => {
      const depEl = deployAnchorRef.current;
      if (depEl !== null) {
        if (snap.deployPad.visible) {
          const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
          const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
          const cx = Math.max(130, Math.min(vw - 130, snap.deployPad.x));
          const cy = Math.max(84, Math.min(vh - 30, snap.deployPad.y));
          depEl.style.left = `${Math.round(cx)}px`;
          depEl.style.top = `${Math.round(cy)}px`;
          depEl.style.bottom = 'auto';
          depEl.style.transform = 'translate(-50%, -50%)';
        } else {
          depEl.style.left = '50%';
          depEl.style.top = 'auto';
          depEl.style.bottom = '20px';
          depEl.style.transform = 'translate(-50%, 0)';
        }
      }
      for (const a of snap.callouts) {
        const el = calloutRefs.current.get(a.id);
        if (el === undefined) continue;
        if (!a.visible) {
          el.style.opacity = '0';
          continue;
        }
        const depthFade = Math.max(0.45, Math.min(1, 1.48 - (a.depth - 2.0) * 0.24));
        el.style.opacity = depthFade.toFixed(2);
        el.style.transform = `translate3d(${Math.round(a.x)}px, ${Math.round(a.y)}px, 0) translate(-50%, -100%)`;
      }
    });
  }, []);

  const translate = t as unknown as (
    key: string,
    params?: Readonly<Record<string, unknown>>,
  ) => string;
  const tr = (key: string, params?: Readonly<Record<string, string | number>>): string =>
    translate(key, { defaultValue: key, ...params });
  const planets = intel?.planets ?? [];
  const tactical = intel?.tactical ?? null;
  const activeSector = props.selectedSector;
  const activePlanet =
    planets.find((p) => p.scenarioId === (selectedPlanetId ?? activeSector?.scenarioId)) ?? null;
  const canDeploy =
    !props.isReadOnly &&
    !props.hasPendingOffer &&
    activeSector !== null &&
    activeSector.unlocked &&
    (activePlanet === null ||
      activePlanet.status === 'available' ||
      activePlanet.status === 'conquered');

  const doctrinePills = props.doctrineGroups.flatMap((g) =>
    g.options
      .filter((o) => o.unlocked !== false)
      .map((o) => ({ opt: o, equipped: o.id === g.equippedId })),
  );

  const handleSelectPlanet = (planet: WarTablePlanetIntel): void => {
    const aim = aimAzimuthForPlanet(planet);
    useWarTableStore.getState().selectPlanet(planet.scenarioId, aim);
    if (planet.status !== 'other_contract') {
      props.onSelectSector(planet.scenarioId);
    }
  };

  return (
    <div className={styles['stage']} data-testid="war-table-focus-hud">
      {/* 3D->2D Projected Spatial Laser Callout Layer */}
      <div className={styles['spatialLayer']}>
        {mode === 'galaxy' &&
          planets.map((p) => {
            const expanded = p.scenarioId === selectedPlanetId || p.scenarioId === hoveredPlanetId;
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
                    styles['calloutCard'],
                    p.difficulty === 'elevated' && styles['calloutCardRuin'],
                    expanded && styles['calloutCardExpanded'],
                  )}
                  onClick={() => {
                    handleSelectPlanet(p);
                  }}
                >
                  <span className={styles['calloutHead']}>
                    <span className={styles['calloutTitle']}>{tr(p.titleKey)}</span>
                    <span className={styles['calloutStat']}>
                      {t(`hub.difficulty.${p.difficulty}`)}
                    </span>
                  </span>
                  {expanded && (
                    <span className={styles['calloutSub']}>
                      {`${t('hub.wartable.garrison_total')}: ${p.totalEnemies} · ${p.hasAirThreat ? t('hub.wartable.air_alert') : t('hub.wartable.ground_only')}`}
                    </span>
                  )}
                </button>
              </div>
            );
          })}

        {mode === 'tactical' &&
          (tactical?.pois ?? []).map((poi) => {
            const expanded = poi.id === selectedPoiId || poi.id === hoveredPoiId;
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
                    styles['calloutCard'],
                    poiCardTone(poi.kind),
                    expanded && styles['calloutCardExpanded'],
                  )}
                  onClick={() => {
                    useWarTableStore.getState().selectPoi(poi.id);
                  }}
                >
                  <span className={styles['calloutHead']}>
                    <span className={styles['calloutTitle']}>{tr(poi.titleKey)}</span>
                    {poi.totalUnits > 0 && (
                      <span className={styles['calloutStat']}>{poi.totalUnits}</span>
                    )}
                  </span>
                  {expanded && (
                    <>
                      <span className={styles['calloutSub']}>
                        {tr(poi.subtitleKey, {
                          units:
                            poi.kind === 'hq' ? (tactical?.allyUnitCount ?? 24) : poi.totalUnits,
                        })}
                      </span>
                      {poi.units.length > 0 && (
                        <span className={styles['calloutChips']}>
                          {poi.units.map((u) => (
                            <span key={u.localName} className={styles['calloutChip']}>
                              {`${tr(u.titleKey)} ×${u.count}`}
                            </span>
                          ))}
                        </span>
                      )}
                    </>
                  )}
                </button>
              </div>
            );
          })}
      </div>

      {/* Top-Left Return to Roam & Contract Status */}
      <div className={styles['topBar']}>
        <button
          type="button"
          className={styles['exitBtn']}
          data-testid="hub-exit-focus-btn"
          onClick={props.onExitFocus}
        >
          {t('hub.exit_focus')}
        </button>
        {props.activeProject !== null && (
          <div className={styles['contractBadge']}>
            <span>{tr(props.activeProject.titleKey)}</span>
            <span className={styles['contractProgress']}>
              {`${props.activeProject.conqueredCount}/${props.activeProject.totalSectors}`}
            </span>
          </div>
        )}
      </div>

      {/* Left HUD: "Mission | Map" Two-Way Switcher + Mode Controls */}
      <aside className={styles['leftRail']} aria-label={t('hub.wartable.mode_aria')}>
        <div className={styles['modeSwitch']}>
          <button
            type="button"
            data-testid="wt-mode-galaxy"
            aria-pressed={mode === 'galaxy'}
            className={cx(styles['modeBtn'], mode === 'galaxy' && styles['modeBtnActive'])}
            onClick={() => {
              useWarTableStore.getState().setMode('galaxy');
            }}
          >
            <span className={styles['modeCode']}>{t('hub.wartable.mode_galaxy_code')}</span>
            <span className={styles['modeLabel']}>{t('hub.wartable.mode_galaxy')}</span>
          </button>
          <button
            type="button"
            data-testid="wt-mode-tactical"
            aria-pressed={mode === 'tactical'}
            className={cx(styles['modeBtn'], mode === 'tactical' && styles['modeBtnActive'])}
            onClick={() => {
              useWarTableStore.getState().setMode('tactical');
            }}
          >
            <span className={styles['modeCode']}>{t('hub.wartable.mode_tactical_code')}</span>
            <span className={styles['modeLabel']}>{t('hub.wartable.mode_tactical')}</span>
          </button>
        </div>

        {mode === 'galaxy' ? (
          <>
            <div className={styles['sectionBlock']}>
              <h3 className={styles['sectionHeading']}>{t('hub.wartable.contract_kpis')}</h3>
              {(props.activeProject?.kpis ?? []).length === 0 ? (
                <span className={styles['kpiDesc']}>{t('hub.wartable.no_kpis')}</span>
              ) : (
                props.activeProject?.kpis.map((kpi) => (
                  <div key={kpi.id} className={styles['kpiCard']}>
                    <span className={styles['kpiTitle']}>{tr(kpi.titleKey)}</span>
                    <span className={styles['kpiDesc']}>
                      {tr(kpi.descKey, { threshold: kpi.threshold })}
                    </span>
                    <span className={styles['kpiReward']}>
                      {`+${kpi.rewardCredits}C · +${kpi.rewardResearch}R · +${kpi.rewardPractice}P`}
                    </span>
                  </div>
                ))
              )}
            </div>
            <div className={styles['sectionBlock']}>
              <button
                type="button"
                className={styles['contractBtn']}
                data-testid="wt-open-contracts-btn"
                onClick={props.onOpenContracts}
              >
                {t('hub.wartable.open_contracts_btn')}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className={styles['sectionBlock']}>
              <h3 className={styles['sectionHeading']}>{t('hub.wartable.layers_label')}</h3>
              <div className={styles['layerGrid']}>
                {HOLO_LAYERS.map(([id, key]) => (
                  <button
                    key={id}
                    type="button"
                    data-testid={`wt-layer-${id}`}
                    aria-pressed={layer === id}
                    className={cx(styles['layerBtn'], layer === id && styles['layerBtnActive'])}
                    onClick={() => {
                      useWarTableStore.getState().setLayer(id);
                    }}
                  >
                    {tr(key)}
                  </button>
                ))}
              </div>
            </div>

            {activeSector !== null && activeSector.borderBonuses.length > 0 && (
              <div className={styles['sectionBlock']}>
                <div className={styles['pillWrap']}>
                  {activeSector.borderBonuses.map((b) => (
                    <span key={b.id} className={styles['bonusBadge']}>
                      {tr(b.titleKey)}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {props.activeDirectives.length > 0 && (
              <div className={styles['sectionBlock']}>
                <h3 className={styles['sectionHeading']}>{t('hub.briefing.directives_label')}</h3>
                <div className={styles['pillWrap']}>
                  {props.activeDirectives.map((dir) => (
                    <span key={dir.id} className={styles['bonusBadge']} title={tr(dir.descKey)}>
                      {tr(dir.titleKey)}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className={styles['sectionBlock']}>
              <h3 className={styles['sectionHeading']}>{t('hub.briefing.doctrines_label')}</h3>
              <div className={styles['pillWrap']}>
                {doctrinePills.map(({ opt, equipped }) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={equipped}
                    disabled={props.isReadOnly}
                    title={tr(opt.descKey)}
                    className={cx(styles['doctrineBtn'], equipped && styles['doctrineBtnActive'])}
                    onClick={() => {
                      props.onEquipDoctrine(opt.id);
                    }}
                  >
                    {tr(opt.titleKey)}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </aside>

      {/* Right HUD: Navigation & Jump Directory */}
      <aside
        className={styles['rightRail']}
        aria-label={
          mode === 'galaxy'
            ? t('hub.wartable.planet_jump_heading')
            : t('hub.wartable.poi_jump_heading')
        }
      >
        <div className={styles['railHead']}>
          <span className={styles['railCode']}>
            {mode === 'galaxy'
              ? t('hub.wartable.planet_jump_code')
              : t('hub.wartable.poi_jump_code')}
          </span>
          <h2 className={styles['sectionHeading']}>
            {mode === 'galaxy'
              ? t('hub.wartable.planet_jump_heading')
              : t('hub.wartable.poi_jump_heading')}
          </h2>
        </div>

        {mode === 'galaxy' ? (
          <div className={styles['jumpList']}>
            {planets.map((p) => {
              const isSelected = p.scenarioId === selectedPlanetId;
              const statusLabel =
                p.status === 'conquered'
                  ? t('hub.sector.conquered')
                  : p.status === 'available'
                    ? t('hub.wartable.planet_available')
                    : p.status === 'locked'
                      ? t('hub.sector.locked')
                      : t('hub.wartable.planet_other_contract');
              const statusClass =
                p.status === 'conquered'
                  ? styles['statusOk']
                  : p.status === 'available'
                    ? styles['statusAvail']
                    : styles['statusWarn'];
              return (
                <div
                  key={p.scenarioId}
                  className={cx(styles['jumpCard'], isSelected && styles['jumpCardActive'])}
                >
                  <button
                    type="button"
                    className={styles['jumpMainBtn']}
                    data-testid={`wt-planet-${p.mapLocalName}`}
                    onClick={() => {
                      handleSelectPlanet(p);
                    }}
                  >
                    <span className={styles['jumpTop']}>
                      <span className={styles['jumpTitle']}>{tr(p.titleKey)}</span>
                      <span className={statusClass}>{statusLabel}</span>
                    </span>
                    <span className={styles['jumpMeta']}>
                      <span>{t(`hub.difficulty.${p.difficulty}`)}</span>
                      <span>{`${t('hub.wartable.garrison_total')} ${p.totalEnemies}`}</span>
                      {p.hasAirThreat && <span>{t('hub.wartable.air_alert')}</span>}
                    </span>
                  </button>

                  {p.status === 'other_contract' && p.contractId !== null ? (
                    props.onSelectProjectById !== undefined && (
                      <button
                        type="button"
                        className={styles['jumpActionBtn']}
                        disabled={props.isReadOnly}
                        onClick={() => {
                          if (p.contractId !== null) props.onSelectProjectById?.(p.contractId);
                        }}
                      >
                        {t('hub.wartable.switch_contract_btn')}
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      className={styles['jumpActionBtn']}
                      onClick={() => {
                        handleSelectPlanet(p);
                        useWarTableStore.getState().setMode('tactical');
                      }}
                    >
                      {t('hub.wartable.enter_planet_map')}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <>
            <div className={styles['sectorGrid']} aria-label={t('hub.sectors.aria_label')}>
              {props.sectors.map((sec) => {
                const isSel = activeSector?.scenarioId === sec.scenarioId;
                return (
                  <button
                    key={sec.scenarioId}
                    type="button"
                    data-testid={`hub-sector-${sec.localName}`}
                    aria-pressed={isSel}
                    className={cx(styles['sectorBtn'], isSel && styles['sectorBtnActive'])}
                    onClick={() => {
                      props.onSelectSector(sec.scenarioId);
                      useWarTableStore.getState().selectPlanet(sec.scenarioId);
                      useWarTableStore.getState().selectPoi(null);
                    }}
                  >
                    {tr(sec.titleKey)}
                  </button>
                );
              })}
            </div>

            <div className={styles['jumpList']}>
              {(tactical?.pois ?? []).map((poi) => {
                const isSel = selectedPoiId === poi.id;
                return (
                  <button
                    key={poi.id}
                    type="button"
                    data-testid={`wt-poi-${poi.pointName}`}
                    aria-pressed={isSel}
                    className={cx(
                      styles['poiBtn'],
                      poi.kind === 'enemy' || poi.kind === 'outpost'
                        ? styles['poiBtnEnemy']
                        : poi.kind === 'hq'
                          ? styles['poiBtnHq']
                          : styles['poiBtnRuin'],
                      isSel && styles['poiBtnActive'],
                    )}
                    onClick={() => {
                      if (isSel) {
                        useWarTableStore.getState().selectPoi(null);
                      } else if (tactical !== null) {
                        const nx = poi.x / Math.max(1, tactical.gridWidth) - 0.5;
                        const nz = poi.y / Math.max(1, tactical.gridHeight) - 0.5;
                        const aim = Math.atan2(nx, nz);
                        useWarTableStore.getState().selectPoi(poi.id, aim);
                      } else {
                        useWarTableStore.getState().selectPoi(poi.id);
                      }
                    }}
                  >
                    <span className={styles['jumpTop']}>
                      <span className={styles['jumpTitle']}>{tr(poi.titleKey)}</span>
                      {poi.totalUnits > 0 && (
                        <span className={styles['calloutStat']}>{poi.totalUnits}</span>
                      )}
                    </span>
                    <span className={styles['jumpMeta']}>
                      {tr(poi.subtitleKey, {
                        units: poi.kind === 'hq' ? (tactical?.allyUnitCount ?? 24) : poi.totalUnits,
                      })}
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </aside>

      {/* Diegetic Table-Mounted Launch Pad Overlay */}
      <div ref={deployAnchorRef} className={styles['deployAnchor']}>
        <button
          type="button"
          data-testid="hub-deploy-btn"
          className={styles['tableDeployBtn']}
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
          <span className={styles['tableDeployLabel']}>{t('hub.deploy_btn')}</span>
          <span className={styles['tableDeployCode']} aria-hidden="true">
            {t('hub.wartable.deploy_table_code')}
          </span>
        </button>
        {!canDeploy && activeSector !== null && !activeSector.unlocked && (
          <span className={styles['deployHint']}>{t('hub.wartable.deploy_locked_label')}</span>
        )}
      </div>
    </div>
  );
}
