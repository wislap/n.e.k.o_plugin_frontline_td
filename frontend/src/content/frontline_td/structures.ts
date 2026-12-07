// Base-pack structures: main base is the faction warehouse, the station
// is a mid-range relay with the largest vehicle pool, the supply depot
// extends coverage and holds reserves. Miner, power plant and ammo
// factory are the batch-C producers; the turret is the base defence.
import { contentId } from '../../core/index';

export const structures = [
  {
    id: contentId('frontline_td:main_base'),
    vision: 12,
    footprint: { w: 4, h: 4 },
    visual: { height: 1.6, silhouette: 'hq_citadel', glyph: 'core_star' },
    hp: 1000,
    core: true,
    // Not buildable: start structures only (no `build` block).
    node: { connect: 24, service: 12, vehicles: 20, warehouse: true },
    stores: [
      // Energy generation feeds the warehouse for free via self-attach.
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 500,
        class: 'reserve',
        export: true,
        ratePerSecond: 2,
      },
      // Surplus priority so power_plant ('production') gets first claim on
      // scarce ore and Stage B never treats this refining input as a node reserve.
      {
        cargo: contentId('frontline_td:ore'),
        capacity: 10,
        class: 'surplus',
      },
      {
        cargo: contentId('frontline_td:material'),
        capacity: 20,
        class: 'production',
        export: true,
      },
    ],
    // Refines ore into material while it sits in the warehouse.
    producer: {
      inputs: { 'frontline_td:ore': 1 },
      outputs: { 'frontline_td:material': 1 },
      time: 1,
    },
  },
  {
    id: contentId('frontline_td:station'),
    vision: 6,
    footprint: { w: 2, h: 2 },
    visual: { height: 0.9, silhouette: 'rail_hub', glyph: 'relay_arrows' },
    hp: 200,
    build: {
      cost: { 'frontline_td:material': 20 },
      time: 6,
      demolishTime: 3,
      salvageBp: 5000,
      category: 'logistics',
    },
    node: { connect: 20, service: 4, vehicles: 8 },
    stores: [
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 400,
        class: 'reserve',
      },
    ],
  },
  {
    id: contentId('frontline_td:supply_depot'),
    vision: 10,
    footprint: { w: 2, h: 2 },
    visual: { height: 1.0, silhouette: 'twin_depot', glyph: 'supply_cross' },
    hp: 300,
    build: {
      cost: { 'frontline_td:material': 30 },
      time: 8,
      demolishTime: 3,
      salvageBp: 5000,
      category: 'logistics',
    },
    node: { connect: 10, service: 10, vehicles: 3 },
    stores: [
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 100,
        class: 'reserve',
      },
      {
        cargo: contentId('frontline_td:ammo'),
        capacity: 100,
        class: 'reserve',
      },
    ],
  },
  {
    id: contentId('frontline_td:outpost'),
    vision: 14,
    visionLandmark: true,
    footprint: { w: 3, h: 3 },
    visual: { height: 1.5, silhouette: 'octagon_fort', glyph: 'fort_shield' },
    hp: 800,
    // Outposts are never built: they start enemy-owned, become ruins on
    // death and are re-captured into fresh sites (no build cost → the
    // rebuild site is time-only progress).
    node: { connect: 10, service: 10, vehicles: 3 },
    stores: [
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 100,
        class: 'reserve',
      },
      {
        cargo: contentId('frontline_td:ammo'),
        capacity: 100,
        class: 'reserve',
      },
    ],
    exclusion: 12,
    capture: { radius: 4, seconds: 30, rebuildSeconds: 20 },
  },
  {
    id: contentId('frontline_td:miner'),
    vision: 4,
    footprint: { w: 2, h: 2 },
    visual: { height: 1.1, silhouette: 'drill_rig', glyph: 'drill_tri' },
    hp: 250,
    requiresDeposit: contentId('frontline_td:ore'),
    build: {
      cost: { 'frontline_td:material': 15 },
      time: 5,
      demolishTime: 3,
      salvageBp: 5000,
      category: 'production',
    },
    stores: [
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 10,
        class: 'production',
      },
      {
        cargo: contentId('frontline_td:ore'),
        capacity: 20,
        class: 'production',
        export: true,
      },
    ],
    // 0.2 energy -> 1 ore every 2 s.
    producer: {
      inputs: { 'frontline_td:energy': 0.2 },
      outputs: { 'frontline_td:ore': 1 },
      time: 2,
    },
  },
  {
    id: contentId('frontline_td:power_plant'),
    vision: 4,
    footprint: { w: 3, h: 3 },
    visual: { height: 1.4, silhouette: 'reactor_pair', glyph: 'power_bolt' },
    hp: 250,
    build: {
      cost: { 'frontline_td:material': 30 },
      time: 8,
      demolishTime: 3,
      salvageBp: 5000,
      category: 'production',
    },
    stores: [
      {
        cargo: contentId('frontline_td:ore'),
        capacity: 10,
        class: 'production',
      },
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 50,
        class: 'production',
        export: true,
      },
    ],
    // 1 ore -> 5 energy every 2 s.
    producer: {
      inputs: { 'frontline_td:ore': 1 },
      outputs: { 'frontline_td:energy': 5 },
      time: 2,
    },
  },
  {
    id: contentId('frontline_td:ammo_factory'),
    vision: 4,
    footprint: { w: 3, h: 3 },
    visual: { height: 1.3, silhouette: 'foundry_press', glyph: 'ammo_diamond' },
    hp: 250,
    build: {
      cost: { 'frontline_td:material': 30 },
      time: 10,
      demolishTime: 3,
      salvageBp: 5000,
      category: 'production',
    },
    stores: [
      {
        cargo: contentId('frontline_td:material'),
        capacity: 10,
        class: 'production',
      },
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 10,
        class: 'production',
      },
      {
        cargo: contentId('frontline_td:ammo'),
        capacity: 40,
        class: 'production',
        export: true,
      },
    ],
    // 1 material + 1 energy -> 2 ammo every 2 s.
    producer: {
      inputs: { 'frontline_td:material': 1, 'frontline_td:energy': 1 },
      outputs: { 'frontline_td:ammo': 2 },
      time: 2,
    },
  },
  {
    id: contentId('frontline_td:turret'),
    vision: 9,
    footprint: { w: 1, h: 1 },
    visual: { height: 1.2, silhouette: 'turret_mount', glyph: 'reticle' },
    hp: 150,
    build: {
      cost: { 'frontline_td:material': 25 },
      time: 6,
      demolishTime: 3,
      salvageBp: 5000,
      category: 'military',
    },
    stores: [
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 20,
        class: 'lifeline',
        ratePerSecond: -0.1,
      },
      {
        cargo: contentId('frontline_td:ammo'),
        capacity: 60,
        class: 'lifeline',
      },
    ],
    // Kinetic: 8-cell reach, 6 damage every 0.4 s, 1 ammo per shot (ground defense).
    weapon: {
      range: 8,
      damage: 6,
      cooldown: 0.4,
      delivery: 'instant',
      targetDomains: 'ground',
      cost: { cargo: contentId('frontline_td:ammo'), amount: 1 },
    },
  },
  {
    id: contentId('frontline_td:tactical_radar'),
    requiresUnlock: contentId('frontline_td:unlock.tactical_radar'),
    vision: 18,
    footprint: { w: 2, h: 2 },
    visual: { height: 1.5, silhouette: 'radar_dish', glyph: 'radar_wave' },
    hp: 220,
    build: {
      cost: { 'frontline_td:material': 40 },
      time: 8,
      demolishTime: 3,
      salvageBp: 5000,
      category: 'logistics',
    },
    stores: [
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 20,
        class: 'lifeline',
        ratePerSecond: -0.15,
      },
    ],
    factionGrant: {
      modifiers: [
        // Log (scaleBp 5000, pivotBp 10000): +3500 bp -> +15.0% vision range.
        { stat: contentId('frontline_td:vision.range'), op: 'rate_bp', value: 3500 },
        {
          stat: contentId('frontline_td:combat.weapon_range'),
          op: 'rate_bp',
          // Log (scaleBp 5000, pivotBp 10000): +2215 bp -> +10.0% ground weapon range.
          value: 2215,
          tags: [contentId('frontline_td:domain.ground')],
        },
      ],
    },
  },
  {
    id: contentId('frontline_td:cryo_tower'),
    requiresUnlock: contentId('frontline_td:unlock.cryo_tower'),
    vision: 9,
    footprint: { w: 1, h: 1 },
    visual: { height: 1.3, silhouette: 'cryo_pylon', glyph: 'cryo_flake' },
    hp: 160,
    build: {
      cost: { 'frontline_td:material': 30 },
      time: 7,
      demolishTime: 3,
      salvageBp: 5000,
      category: 'military',
    },
    stores: [
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 30,
        class: 'lifeline',
        ratePerSecond: -0.1,
      },
    ],
    weapon: {
      range: 7.5,
      damage: 2,
      cooldown: 0.8,
      delivery: 'instant',
      targetDomains: 'both',
      status: { kind: 'slow', duration: 2.5, valueBp: 4000 },
      cost: { cargo: contentId('frontline_td:energy'), amount: 0.5 },
    },
  },
  {
    id: contentId('frontline_td:aa_battery'),
    requiresUnlock: contentId('frontline_td:unlock.aa_battery'),
    vision: 12,
    footprint: { w: 2, h: 2 },
    visual: { height: 1.4, silhouette: 'aa_launcher', glyph: 'aa_chevron' },
    hp: 200,
    build: {
      cost: { 'frontline_td:material': 35 },
      time: 8,
      demolishTime: 3,
      salvageBp: 5000,
      category: 'military',
    },
    stores: [
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 20,
        class: 'lifeline',
        ratePerSecond: -0.1,
      },
      {
        cargo: contentId('frontline_td:ammo'),
        capacity: 60,
        class: 'lifeline',
      },
    ],
    weapon: {
      range: 11,
      damage: 18,
      cooldown: 0.9,
      delivery: 'homing',
      projectileSpeed: 24,
      targetDomains: 'air',
      armorPierceBp: 3000,
      cost: { cargo: contentId('frontline_td:ammo'), amount: 1 },
    },
  },
  {
    id: contentId('frontline_td:mortar_battery'),
    requiresUnlock: contentId('frontline_td:unlock.mortar_battery'),
    vision: 10,
    footprint: { w: 2, h: 2 },
    visual: { height: 1.2, silhouette: 'mortar_pit', glyph: 'mortar_ring' },
    hp: 200,
    build: {
      cost: { 'frontline_td:material': 45 },
      time: 9,
      demolishTime: 3,
      salvageBp: 5000,
      category: 'military',
    },
    stores: [
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 20,
        class: 'lifeline',
        ratePerSecond: -0.1,
      },
      {
        cargo: contentId('frontline_td:ammo'),
        capacity: 40,
        class: 'lifeline',
      },
    ],
    weapon: {
      range: 14,
      minRange: 3.5,
      damage: 16,
      cooldown: 2.2,
      delivery: 'ballistic',
      projectileSpeed: 10,
      aoeRadius: 2.4,
      targetDomains: 'ground',
      cost: { cargo: contentId('frontline_td:ammo'), amount: 2 },
    },
  },
  {
    id: contentId('frontline_td:drone_hangar'),
    requiresUnlock: contentId('frontline_td:unlock.drone_hangar'),
    vision: 7,
    footprint: { w: 3, h: 3 },
    visual: { height: 1.3, silhouette: 'drone_pad', glyph: 'drone_wings' },
    hp: 380,
    build: {
      cost: { 'frontline_td:material': 50 },
      time: 12,
      demolishTime: 5,
      salvageBp: 5000,
      category: 'military',
    },
    stores: [
      {
        cargo: contentId('frontline_td:material'),
        capacity: 24,
        class: 'production',
      },
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 24,
        class: 'production',
      },
    ],
    producer: {
      inputs: { 'frontline_td:material': 12, 'frontline_td:energy': 14 },
      unitOutput: [contentId('frontline_td:interceptor_drone')],
      time: 14,
    },
  },
  {
    id: contentId('frontline_td:heavy_bay'),
    requiresUnlock: contentId('frontline_td:unlock.heavy_bay'),
    vision: 5,
    footprint: { w: 3, h: 3 },
    visual: { height: 1.4, silhouette: 'gantry_bay', glyph: 'gantry_bot' },
    hp: 450,
    build: {
      cost: { 'frontline_td:material': 60 },
      time: 14,
      demolishTime: 5,
      salvageBp: 5000,
      category: 'military',
    },
    stores: [
      {
        cargo: contentId('frontline_td:material'),
        capacity: 30,
        class: 'production',
      },
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 24,
        class: 'production',
      },
    ],
    producer: {
      inputs: { 'frontline_td:material': 20, 'frontline_td:energy': 15 },
      unitOutput: [contentId('frontline_td:vanguard_mech')],
      time: 18,
    },
  },
  {
    id: contentId('frontline_td:robot_factory'),
    vision: 5,
    footprint: { w: 3, h: 3 },
    visual: { height: 1.3, silhouette: 'gantry_bay', glyph: 'gantry_bot' },
    hp: 400,
    build: {
      cost: { 'frontline_td:material': 40 },
      time: 10,
      demolishTime: 5,
      salvageBp: 5000,
      category: 'military',
    },
    stores: [
      {
        cargo: contentId('frontline_td:material'),
        capacity: 20,
        class: 'production',
      },
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 20,
        class: 'production',
      },
    ],
    // 10 material + 10 energy -> 1 robot every 12 s.
    producer: {
      inputs: { 'frontline_td:material': 10, 'frontline_td:energy': 10 },
      unitOutput: [contentId('frontline_td:robot')],
      time: 12,
    },
  },
  {
    id: contentId('frontline_td:hive'),
    vision: 10,
    visionLandmark: true,
    footprint: { w: 4, h: 4 },
    visual: { height: 1.8, silhouette: 'bio_spire', glyph: 'bio_hazard' },
    hp: 3000,
    core: true,
    exclusion: 16,
    // Not buildable, no logistics node/stores: a free-running monster
    // spawner (no inputs → no attachment or energy needed).
    producer: {
      inputs: {},
      unitOutput: [
        contentId('frontline_td:crawler'),
        contentId('frontline_td:crawler'),
        contentId('frontline_td:spitter'),
        contentId('frontline_td:crawler'),
        contentId('frontline_td:crawler'),
        contentId('frontline_td:spitter'),
        contentId('frontline_td:raider'),
      ],
      time: 10,
      ramp: [
        { atSeconds: 0, seconds: 10 },
        { atSeconds: 300, seconds: 7 },
        { atSeconds: 600, seconds: 5 },
        { atSeconds: 900, seconds: 4 },
      ],
    },
  },
  {
    id: contentId('frontline_td:spire_hive'),
    vision: 10,
    visionLandmark: true,
    footprint: { w: 4, h: 4 },
    visual: { height: 1.9, silhouette: 'bio_spire', glyph: 'bio_hazard' },
    hp: 2400,
    core: true,
    exclusion: 16,
    producer: {
      inputs: {},
      unitOutput: [
        contentId('frontline_td:crawler'),
        contentId('frontline_td:wasp'),
        contentId('frontline_td:spitter'),
        contentId('frontline_td:beetle'),
        contentId('frontline_td:crawler'),
        contentId('frontline_td:raider'),
        contentId('frontline_td:wasp'),
      ],
      time: 12,
      ramp: [
        { atSeconds: 0, seconds: 12 },
        { atSeconds: 300, seconds: 9 },
        { atSeconds: 600, seconds: 7 },
        { atSeconds: 900, seconds: 6 },
      ],
    },
  },
  {
    id: contentId('frontline_td:refinery'),
    vision: 4,
    footprint: { w: 3, h: 3 },
    visual: { height: 1.35, silhouette: 'refinery_kiln', glyph: 'ingot_hex' },
    hp: 250,
    build: {
      cost: { 'frontline_td:material': 35 },
      time: 9,
      demolishTime: 3,
      salvageBp: 5000,
      category: 'production',
    },
    stores: [
      // Surplus priority so power_plant ('production') and node emergency
      // reserves ('reserve') claim ore/energy first, and refinery never draws
      // from covering nodes' emergency reserves during blackouts or trunk cuts.
      {
        cargo: contentId('frontline_td:ore'),
        capacity: 12,
        class: 'surplus',
      },
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 10,
        class: 'surplus',
      },
      {
        cargo: contentId('frontline_td:material'),
        capacity: 20,
        class: 'production',
        export: true,
      },
    ],
    // 1 ore + 0.5 energy -> 1 material every 2 s (+0.5 material/s).
    producer: {
      inputs: { 'frontline_td:ore': 1, 'frontline_td:energy': 0.5 },
      outputs: { 'frontline_td:material': 1 },
      time: 2,
    },
  },
] as const;
