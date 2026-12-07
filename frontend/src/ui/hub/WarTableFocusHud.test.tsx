// Pure-Node WarTableFocusHud markup tests (ADR 0065): verifies Galaxy & Tactical modes,
// Mission Tree branches, Loadout Wing slots, contract-switch CTA, deploy gating, and micro-tags.
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WarTableIntel } from '../../client/war-table-store';
import { contentId } from '../../core/index';
import type { WarTableFocusHudProps } from './WarTableFocusHud';

vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla');
  type Creator<T> = import('zustand/vanilla').StateCreator<T>;
  const createImpl = <T,>(createState: Creator<T>) => {
    const api = createStore<T>()(createState);
    const useBound = (selector?: (s: T) => unknown): unknown =>
      selector !== undefined ? selector(api.getState()) : api.getState();
    return Object.assign(useBound, api);
  };
  return {
    create: (<T,>(createState?: Creator<T>) =>
      createState !== undefined
        ? createImpl(createState)
        : (fn: Creator<T>) => createImpl(fn)) as unknown,
  };
});

await import('../../i18n');
const { useOverlayStore } = await import('../../client/overlay-store');
const { useWarTableStore } = await import('../../client/war-table-store');
const { WarTableFocusHud } = await import('./WarTableFocusHud');

const SECTOR_PROTO = contentId('frontline_td:sector_proto_01');
const SECTOR_CANYON = contentId('frontline_td:sector_canyon_02');
const SECTOR_CITADEL = contentId('frontline_td:sector_citadel_03');
const PROJECT_MAIN = contentId('frontline_td:project_red_ridge');
const PROJECT_CITADEL = contentId('frontline_td:project_sector_citadel');
const DOCTRINE_GROUP = contentId('frontline_td:doctrine_group_combat');
const DOCTRINE_OPT = contentId('frontline_td:doctrine_rapid_fire');

function buildIntel(): WarTableIntel {
  return {
    planets: [
      {
        scenarioId: SECTOR_PROTO,
        mapLocalName: 'proto_01',
        titleKey: 'hub.sector.proto_01.title',
        descKey: 'hub.sector.proto_01.desc',
        difficulty: 'standard',
        biome: 'outpost',
        orbitRadius: 0.35,
        orbitAngleRad: 0.4,
        status: 'available',
        contractId: PROJECT_MAIN,
        contractTitleKey: 'hub.project.red_ridge.title',
        neighborIds: [SECTOR_CANYON],
        totalEnemies: 12,
        hasAirThreat: false,
        hasHeavyThreat: false,
        ruinCount: 1,
        bestTicks: null,
      },
      {
        scenarioId: SECTOR_CANYON,
        mapLocalName: 'canyon_02',
        titleKey: 'hub.sector.canyon_02.title',
        descKey: 'hub.sector.canyon_02.desc',
        difficulty: 'elevated',
        biome: 'canyon',
        orbitRadius: 0.6,
        orbitAngleRad: 1.6,
        status: 'locked',
        contractId: PROJECT_MAIN,
        contractTitleKey: 'hub.project.red_ridge.title',
        neighborIds: [SECTOR_PROTO],
        totalEnemies: 18,
        hasAirThreat: true,
        hasHeavyThreat: true,
        ruinCount: 2,
        bestTicks: null,
      },
      {
        scenarioId: SECTOR_CITADEL,
        mapLocalName: 'citadel_03',
        titleKey: 'hub.sector.citadel_03.title',
        descKey: 'hub.sector.citadel_03.desc',
        difficulty: 'elevated',
        biome: 'citadel',
        orbitRadius: 0.85,
        orbitAngleRad: 3.1,
        status: 'other_contract',
        contractId: PROJECT_CITADEL,
        contractTitleKey: 'hub.project.sector_citadel.title',
        neighborIds: [],
        totalEnemies: 24,
        hasAirThreat: true,
        hasHeavyThreat: true,
        ruinCount: 1,
        bestTicks: null,
      },
    ],
    tactical: {
      scenarioId: SECTOR_PROTO,
      mapLocalName: 'proto_01',
      titleKey: 'hub.sector.proto_01.title',
      gridWidth: 48,
      gridHeight: 36,
      maxElevation: 3,
      waterPct: 12,
      oreCount: 4,
      forestCount: 6,
      ruinCount: 1,
      totalEnemies: 12,
      hasAirThreat: true,
      hasHeavyThreat: false,
      enemyBreakdown: [],
      allyUnitCount: 4,
      allyStock: [{ cargoLocal: 'material', amount: 120 }],
      pois: [
        {
          id: 'poi:hq',
          pointName: 'player_base',
          kind: 'hq',
          x: 8,
          y: 18,
          titleKey: 'hub.wartable.poi_hq',
          subtitleKey: 'hub.wartable.poi_hq',
          units: [],
          totalUnits: 0,
          hasAirThreat: false,
        },
        {
          id: 'poi:enemy_north',
          pointName: 'enemy_north',
          kind: 'enemy',
          x: 38,
          y: 10,
          titleKey: 'hub.wartable.poi_enemy',
          subtitleKey: 'hub.wartable.poi_enemy',
          units: [
            {
              unitId: contentId('frontline_td:crawler'),
              localName: 'crawler',
              titleKey: 'unit.crawler',
              count: 6,
              isAir: false,
              isHeavy: false,
            },
          ],
          totalUnits: 6,
          hasAirThreat: false,
        },
      ],
    },
    activeProject: {
      projectId: PROJECT_MAIN,
      titleKey: 'hub.project.red_ridge.title',
      conqueredCount: 0,
      totalSectors: 2,
      kpis: [],
    },
    selectedSector: {
      scenarioId: SECTOR_PROTO,
      borderBonuses: [],
    },
  };
}

