// Left Wing collapsible Mission Tree for the War Table Focus HUD:
// Galaxy mode renders Contract -> Indented Sector branches;
// Tactical mode drills into Active Sector -> Categorized POI branches.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  WarTableMode,
  WarTablePlanetIntel,
  WarTablePoiIntel,
} from '../../client/war-table-store';
import type { ContentId } from '../../core/index';
import { cx } from '../kit/index';
import styles from './WarTableMissionTree.module.css';
import type { HubProjectView, HubSectorView } from './types';

export interface WarTableMissionTreeProps {
  readonly mode: WarTableMode;
  readonly activeProject: HubProjectView | null;
  readonly planets: readonly WarTablePlanetIntel[];
  readonly activeSector: HubSectorView | null;
  readonly activePlanet: WarTablePlanetIntel | null;
  readonly currentPlanetId: ContentId | null;
  readonly pois: readonly WarTablePoiIntel[];
  readonly selectedPoiId: string | null;
  readonly onSelectPlanet: (planet: WarTablePlanetIntel) => void;
  readonly onTogglePoi: (poi: WarTablePoiIntel) => void;
  readonly onOpenContracts: () => void;
}

function planetDotClass(status: WarTablePlanetIntel['status']): string {
  if (status === 'conquered') return styles['dotOk'] ?? '';
  if (status === 'available') return styles['dotAvail'] ?? '';
  if (status === 'other_contract') return styles['dotWarn'] ?? '';
  return styles['dotLocked'] ?? '';
}

function planetStatusClass(status: WarTablePlanetIntel['status']): string {
  if (status === 'conquered') return styles['statusOk'] ?? '';
  if (status === 'available') return styles['statusAvail'] ?? '';
  if (status === 'other_contract') return styles['statusWarn'] ?? '';
  return styles['statusLocked'] ?? '';
}

function poiLeafTone(kind: WarTablePoiIntel['kind']): string {
  if (kind === 'enemy' || kind === 'outpost') return styles['treeLeafEnemy'] ?? '';
  if (kind === 'hq') return styles['treeLeafHq'] ?? '';
  return styles['treeLeafRuin'] ?? '';
}

