// Foundry tech tree, Command Academy advanced doctrines, and planet contract
// expansions for Milestone C (ADR 0076). Split from meta-packs.ts so each
// definition module remains compact and focused.
import { contentId } from '../../core/index';
import {
  AttackDamage,
  DamageTaken,
  FireRate,
  WeaponRange,
  WeaponShotCost,
} from '../../features/combat/protocol';
import { BuildCost } from '../../features/construction/protocol';
import { CargoCapacity, LogisticsLoad, SupplyUpkeep } from '../../features/logistics/protocol';
import { MoveSpeed } from '../../features/movement/protocol';
import { ProductionSpeed } from '../../features/production/protocol';
import type { CampaignProjectDef, FoundryNodeDef, ModifierPackDef } from '../meta-schema';

export const foundryNodes: readonly FoundryNodeDef[] = [
  {
    id: contentId('frontline_td:foundry.aa_battery'),
    unlockId: contentId('frontline_td:unlock.aa_battery'),
    branch: 'air_defense',
    titleKey: 'hub.foundry.node.aa_battery.title',
    descKey: 'hub.foundry.node.aa_battery.desc',
    costResearch: 40,
    prerequisites: [],
    grantsStructureId: contentId('frontline_td:aa_battery'),
  },
  {
    id: contentId('frontline_td:foundry.drone_hangar'),
    unlockId: contentId('frontline_td:unlock.drone_hangar'),
    branch: 'air_defense',
    titleKey: 'hub.foundry.node.drone_hangar.title',
    descKey: 'hub.foundry.node.drone_hangar.desc',
    costResearch: 75,
    prerequisites: [contentId('frontline_td:foundry.aa_battery')],
    grantsStructureId: contentId('frontline_td:drone_hangar'),
    grantsUnitId: contentId('frontline_td:interceptor_drone'),
  },
  {
    id: contentId('frontline_td:foundry.cryo_tower'),
    unlockId: contentId('frontline_td:unlock.cryo_tower'),
    branch: 'fire_support',
    titleKey: 'hub.foundry.node.cryo_tower.title',
    descKey: 'hub.foundry.node.cryo_tower.desc',
    costResearch: 35,
    prerequisites: [],
    grantsStructureId: contentId('frontline_td:cryo_tower'),
  },
  {
    id: contentId('frontline_td:foundry.mortar_battery'),
    unlockId: contentId('frontline_td:unlock.mortar_battery'),
    branch: 'fire_support',
    titleKey: 'hub.foundry.node.mortar_battery.title',
    descKey: 'hub.foundry.node.mortar_battery.desc',
    costResearch: 65,
    prerequisites: [contentId('frontline_td:foundry.cryo_tower')],
    grantsStructureId: contentId('frontline_td:mortar_battery'),
  },
  {
    id: contentId('frontline_td:foundry.tactical_radar'),
    unlockId: contentId('frontline_td:unlock.tactical_radar'),
    branch: 'heavy_recon',
    titleKey: 'hub.foundry.node.tactical_radar.title',
    descKey: 'hub.foundry.node.tactical_radar.desc',
    costResearch: 45,
    prerequisites: [],
    grantsStructureId: contentId('frontline_td:tactical_radar'),
  },
  {
    id: contentId('frontline_td:foundry.heavy_bay'),
    unlockId: contentId('frontline_td:unlock.heavy_bay'),
    branch: 'heavy_recon',
    titleKey: 'hub.foundry.node.heavy_bay.title',
    descKey: 'hub.foundry.node.heavy_bay.desc',
    costResearch: 80,
    prerequisites: [contentId('frontline_td:foundry.tactical_radar')],
    grantsStructureId: contentId('frontline_td:heavy_bay'),
    grantsUnitId: contentId('frontline_td:vanguard_mech'),
  },
];

export const academyDoctrines: readonly ModifierPackDef[] = [
  {
    id: contentId('frontline_td:doctrine_zero_loss_grid'),
    kind: 'doctrine',
    exclusiveGroup: contentId('frontline_td:group.logistics'),
    unlockCostPractice: 40,
    titleKey: 'hub.pack.doctrine_zero_loss_grid.title',
    descKey: 'hub.pack.doctrine_zero_loss_grid.desc',
    effects: [
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(SupplyUpkeep.id),
        op: 'rate_bp',
        value: -967,
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(CargoCapacity.id),
        op: 'rate_bp',
        value: 2000,
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(LogisticsLoad.id),
        op: 'rate_bp',
        value: 1500,
      },
    ],
  },
  {
    id: contentId('frontline_td:doctrine_armor_pierce'),
    kind: 'doctrine',
    exclusiveGroup: contentId('frontline_td:group.combat'),
    unlockCostPractice: 45,
    titleKey: 'hub.pack.doctrine_armor_pierce.title',
    descKey: 'hub.pack.doctrine_armor_pierce.desc',
    effects: [
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(AttackDamage.id),
        op: 'rate_bp',
        value: 2000,
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(WeaponRange.id),
        op: 'rate_bp',
        value: 1500,
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(WeaponShotCost.id),
        op: 'rate_bp',
        value: 527,
      },
    ],
  },
  {
    id: contentId('frontline_td:doctrine_sky_shield'),
    kind: 'doctrine',
    exclusiveGroup: contentId('frontline_td:group.aerospace'),
    unlockCostPractice: 35,
    titleKey: 'hub.pack.doctrine_sky_shield.title',
    descKey: 'hub.pack.doctrine_sky_shield.desc',
    effects: [
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(WeaponRange.id),
        op: 'rate_bp',
        value: 2500,
        tags: [contentId('frontline_td:kind.structure')],
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(FireRate.id),
        op: 'rate_bp',
        value: 1500,
        tags: [contentId('frontline_td:kind.structure')],
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(BuildCost.id),
        op: 'rate_bp',
        value: 500,
      },
    ],
  },
  {
    id: contentId('frontline_td:doctrine_drone_swarm'),
    kind: 'doctrine',
    exclusiveGroup: contentId('frontline_td:group.aerospace'),
    unlockCostPractice: 50,
    titleKey: 'hub.pack.doctrine_drone_swarm.title',
    descKey: 'hub.pack.doctrine_drone_swarm.desc',
    effects: [
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(MoveSpeed.id),
        op: 'rate_bp',
        value: 2000,
        tags: [contentId('frontline_td:domain.air')],
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(ProductionSpeed.id),
        op: 'rate_bp',
        value: 2000,
        tags: [contentId('frontline_td:kind.structure')],
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(DamageTaken.id),
        op: 'rate_bp',
        value: 527,
        tags: [contentId('frontline_td:domain.air')],
      },
    ],
  },
];

