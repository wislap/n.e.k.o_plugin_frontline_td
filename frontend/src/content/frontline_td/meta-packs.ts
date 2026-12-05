// Base-pack meta definitions: exclusive doctrine groups, temporary campaign
// directives, sector border bonuses, the Red Ridge campaign project, and
// audit mails (Contract B).
import { contentId } from '../../core/index';
import { CaptureSpeed } from '../../features/capture/protocol';
import {
  AttackDamage,
  DamageTaken,
  FireRate,
  MaxHealth,
  WeaponRange,
  WeaponShotCost,
} from '../../features/combat/protocol';
import { BuildCost, BuildSpeed } from '../../features/construction/protocol';
import { CargoCapacity, LogisticsLoad, SupplyUpkeep } from '../../features/logistics/protocol';
import { MoveSpeed } from '../../features/movement/protocol';
import { ProductionSpeed } from '../../features/production/protocol';
import { VisionRange } from '../../features/vision/protocol';
import type {
  AuditMailDef,
  CampaignProjectDef,
  DoctrineGroupDef,
  ModifierPackDef,
} from '../meta-schema';
import {
  academyDoctrines,
  extraBorderBonuses,
  extraContracts,
  foundryNodes,
} from './foundry-and-contracts';

export { foundryNodes };

export const doctrineGroups: readonly DoctrineGroupDef[] = [
  {
    id: contentId('frontline_td:group.logistics'),
    titleKey: 'hub.doctrine_group.logistics',
  },
  {
    id: contentId('frontline_td:group.combat'),
    titleKey: 'hub.doctrine_group.combat',
  },
  {
    id: contentId('frontline_td:group.aerospace'),
    titleKey: 'hub.doctrine_group.aerospace',
  },
];