function TreeChevron({ expanded }: { readonly expanded: boolean }) {
  return (
    <svg
      viewBox="0 0 10 10"
      width="10"
      height="10"
      aria-hidden="true"
      className={cx(styles['treeChevron'], expanded && styles['treeChevronOpen'])}
    >
      <path
        d="M3 2l4 3-4 3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function WarTableMissionTree(props: WarTableMissionTreeProps) {
  const { t } = useTranslation();
  const [collapsedBranches, setCollapsedBranches] = useState<Readonly<Record<string, boolean>>>({});

  const translate = t as unknown as (
    key: string,
    params?: Readonly<Record<string, unknown>>,
  ) => string;
  const tr = (key: string, params?: Readonly<Record<string, string | number>>): string =>
    translate(key, { defaultValue: key, ...params });

  const sortedPlanets = [...props.planets].sort((a, b) => a.orbitRadius - b.orbitRadius);
  const activeContractPlanets = sortedPlanets.filter((p) => p.status !== 'other_contract');

  const otherContractGroups: {
    readonly key: string;
    readonly titleKey: string | null;
    readonly planets: WarTablePlanetIntel[];
  }[] = [];
  const otherGroupByKey = new Map<string, (typeof otherContractGroups)[number]>();
  for (const p of sortedPlanets) {
    if (p.status !== 'other_contract') continue;
    const key = p.contractId ?? 'other';
    let group = otherGroupByKey.get(key);
    if (group === undefined) {
      group = { key, titleKey: p.contractTitleKey, planets: [] };
      otherGroupByKey.set(key, group);
      otherContractGroups.push(group);
    }
    group.planets.push(p);
  }

  const poiBranches = [
    {
      key: 'poi:ally',
      titleKey: 'hub.wartable.poi_group_ally' as const,
      items: props.pois.filter((p) => p.kind === 'hq'),
    },
    {
      key: 'poi:hostile',
      titleKey: 'hub.wartable.poi_group_hostile' as const,
      items: props.pois.filter((p) => p.kind === 'enemy' || p.kind === 'outpost'),
    },
    {
      key: 'poi:ruin',
      titleKey: 'hub.wartable.poi_group_ruin' as const,
      items: props.pois.filter((p) => p.kind === 'ruin'),
    },
  ].filter((b) => b.items.length > 0);

  const isBranchExpanded = (key: string, defaultExpanded: boolean): boolean => {
    const explicit = collapsedBranches[key];
    return explicit !== undefined ? !explicit : defaultExpanded;
  };

  const toggleBranch = (key: string, defaultExpanded: boolean): void => {
    const nextExpanded = !isBranchExpanded(key, defaultExpanded);
    setCollapsedBranches((prev) => ({ ...prev, [key]: !nextExpanded }));
  };

  const planetStatusText = (status: WarTablePlanetIntel['status']): string => {
    if (status === 'conquered') return t('hub.sector.conquered');
    if (status === 'available') return t('hub.wartable.planet_available');
    if (status === 'other_contract') return t('hub.wartable.other_contract_short');
    return t('hub.wartable.locked_short');
  };

  const renderPlanetLeaf = (planet: WarTablePlanetIntel) => {
    const isSelected = planet.scenarioId === props.currentPlanetId;
    return (
      <button
        key={planet.scenarioId}
        type="button"
        data-testid={`wt-planet-${planet.mapLocalName}`}
        aria-pressed={isSelected}
        className={cx(
          styles['treeLeaf'],
          isSelected && styles['treeLeafActive'],
          planet.status === 'other_contract' && styles['treeLeafMuted'],
        )}
        onClick={() => {
          props.onSelectPlanet(planet);
        }}
      >
        <span className={styles['leafLeft']}>
          <span
            className={cx(styles['statusDot'], planetDotClass(planet.status))}
            aria-hidden="true"
          />
          <span className={styles['leafTitle']}>{tr(planet.titleKey)}</span>
        </span>
        <span className={cx(styles['leafStatus'], planetStatusClass(planet.status))}>
          {planetStatusText(planet.status)}
        </span>
      </button>
    );
  };

  const renderPoiLeaf = (poi: WarTablePoiIntel) => {
    const isSel = props.selectedPoiId === poi.id;
    return (
      <button
        key={poi.id}
        type="button"
        data-testid={`wt-poi-${poi.pointName}`}
        aria-pressed={isSel}
        className={cx(styles['treeLeaf'], poiLeafTone(poi.kind), isSel && styles['treeLeafActive'])}
        onClick={() => {
          props.onTogglePoi(poi);
        }}
      >
        <span className={styles['leafTitle']}>{tr(poi.titleKey)}</span>
        {poi.totalUnits > 0 && <span className={styles['microStat']}>{poi.totalUnits}</span>}
      </button>
    );
  };

  const activeProjKey =
    props.activeProject !== null ? `contract:${props.activeProject.projectId}` : null;
  const activeExpanded = activeProjKey !== null ? isBranchExpanded(activeProjKey, true) : true;

  return (
    <aside
      className={styles['leftWing']}
      aria-label={
        props.mode === 'galaxy'
          ? t('hub.wartable.mission_tree_heading')
          : t('hub.wartable.poi_jump_heading')
      }
    >
      <div className={styles['wingHead']}>
        <h2 className={styles['wingTitle']}>
          {props.mode === 'galaxy'
            ? t('hub.wartable.mission_tree_heading')
            : t('hub.wartable.poi_jump_heading')}
        </h2>
        <span className={styles['wingCode']}>
          {props.mode === 'galaxy'
            ? t('hub.wartable.mission_tree_code')
            : t('hub.wartable.poi_jump_code')}
        </span>
      </div>

      {props.mode === 'galaxy' ? (
        <>
          <div className={styles['treeRoot']}>
            {props.activeProject !== null && activeProjKey !== null && (
              <div className={styles['treeBranch']}>
                <button
                  type="button"
                  aria-expanded={activeExpanded}
                  className={cx(styles['treeParentBtn'], styles['treeParentActive'])}
                  onClick={() => {
                    toggleBranch(activeProjKey, true);
                  }}
                >
                  <span className={styles['treeParentTop']}>
                    <span className={styles['treeTagActive']}>
                      {t('hub.wartable.active_contract_tag')}
                    </span>
                    <span className={styles['contractCount']}>
                      {`${props.activeProject.conqueredCount}/${props.activeProject.totalSectors}`}
                    </span>
                  </span>
                  <span className={styles['treeParentNameRow']}>
                    <TreeChevron expanded={activeExpanded} />
                    <span className={styles['treeParentTitle']}>
                      {tr(props.activeProject.titleKey)}
                    </span>
                  </span>
                </button>
                {activeExpanded && activeContractPlanets.length > 0 && (
                  <div className={styles['treeChildren']}>
                    {activeContractPlanets.map((p) => renderPlanetLeaf(p))}
                  </div>
                )}
              </div>
            )}

            {otherContractGroups.map((group) => {
              const branchKey = `contract:${group.key}`;
              const defaultExpanded = props.planets.length <= 6;
              const expanded = isBranchExpanded(branchKey, defaultExpanded);
              const label =
                group.titleKey !== null
                  ? tr(group.titleKey)
                  : t('hub.wartable.group_other_sectors');
              return (
                <div key={group.key} className={styles['treeBranch']}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    className={cx(styles['treeParentBtn'], styles['treeParentMuted'])}
                    onClick={() => {
                      toggleBranch(branchKey, defaultExpanded);
                    }}
                  >
                    <span className={styles['treeParentTop']}>
                      <span className={styles['treeTagMuted']}>
                        {t('hub.wartable.other_contract_tag')}
                      </span>
                      <span className={styles['treeCountMuted']}>{group.planets.length}</span>
                    </span>
                    <span className={styles['treeParentNameRow']}>
                      <TreeChevron expanded={expanded} />
                      <span className={styles['treeParentTitleMuted']}>{label}</span>
                    </span>
                  </button>
                  {expanded && (
                    <div className={cx(styles['treeChildren'], styles['treeChildrenMuted'])}>
                      {group.planets.map((p) => renderPlanetLeaf(p))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className={styles['wingFooter']}>
            <button
              type="button"
              className={styles['wingActionBtn']}
              data-testid="wt-open-contracts-btn"
              onClick={props.onOpenContracts}
            >
              {t('hub.wartable.open_contracts_btn')}
            </button>
          </div>
        </>
      ) : (
        <div className={styles['treeRoot']}>
          {props.activeSector !== null && (
            <div className={styles['sectorContextCard']}>
              <span className={styles['sectorContextTitle']}>
                {tr(props.activeSector.titleKey)}
              </span>
              <div className={styles['sectorContextTags']}>
                <span className={styles['topTag']}>
                  {t(`hub.difficulty.${props.activeSector.difficulty}`)}
                </span>
                {props.activePlanet?.hasAirThreat === true && (
                  <span className={styles['topAlertTag']}>{t('hub.wartable.air_alert')}</span>
                )}
              </div>
            </div>
          )}

          {poiBranches.map((branch) => {
            const expanded = isBranchExpanded(branch.key, true);
            return (
              <div key={branch.key} className={styles['treeBranch']}>
                <button
                  type="button"
                  aria-expanded={expanded}
                  className={styles['treeCategoryBtn']}
                  onClick={() => {
                    toggleBranch(branch.key, true);
                  }}
                >
                  <span className={styles['treeParentNameRow']}>
                    <TreeChevron expanded={expanded} />
                    <span className={styles['groupHeading']}>{t(branch.titleKey)}</span>
                  </span>
                  <span className={styles['treeCountMuted']}>{branch.items.length}</span>
                </button>
                {expanded && (
                  <div className={styles['treeChildren']}>
                    {branch.items.map((p) => renderPoiLeaf(p))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
