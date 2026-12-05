# combat

## 职责
负责生命、命中与武器：目标获取（最小射程、空地空间域与地面攻击者高地加成）与开火、
`instant`/`homing`/`ballistic` 投送与范围溅射、定额护甲/破甲与 `slow`/`armor_shred`
受击状态、能源消耗、伤害结算、死亡事件与实体清理。

## 公开接口
- `sim/index.ts`：`createCombatModule(options?)`（可注入 `heightAt`
  与 `energyCargo`）返回 `CombatModule`（附加 `nearestHostile`/`inWeaponReach`/
  `weaponRange`）；导出 `Health`/`Weapon`/`Targetable`、
  `healthFraction`、`FireRate` 及部件工厂 `unitParts`/`structureParts`/`roadSegmentParts`。
- `protocol.ts`：六项 `StatDef`——`FireRate`、`AttackDamage`、`DamageTaken`、
  `WeaponShotCost`、`WeaponRange`、`MaxHealth`（ADR 0067）；空间域/投送/状态常量、
  `DamageIntent`/`HealIntent`、`CombatShot`/`CombatDied` 事件与检查器契约。
- `content.ts`：`weaponSchema`（range/minRange/delivery/projectileSpeed/aoeRadius/
  targetDomains/damage/armorPierceBp/status/energyDrain/cooldown/cost）。
- `render/`：`combatSceneLayers`（`BeamsLayer` 消费 `combat.shot`，渲染
  `instant` 射线、`homing` 追踪尾迹与 `ballistic` 抛物线及 AoE 溅射环，ADR 0075）。
- `ui/`：`CombatSection`（血量/装填/弹药）。导出全表见
  [exports.md](../../../../docs/generated/exports.md) 与
  [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- `Health`、`Weapon`、`StatusTimers { slowUntil, shredUntil }`（本模块写）；
  `Targetable { radius, domain, armor }`（spawn 烘入、归属本模块、ADR 0047）。
- 检查器 `frontline_td:combat`（血量/武器/目标）。

## 不变量
- `Health.max` 随 `MaxHealth` 修饰符按比例缩放并保底不复活；`bindStat` 按组件过滤归因（ADR 0067）。
- `combat.fire` 查询带 `OPERATIONAL_EXCLUDE`，目标过滤 `targetDomains` 与 `minRange`；
  地面攻击者获高地射程加成 `+min(2, (attackerH-targetH)*0.5)`（`attackerH > targetH` 时每级 `+0.5` 格、上限 `+2` 格），叠加在 `WeaponRange` 之外。
  分桶网格在 `movement` 前懒重建并在 `combat_intent` 开火前按移动后坐标重建（ADR 0040 / ADR 0045）。
- `homing`/`ballistic` 经 `ctx.schedule('frontline_td:combat.impact')` 在 `combat_intent` 到期结算；
  `homing` 发射者死亡后仍可命中，`ballistic` 按精确 `aoeRadius` 对落点范围敌军溅射（`aoeRadius = 0` 时严格单体直击落点目标，ADR 0021 / ADR 0074）。
- 伤害先经 `DamageTaken` 曲线缩放，再扣有效护甲 `floor(armor*(10000-pierceBp)/10000)`（保留缩放后伤害的 `10%` 保底，最低 `1` 毫血）；
  `status` 挂载 `MoveSpeed`/`DamageTaken` 修饰符并调度 `combat.status_expire`，含同 tick 重施保护与保强覆盖（持续时间与减益强度均取更强值）。
- 有消耗武器与 `energyDrain` 均通过 `ConsumeIntent` 扣减单格货槽；`BeamsLayer` 仅两端不可见时隐藏（ADR 0039）。
- `CombatDied` 在 cleanup 先被移动与建造读取，本模块最后 despawn；绝无友伤。

## 对应设计
- [ADR 0011](../../../../docs/adr/0011-projectile-effect-composition.md)、
  [ADR 0021](../../../../docs/adr/0021-scheduled-effects-entity-relations.md)、
  [ADR 0031](../../../../docs/adr/0031-combat-modifiers-inspect.md)、
  [ADR 0039](../../../../docs/adr/0039-vision-fog-of-war.md)、
  [ADR 0040](../../../../docs/adr/0040-entity-id-reuse-component-reads.md)、
  [ADR 0045](../../../../docs/adr/0045-second-review-conventions.md)、
  [ADR 0047](../../../../docs/adr/0047-component-ownership-manifest.md)、
  [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)、
  [ADR 0065](../../../../docs/adr/0065-third-review-remediation-and-agent-guardrails.md)、
  [ADR 0066](../../../../docs/adr/0066-supply-triage-cascading-coverage-and-power-blackout.md)、
  [ADR 0067](../../../../docs/adr/0067-global-stat-curves-modifier-and-unlock-domains.md)、
  [ADR 0074](../../../../docs/adr/0074-combat-elevation-domain-grants-and-kpi-telemetry.md)、
  [ADR 0075](../../../../docs/adr/0075-air-movement-layer-visuals-and-tactical-content-pack.md)。