const SHARED_DIRECTIVE_POOL = [
  contentId('frontline_td:directive_emergency_material'),
  contentId('frontline_td:directive_rapid_fabrication'),
  contentId('frontline_td:directive_overclock_turbines'),
  contentId('frontline_td:directive_frontline_rangers'),
  contentId('frontline_td:directive_artillery_calibrations'),
  contentId('frontline_td:directive_expedited_capture'),
] as const;

const SHARED_MAILS = {
  onboarding: contentId('frontline_td:mail_onboarding'),
  sectorCleared: contentId('frontline_td:mail_sector_cleared'),
  sectorFailed: contentId('frontline_td:mail_sector_failed'),
  sectorDraw: contentId('frontline_td:mail_sector_draw'),
  projectComplete: contentId('frontline_td:mail_project_complete'),
} as const;

export const extraContracts: readonly CampaignProjectDef[] = [
  {
    id: contentId('frontline_td:project_sector_recon'),
    titleKey: 'hub.project.sector_recon.title',
    descKey: 'hub.project.sector_recon.desc',
    tier: 'single_sector',
    sectors: [
      {
        scenarioId: contentId('frontline_td:sector_proto_01'),
        isStart: true,
        neighbors: [],
      },
    ],
    directivePool: [...SHARED_DIRECTIVE_POOL],
    mails: SHARED_MAILS,
    sectorRewardCredits: 80,
    sectorRewardResearch: 20,
    sectorRewardPractice: 15,
    completionRewardCredits: 100,
    completionRewardResearch: 25,
    completionRewardPractice: 20,
    kpis: [
      {
        id: contentId('frontline_td:kpi.recon.ruin_survey'),
        titleKey: 'hub.kpi.recon.ruin_survey.title',
        descKey: 'hub.kpi.recon.ruin_survey.desc',
        metric: 'min_captures',
        threshold: 1,
        rewardCredits: 30,
        rewardResearch: 15,
        rewardPractice: 10,
      },
      {
        id: contentId('frontline_td:kpi.recon.force_projection'),
        titleKey: 'hub.kpi.recon.force_projection.title',
        descKey: 'hub.kpi.recon.force_projection.desc',
        metric: 'min_peak_units',
        threshold: 20,
        rewardCredits: 30,
        rewardResearch: 10,
        rewardPractice: 15,
      },
    ],
  },
  {
    id: contentId('frontline_td:project_sector_skywall'),
    titleKey: 'hub.project.sector_skywall.title',
    descKey: 'hub.project.sector_skywall.desc',
    tier: 'single_sector',
    sectors: [
      {
        scenarioId: contentId('frontline_td:sector_canyon_02'),
        isStart: true,
        neighbors: [],
      },
    ],
    directivePool: [...SHARED_DIRECTIVE_POOL],
    mails: SHARED_MAILS,
    sectorRewardCredits: 130,
    sectorRewardResearch: 30,
    sectorRewardPractice: 25,
    completionRewardCredits: 140,
    completionRewardResearch: 35,
    completionRewardPractice: 30,
    kpis: [
      {
        id: contentId('frontline_td:kpi.skywall.grid_stability'),
        titleKey: 'hub.kpi.skywall.grid_stability.title',
        descKey: 'hub.kpi.skywall.grid_stability.desc',
        metric: 'max_power_out_ticks',
        threshold: 100,
        rewardCredits: 45,
        rewardResearch: 20,
        rewardPractice: 15,
      },
      {
        id: contentId('frontline_td:kpi.skywall.convoy_guard'),
        titleKey: 'hub.kpi.skywall.convoy_guard.title',
        descKey: 'hub.kpi.skywall.convoy_guard.desc',
        metric: 'max_intercepted_cycles',
        threshold: 2,
        rewardCredits: 45,
        rewardResearch: 15,
        rewardPractice: 20,
      },
    ],
  },
];
