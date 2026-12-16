# combat

## 职责
负责生命、命中与武器：战争迷雾门控目标获取（最小射程、空地空间域与地面攻击者高地加成）与开火、`instant`/`homing`/`ballistic` 投送与范围溅射、定额护甲/破甲与 `slow`/`armor_shred` 受击状态、能源消耗、伤害结算、死亡事件与实体清理。

## 公开接口
- `sim/index.ts`：`createCombatModule(options?)`（可注入 `heightAt`、`energyCargo` 与 `visible: VisibilityQuery`，ADR 0081）返回 `CombatModule`（附加
  `nearestHostile`/`inWeaponReach`/`weaponRange`）；导出 `Health`/`Weapon`/`Targetable`、`healthFraction`、`FireRate` 及部件工厂。
- `protocol.ts`：六项 `StatDef`——`FireRate`、`AttackDamage`、`DamageTaken`、`WeaponShotCost`、`WeaponRange`、`MaxHealth`（ADR 0067）；空间域/投送/状态常量、
  `DamageIntent`/`HealIntent`、`CombatShot`/`CombatImpacted`/`CombatDied` 与检查器契约。
- `content.ts`：`weaponSchema`（`targetDomains` 默认 `'ground'`、`delivery` 必填、`status.valueBp`、`audio.fire` 开火音色提示等，ADR 0074 / ADR 0081 / ADR 0085）。
- `render/`：`combatSceneLayers`（`BeamsLayer` 绑定模拟时钟 `advanceSimClockMs` 响应 Active Pause 与倍速，渲染射线、实时追踪导弹与抛物线溅射环，ADR 0075 / ADR 0081）。
- `ui/`：`CombatSection`（血量/装填/弹药与能量库存）、`createCombatAudioContribution`。导出全表见 [exports.md](../../../../docs/generated/exports.md) 与
  [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- `Health`、`Weapon`、`StatusTimers { slowUntil, shredUntil }`、`StatusSlowModifier`、`StatusArmorShredModifier`（本模块 `claimWriter`）；
  `Targetable { radius, domain, armor }`（spawn 烘入、归属本模块、ADR 0047）。
- 检查器 `frontline_td:combat`（对 `UnderConstruction` 隐藏武器信息）。

## 不变量
- `Health.max` 随 `MaxHealth` 按比例缩放且不复活；`bindStat` 按组件过滤归因（ADR 0067）。
- `combat.fire` 排除 `OPERATIONAL_EXCLUDE` 与 `ctx.isPendingDespawn` 实体，目标须通过 `targetDomains`、`minRange` 与多格 `VisibilityQuery` 视野门控（非全知阵营不可盲打迷雾，ADR
  0081）；地面攻击者获高地射程加成并叠加在 `WeaponRange` 外；分桶网格在 `movement` 前懒重建、`combat_intent` 开火前按移动后坐标重建（ADR 0040）。
- [空间索引](sim/buckets.ts)每次重建时记录各桶是否只含一个阵营。单阵营桶先整体判断阵营关系，混合桶仍按原顺序逐个查询。所有保留的候选仍检查待移除状态和组件归属。
- `homing`/`ballistic` 经 `ctx.schedule('frontline_td:combat.impact')` 在 `combat_intent` 到期结算并发射命中事件 `CombatImpacted`（零 AoE 弹道仅直击命中时发射）；`homing` 发射者死亡后仍可命中，`ballistic` 按精确 `aoeRadius`
  对落点范围敌军溅射（ADR 0021 / ADR 0074 / ADR 0085）。
- 伤害经 `DamageTaken` 折算后扣有效护甲并保留 10% 保底（`floorDiv`，最低 `1` 毫血）；受击状态与能耗延迟在伤害结算后应用，状态按保强覆盖且去重调度 `combat.status_expire`（ADR 0081）。
- 有消耗武器与 `energyDrain` 经 `ConsumeIntent` 扣槽；`BeamsLayer` 仅两端不可见时隐藏（ADR 0039）；`CombatDied` 在 cleanup 先被移动与建造读取，本模块最后 despawn，绝无友伤。

## 对应设计
- [ADR 0011](../../../../docs/adr/0011-projectile-effect-composition.md)、
  [ADR 0021](../../../../docs/adr/0021-scheduled-effects-entity-relations.md)、
  [ADR 0031](../../../../docs/adr/0031-combat-modifiers-inspect.md)、
  [ADR 0039](../../../../docs/adr/0039-vision-fog-of-war.md)、
  [ADR 0040](../../../../docs/adr/0040-entity-id-reuse-component-reads.md)、
  [ADR 0047](../../../../docs/adr/0047-component-ownership-manifest.md)、
  [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)、
  [ADR 0066](../../../../docs/adr/0066-supply-triage-cascading-coverage-and-power-blackout.md)、
  [ADR 0067](../../../../docs/adr/0067-global-stat-curves-modifier-and-unlock-domains.md)、
  [ADR 0074](../../../../docs/adr/0074-combat-elevation-domain-grants-and-kpi-telemetry.md)、
  [ADR 0075](../../../../docs/adr/0075-air-movement-layer-visuals-and-tactical-content-pack.md)、
  [ADR 0081](../../../../docs/adr/0081-sim-flow-rates-power-offline-fow-combat-and-p1-errata.md)、
  [ADR 0085](../../../../docs/adr/0085-procedural-web-audio-pipeline-and-contributions.md) 与
  [audio.md](../../../../docs/specs/audio.md)。
