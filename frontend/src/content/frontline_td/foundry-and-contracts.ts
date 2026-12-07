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
import { VisionRange } from '../../features/vision/protocol';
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
        // Log (scaleBp 5000, pivotBp 10000): +3500 bp -> +15.0% range.
        value: 3500,
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(WeaponShotCost.id),
        op: 'rate_bp',
        // Hyperbolic (capBp 20000, halfAtBp 10000): +527 bp -> +10.0% shot cost.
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
        // Log (scaleBp 5000, pivotBp 10000): +6488 bp -> +25.0% range.
        value: 6488,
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
        // Hyperbolic (capBp 20000, halfAtBp 10000): +257 bp -> +5.0% build cost.
        value: 257,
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
        // Tanh (maxGainBp 10000, slopeBp 10000): +2027 bp -> +20.0% air move speed.
        value: 2027,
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
        threshold: 32,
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
        threshold: 300,
        rewardCredits: 45,
        rewardResearch: 20,
        rewardPractice: 15,
      },
      {
        id: contentId('frontline_td:kpi.skywall.convoy_guard'),
        titleKey: 'hub.kpi.skywall.convoy_guard.title',
        descKey: 'hub.kpi.skywall.convoy_guard.desc',
        metric: 'max_intercepted_cycles',
        threshold: 10,
        rewardCredits: 45,
        rewardResearch: 15,
        rewardPractice: 20,
      },
    ],
  },
  {
    id: contentId('frontline_td:project_sector_citadel'),
    titleKey: 'hub.project.sector_citadel.title',
    descKey: 'hub.project.sector_citadel.desc',
    tier: 'single_sector',
    sectors: [
      {
        scenarioId: contentId('frontline_td:sector_citadel_03'),
        isStart: true,
        neighbors: [],
      },
    ],
    directivePool: [...SHARED_DIRECTIVE_POOL],
    mails: SHARED_MAILS,
    sectorRewardCredits: 150,
    sectorRewardResearch: 35,
    sectorRewardPractice: 30,
    completionRewardCredits: 160,
    completionRewardResearch: 40,
    completionRewardPractice: 35,
    kpis: [
      {
        id: contentId('frontline_td:kpi.citadel.ruin_sweep'),
        titleKey: 'hub.kpi.citadel.ruin_sweep.title',
        descKey: 'hub.kpi.citadel.ruin_sweep.desc',
        metric: 'min_captures',
        threshold: 2,
        rewardCredits: 50,
        rewardResearch: 20,
        rewardPractice: 20,
      },
      {
        id: contentId('frontline_td:kpi.citadel.power_hold'),
        titleKey: 'hub.kpi.citadel.power_hold.title',
        descKey: 'hub.kpi.citadel.power_hold.desc',
        metric: 'max_power_out_ticks',
        threshold: 400,
        rewardCredits: 50,
        rewardResearch: 20,
        rewardPractice: 15,
      },
    ],
  },
  {
    id: contentId('frontline_td:project_star_belt'),
    titleKey: 'hub.project.star_belt.title',
    descKey: 'hub.project.star_belt.desc',
    tier: 'multi_sector',
    sectors: [
      {
        scenarioId: contentId('frontline_td:sector_canyon_02'),
        isStart: true,
        neighbors: [
          {
            targetScenarioId: contentId('frontline_td:sector_citadel_03'),
            borderBonusPackId: contentId('frontline_td:bonus_canyon_to_citadel'),
          },
        ],
      },
      {
        scenarioId: contentId('frontline_td:sector_citadel_03'),
        isStart: false,
        neighbors: [
          {
            targetScenarioId: contentId('frontline_td:sector_archipelago_04'),
            borderBonusPackId: contentId('frontline_td:bonus_citadel_to_archipelago'),
          },
        ],
      },
      {
        scenarioId: contentId('frontline_td:sector_archipelago_04'),
        isStart: false,
        neighbors: [],
      },
    ],
    directivePool: [...SHARED_DIRECTIVE_POOL],
    mails: SHARED_MAILS,
    sectorRewardCredits: 160,
    sectorRewardResearch: 35,
    sectorRewardPractice: 30,
    completionRewardCredits: 400,
    completionRewardResearch: 80,
    completionRewardPractice: 70,
    kpis: [
      {
        id: contentId('frontline_td:kpi.star_belt.ruin_network'),
        titleKey: 'hub.kpi.star_belt.ruin_network.title',
        descKey: 'hub.kpi.star_belt.ruin_network.desc',
        metric: 'min_captures',
        threshold: 2,
        rewardCredits: 60,
        rewardResearch: 20,
        rewardPractice: 20,
      },
      {
        id: contentId('frontline_td:kpi.star_belt.grid_lock'),
        titleKey: 'hub.kpi.star_belt.grid_lock.title',
        descKey: 'hub.kpi.star_belt.grid_lock.desc',
        metric: 'max_power_out_ticks',
        threshold: 400,
        rewardCredits: 60,
        rewardResearch: 20,
        rewardPractice: 20,
      },
      {
        id: contentId('frontline_td:kpi.star_belt.supply_shield'),
        titleKey: 'hub.kpi.star_belt.supply_shield.title',
        descKey: 'hub.kpi.star_belt.supply_shield.desc',
        metric: 'max_intercepted_cycles',
        threshold: 12,
        rewardCredits: 60,
        rewardResearch: 25,
        rewardPractice: 20,
      },
    ],
  },
];

export const extraBorderBonuses: readonly ModifierPackDef[] = [
  {
    id: contentId('frontline_td:bonus_canyon_to_citadel'),
    kind: 'border_bonus',
    titleKey: 'hub.pack.bonus_canyon_to_citadel.title',
    descKey: 'hub.pack.bonus_canyon_to_citadel.desc',
    effects: [
      {
        kind: 'anchor_structure',
        target: 'player',
        point: 'border_citadel_radar',
        structure: contentId('frontline_td:supply_depot'),
      },
      {
        kind: 'stock_delta',
        target: 'player',
        cargo: contentId('frontline_td:material'),
        delta: 80,
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(VisionRange.id),
        op: 'add',
        value: 1,
        tags: [contentId('frontline_td:kind.structure')],
      },
    ],
  },
  {
    id: contentId('frontline_td:bonus_citadel_to_archipelago'),
    kind: 'border_bonus',
    titleKey: 'hub.pack.bonus_citadel_to_archipelago.title',
    descKey: 'hub.pack.bonus_citadel_to_archipelago.desc',
    effects: [
      {
        kind: 'anchor_structure',
        target: 'player',
        point: 'border_archipelago_supply',
        structure: contentId('frontline_td:supply_depot'),
      },
      {
        kind: 'stock_delta',
        target: 'player',
        cargo: contentId('frontline_td:ammo'),
        delta: 60,
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(WeaponRange.id),
        op: 'rate_bp',
        // Log (scaleBp 5000, pivotBp 10000): +3500 bp -> +15.0% range.
        value: 3500,
        tags: [contentId('frontline_td:kind.structure')],
      },
    ],
  },
];