function buildProps(overrides?: Partial<WarTableFocusHudProps>): WarTableFocusHudProps {
  const sector = {
    scenarioId: SECTOR_PROTO,
    localName: 'proto_01',
    titleKey: 'hub.sector.proto_01.title',
    descKey: 'hub.sector.proto_01.desc',
    difficulty: 'standard' as const,
    unlocked: true,
    conquered: false,
    borderBonuses: [
      {
        id: contentId('frontline_td:bonus_proto_to_canyon'),
        localName: 'bonus_proto_to_canyon',
        kind: 'border_bonus' as const,
        titleKey: 'hub.pack.bonus_proto_to_canyon.title',
        descKey: 'hub.pack.bonus_proto_to_canyon.desc',
      },
    ],
  };

  return {
    activeProject: {
      projectId: PROJECT_MAIN,
      titleKey: 'hub.project.red_ridge.title',
      descKey: 'hub.project.red_ridge.desc',
      tier: 'multi_sector',
      conqueredCount: 0,
      totalSectors: 2,
      completed: false,
      sectorRewardCredits: 100,
      completionRewardCredits: 250,
      kpis: [],
    },
    sectors: [sector],
    selectedSector: sector,
    activeDirectives: [
      {
        id: contentId('frontline_td:directive_emergency_material'),
        localName: 'directive_emergency_material',
        kind: 'directive',
        titleKey: 'hub.pack.directive_emergency_material.title',
        descKey: 'hub.pack.directive_emergency_material.desc',
      },
    ],
    doctrineGroups: [
      {
        groupId: DOCTRINE_GROUP,
        titleKey: 'hub.doctrine_group.combat',
        equippedId: DOCTRINE_OPT,
        options: [
          {
            id: DOCTRINE_OPT,
            localName: 'doctrine_rapid_fire',
            kind: 'doctrine',
            titleKey: 'hub.pack.doctrine_rapid_fire.title',
            descKey: 'hub.pack.doctrine_rapid_fire.desc',
            unlocked: true,
          },
        ],
      },
    ],
    isReadOnly: false,
    hasPendingOffer: false,
    onExitFocus: vi.fn(),
    onSelectSector: vi.fn(),
    onSelectProjectById: vi.fn(),
    onEquipDoctrine: vi.fn(),
    onOpenContracts: vi.fn(),
    onDeploy: vi.fn(),
    ...overrides,
  };
}