export const modifierPacks: readonly ModifierPackDef[] = [
  // Doctrines: group.logistics
  {
    id: contentId('frontline_td:doctrine_heavy_hub'),
    kind: 'doctrine',
    exclusiveGroup: contentId('frontline_td:group.logistics'),
    titleKey: 'hub.pack.doctrine_heavy_hub.title',
    descKey: 'hub.pack.doctrine_heavy_hub.desc',
    effects: [
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(LogisticsLoad.id),
        op: 'rate_bp',
        value: 2500,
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
        stat: contentId(BuildSpeed.id),
        op: 'rate_bp',
        value: -1000,
      },
    ],
  },
  {
    id: contentId('frontline_td:doctrine_rapid_relay'),
    kind: 'doctrine',
    exclusiveGroup: contentId('frontline_td:group.logistics'),
    titleKey: 'hub.pack.doctrine_rapid_relay.title',
    descKey: 'hub.pack.doctrine_rapid_relay.desc',
    effects: [
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(BuildSpeed.id),
        op: 'rate_bp',
        value: 2500,
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(ProductionSpeed.id),
        op: 'rate_bp',
        value: 1500,
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(SupplyUpkeep.id),
        op: 'rate_bp',
        // Hyperbolic (capBp 20000, halfAtBp 10000): +527 bp -> +10.0% upkeep.
        value: 527,
      },
    ],
  },

  // Doctrines: group.combat
  {
    id: contentId('frontline_td:doctrine_fortified_line'),
    kind: 'doctrine',
    exclusiveGroup: contentId('frontline_td:group.combat'),
    titleKey: 'hub.pack.doctrine_fortified_line.title',
    descKey: 'hub.pack.doctrine_fortified_line.desc',
    effects: [
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(MaxHealth.id),
        op: 'rate_bp',
        value: 2000,
        tags: [contentId('frontline_td:kind.structure')],
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(DamageTaken.id),
        op: 'rate_bp',
        // Hyperbolic (capBp 20000, halfAtBp 10000): -967 bp -> -15.0% damage taken.
        value: -967,
        tags: [contentId('frontline_td:kind.structure')],
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(WeaponRange.id),
        op: 'rate_bp',
        // Log (scaleBp 5000, pivotBp 10000): +3500 bp -> +15.0% range.
        value: 3500,
        tags: [contentId('frontline_td:role.turret')],
      },
    ],
  },
  {
    id: contentId('frontline_td:doctrine_mobile_assault'),
    kind: 'doctrine',
    exclusiveGroup: contentId('frontline_td:group.combat'),
    titleKey: 'hub.pack.doctrine_mobile_assault.title',
    descKey: 'hub.pack.doctrine_mobile_assault.desc',
    effects: [
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(MoveSpeed.id),
        op: 'rate_bp',
        // Tanh (maxGainBp 10000, slopeBp 10000): +1820 bp -> +18.0% move speed.
        value: 1820,
        tags: [contentId('frontline_td:kind.unit')],
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(FireRate.id),
        op: 'rate_bp',
        value: 1500,
        tags: [contentId('frontline_td:kind.unit')],
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(CaptureSpeed.id),
        op: 'rate_bp',
        value: 2000,
      },
    ],
  },

  // Temporary campaign directives (6)
  {
    id: contentId('frontline_td:directive_emergency_material'),
    kind: 'directive',
    titleKey: 'hub.pack.directive_emergency_material.title',
    descKey: 'hub.pack.directive_emergency_material.desc',
    effects: [
      {
        kind: 'stock_delta',
        target: 'player',
        cargo: contentId('frontline_td:material'),
        delta: 120,
      },
      {
        kind: 'stock_delta',
        target: 'player',
        cargo: contentId('frontline_td:ammo'),
        delta: 40,
      },
    ],
  },
  {
    id: contentId('frontline_td:directive_rapid_fabrication'),
    kind: 'directive',
    titleKey: 'hub.pack.directive_rapid_fabrication.title',
    descKey: 'hub.pack.directive_rapid_fabrication.desc',
    effects: [
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(ProductionSpeed.id),
        op: 'rate_bp',
        value: 2500,
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(BuildSpeed.id),
        op: 'rate_bp',
        value: 2000,
      },
    ],
  },
  {
    id: contentId('frontline_td:directive_overclock_turbines'),
    kind: 'directive',
    titleKey: 'hub.pack.directive_overclock_turbines.title',
    descKey: 'hub.pack.directive_overclock_turbines.desc',
    effects: [
      {
        kind: 'stock_delta',
        target: 'player',
        cargo: contentId('frontline_td:energy'),
        delta: 150,
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(SupplyUpkeep.id),
        op: 'rate_bp',
        // Hyperbolic (capBp 20000, halfAtBp 10000): -967 bp -> -15.0% upkeep.
        value: -967,
      },
    ],
  },
  {
    id: contentId('frontline_td:directive_frontline_rangers'),
    kind: 'directive',
    titleKey: 'hub.pack.directive_frontline_rangers.title',
    descKey: 'hub.pack.directive_frontline_rangers.desc',
    effects: [
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(VisionRange.id),
        op: 'add',
        value: 1,
        tags: [contentId('frontline_td:kind.unit')],
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(MoveSpeed.id),
        op: 'rate_bp',
        // Tanh (maxGainBp 10000, slopeBp 10000): +1512 bp -> +15.0% move speed.
        value: 1512,
        tags: [contentId('frontline_td:kind.unit')],
      },
    ],
  },
  {
    id: contentId('frontline_td:directive_artillery_calibrations'),
    kind: 'directive',
    titleKey: 'hub.pack.directive_artillery_calibrations.title',
    descKey: 'hub.pack.directive_artillery_calibrations.desc',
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
        stat: contentId(WeaponShotCost.id),
        op: 'rate_bp',
        // Hyperbolic (capBp 20000, halfAtBp 10000): -588 bp -> -10.0% shot cost.
        value: -588,
      },
    ],
  },
  {
    id: contentId('frontline_td:directive_expedited_capture'),
    kind: 'directive',
    titleKey: 'hub.pack.directive_expedited_capture.title',
    descKey: 'hub.pack.directive_expedited_capture.desc',
    effects: [
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(CaptureSpeed.id),
        op: 'rate_bp',
        value: 3500,
      },
      {
        kind: 'modifier',
        target: 'player',
        stat: contentId(BuildCost.id),
        op: 'rate_bp',
        // Hyperbolic (capBp 20000, halfAtBp 10000): -588 bp -> -10.0% build cost.
        value: -588,
      },
    ],
  },

  // Border bonus packs (2)
  {
    id: contentId('frontline_td:bonus_proto_to_canyon'),
    kind: 'border_bonus',
    titleKey: 'hub.pack.bonus_proto_to_canyon.title',
    descKey: 'hub.pack.bonus_proto_to_canyon.desc',
    effects: [
      {
        kind: 'anchor_structure',
        target: 'player',
        point: 'border_south_supply',
        structure: contentId('frontline_td:supply_depot'),
      },
      {
        kind: 'stock_delta',
        target: 'player',
        cargo: contentId('frontline_td:material'),
        delta: 60,
      },
    ],
  },
  {
    id: contentId('frontline_td:bonus_canyon_to_proto'),
    kind: 'border_bonus',
    titleKey: 'hub.pack.bonus_canyon_to_proto.title',
    descKey: 'hub.pack.bonus_canyon_to_proto.desc',
    effects: [
      {
        kind: 'stock_delta',
        target: 'player',
        cargo: contentId('frontline_td:ammo'),
        delta: 40,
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
  ...academyDoctrines,
  ...extraBorderBonuses,
];

export const projects: readonly CampaignProjectDef[] = [
  {
    id: contentId('frontline_td:project_red_ridge'),
    titleKey: 'hub.project.red_ridge.title',
    descKey: 'hub.project.red_ridge.desc',
    tier: 'multi_sector',
    isDefault: true,
    sectors: [
      {
        scenarioId: contentId('frontline_td:sector_proto_01'),
        isStart: true,
        neighbors: [
          {
            targetScenarioId: contentId('frontline_td:sector_canyon_02'),
            borderBonusPackId: contentId('frontline_td:bonus_proto_to_canyon'),
          },
        ],
      },
      {
        scenarioId: contentId('frontline_td:sector_canyon_02'),
        isStart: true,
        neighbors: [
          {
            targetScenarioId: contentId('frontline_td:sector_proto_01'),
            borderBonusPackId: contentId('frontline_td:bonus_canyon_to_proto'),
          },
        ],
      },
    ],
    directivePool: [
      contentId('frontline_td:directive_emergency_material'),
      contentId('frontline_td:directive_rapid_fabrication'),
      contentId('frontline_td:directive_overclock_turbines'),
      contentId('frontline_td:directive_frontline_rangers'),
      contentId('frontline_td:directive_artillery_calibrations'),
      contentId('frontline_td:directive_expedited_capture'),
    ],
    mails: {
      onboarding: contentId('frontline_td:mail_onboarding'),
      sectorCleared: contentId('frontline_td:mail_sector_cleared'),
      sectorFailed: contentId('frontline_td:mail_sector_failed'),
      sectorDraw: contentId('frontline_td:mail_sector_draw'),
      projectComplete: contentId('frontline_td:mail_project_complete'),
    },
    sectorRewardCredits: 120,
    sectorRewardResearch: 25,
    sectorRewardPractice: 20,
    completionRewardCredits: 250,
    completionRewardResearch: 50,
    completionRewardPractice: 40,
    kpis: [
      {
        id: contentId('frontline_td:kpi.red_ridge.zero_blackout'),
        titleKey: 'hub.kpi.red_ridge.zero_blackout.title',
        descKey: 'hub.kpi.red_ridge.zero_blackout.desc',
        metric: 'max_power_out_ticks',
        threshold: 500,
        rewardCredits: 40,
        rewardResearch: 15,
        rewardPractice: 15,
      },
      {
        id: contentId('frontline_td:kpi.red_ridge.supply_integrity'),
        titleKey: 'hub.kpi.red_ridge.supply_integrity.title',
        descKey: 'hub.kpi.red_ridge.supply_integrity.desc',
        metric: 'max_intercepted_cycles',
        threshold: 12,
        rewardCredits: 40,
        rewardResearch: 15,
        rewardPractice: 15,
      },
      {
        id: contentId('frontline_td:kpi.red_ridge.rapid_clearance'),
        titleKey: 'hub.kpi.red_ridge.rapid_clearance.title',
        descKey: 'hub.kpi.red_ridge.rapid_clearance.desc',
        metric: 'max_duration_ticks',
        threshold: 18000,
        rewardCredits: 50,
        rewardResearch: 20,
        rewardPractice: 20,
      },
    ],
  },
  ...extraContracts,
];

export const mails: readonly AuditMailDef[] = [
  {
    id: contentId('frontline_td:mail_onboarding'),
    subjectKey: 'hub.mail.items.onboarding.subject',
    bodyKey: 'hub.mail.items.onboarding.body',
    senderKey: 'hub.mail.items.onboarding.sender',
  },
  {
    id: contentId('frontline_td:mail_sector_cleared'),
    subjectKey: 'hub.mail.items.sector_cleared.subject',
    bodyKey: 'hub.mail.items.sector_cleared.body',
    senderKey: 'hub.mail.items.sector_cleared.sender',
  },
  {
    id: contentId('frontline_td:mail_sector_failed'),
    subjectKey: 'hub.mail.items.sector_failed.subject',
    bodyKey: 'hub.mail.items.sector_failed.body',
    senderKey: 'hub.mail.items.sector_failed.sender',
  },
  {
    id: contentId('frontline_td:mail_sector_draw'),
    subjectKey: 'hub.mail.items.sector_draw.subject',
    bodyKey: 'hub.mail.items.sector_draw.body',
    senderKey: 'hub.mail.items.sector_draw.sender',
  },
  {
    id: contentId('frontline_td:mail_project_complete'),
    subjectKey: 'hub.mail.items.project_complete.subject',
    bodyKey: 'hub.mail.items.project_complete.body',
    senderKey: 'hub.mail.items.project_complete.sender',
  },
];