describe('WarTableFocusHud markup', () => {
  beforeEach(() => {
    useOverlayStore.getState().reset();
    useWarTableStore.getState().reset();
    useWarTableStore.getState().setIntel(buildIntel());
    useWarTableStore.getState().enterFocus(SECTOR_PROTO);
  });

  it('renders Galaxy mode mission tree, loadout wing, quick deploy, and enter tactical CTA', () => {
    const html = renderToStaticMarkup(<WarTableFocusHud {...buildProps()} />);

    expect(html).toContain('data-testid="war-table-focus-hud"');
    expect(html).toContain('data-testid="wt-mode-galaxy" aria-pressed="true"');
    expect(html).toContain('data-testid="wt-planet-proto_01"');
    expect(html).toContain('data-testid="wt-planet-canyon_02"');
    expect(html).toContain('data-testid="wt-planet-citadel_03"');
    expect(html).toContain('data-testid="wt-open-contracts-btn"');
    expect(html).toContain(`data-testid="wt-slot-${DOCTRINE_GROUP}"`);
    expect(html).toContain('data-testid="hub-deploy-btn"');
    expect(html).toContain('data-testid="wt-enter-tactical-btn"');
    expect(html).not.toMatch(/data-testid="hub-deploy-btn"[^>]*disabled/);
  });

  it('renders switch-contract CTA and disables tactical mode when an other_contract planet is selected', () => {
    useWarTableStore.getState().selectPlanet(SECTOR_CITADEL);
    const html = renderToStaticMarkup(<WarTableFocusHud {...buildProps()} />);

    expect(html).toContain('data-testid="wt-switch-contract-btn"');
    expect(html).toMatch(/data-testid="wt-mode-tactical"[^>]*disabled/);
    expect(html).not.toContain('data-testid="hub-deploy-btn"');
  });

  it('renders Tactical mode POI branches, holo layer selector, and gates deploy on read-only/pending offer', () => {
    useWarTableStore.getState().setMode('tactical');
    useWarTableStore.getState().selectPoi('poi:enemy_north');

    const readyHtml = renderToStaticMarkup(<WarTableFocusHud {...buildProps()} />);
    expect(readyHtml).toContain('data-testid="wt-mode-tactical" aria-pressed="true"');
    expect(readyHtml).toContain('data-testid="wt-back-galaxy-btn"');
    expect(readyHtml).toContain('data-testid="wt-layer-composite" aria-pressed="true"');
    expect(readyHtml).toContain('data-testid="wt-layer-threat"');
    expect(readyHtml).toContain('data-testid="wt-poi-player_base"');
    expect(readyHtml).toContain('data-testid="wt-poi-enemy_north"');
    expect(readyHtml).toContain('data-testid="hub-deploy-btn"');
    expect(readyHtml).not.toMatch(/data-testid="hub-deploy-btn"[^>]*disabled/);

    const blockedHtml = renderToStaticMarkup(
      <WarTableFocusHud {...buildProps({ hasPendingOffer: true })} />,
    );
    expect(blockedHtml).toMatch(/data-testid="hub-deploy-btn"[^>]*disabled/);
  });

  it('disables Tactical mode navigation and enter button when activeProject is null', () => {
    useWarTableStore.getState().enterFocus(null);
    const html = renderToStaticMarkup(
      <WarTableFocusHud
        {...buildProps({
          activeProject: null,
          sectors: [],
          selectedSector: null,
        })}
      />,
    );

    expect(html).toMatch(/data-testid="wt-mode-tactical"[^>]*disabled/);
    expect(html).toMatch(/data-testid="wt-enter-tactical-btn"[^>]*disabled/);
    expect(html).toMatch(/data-testid="hub-deploy-btn"[^>]*disabled/);
  });

  it('prevents inert underlay base-surface Esc interceptors from swallowing top modal Esc', () => {
    const store = useOverlayStore.getState();
    const warTableCancel = vi.fn(() => true);
    const unsubWarTable = store.registerEscapeInterceptor(warTableCancel, null);

    try {
      // Open ContractsModal above WarTableFocusHud -> first Esc must pop hub-contracts, not warTableCancel.
      store.openHubOverlay('hub-contracts', { dismissible: true });
      expect(store.consumeEscape()).toBe(true);
      expect(warTableCancel).not.toHaveBeenCalled();
      expect(useOverlayStore.getState().stack).toEqual([]);

      // Back on base surface (stack empty): Esc now reaches WarTableFocusHud confirm cancel.
      expect(store.consumeEscape()).toBe(true);
      expect(warTableCancel).toHaveBeenCalledTimes(1);
    } finally {
      unsubWarTable();
    }
  });
});
