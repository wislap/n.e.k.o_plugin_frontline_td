# 0074. 正交战斗原语、高地与空地空间域、运营建筑阵营授予及无雾泄 KPI 遥测

- 状态：已采纳
- 实现：已实现
- 日期：2026-12-04
- 决策者：wislap
- 批次：Milestone A 底层正交原语底座
- 领域：模拟
- 部分取代：0008（伤害管线接入定额护甲与破甲下限、受击状态修饰符与能源消耗意图）
- 部分取代：0010（补齐高地射程/视野规则及 `ground`/`air` 空间域划分与派生标签）
- 部分取代：0011（武器扩展为 `instant`/`homing`/`ballistic` 三类投送、最小射程、范围溅射、`targetDomains`、状态效果与能耗打击）
- 部分取代：0014（新增运营建筑 `factionGrant` 声明式阵营解锁与修饰符授予，由 `construction` 单一写者聚合进 kernel 阵营域）
- 部分取代：0021（kernel 延迟调度队列接入首批生产消费者：`frontline_td:combat.impact` 与 `frontline_td:combat.status_expire`）
- 部分取代：0038（空中单位不参与据点占领，`canCapture` 排除空域单位）
- 部分取代：0039（视野计算加入高地视野半径加成与停电设施视野封顶，详见 ADR 0081）
- 部分取代：0071（`MatchSummaryChannel` 扩充无雾泄 KPI 遥测字段：`powerOutEntityTicks`、`interceptedCycles`、`peakUnitsAlive`、`capturesByTag`）

## 背景

在完成局外指挥中心与多槽位存档底座（[ADR 0071](0071-meta-foundation-hub-lifecycle-and-local-saves.md)）及战术路径点可视化（[ADR 0073](0073-command-waypoints-trajectory-and-motion-prediction.md)）后，要支撑后续防空与空军体系、多样化防御塔（如导弹、迫击炮、压制塔）、科技枢纽建筑与星际合约 KPI 结算，必须先在模拟底层补齐 4 组缺口：

1. **战斗维度缺失正交组合**：[ADR 0011](0011-projectile-effect-composition.md) 约定的延迟投送、范围溅射与状态效果尚未实现，缺乏 `minRange`、`targetDomains`、定额护甲/破甲与 `energyDrain`。
2. **高地规则与空地域尚未接入**：[ADR 0010](0010-terrain-model-sector-flowfields.md) 约定的“高度进入射程与视野规则”及空地可攻击性缺失；单位/建筑尚无显式 `domain` 标识与派生标签。
3. **运营建筑尚无阵营能力授予闭环**：[ADR 0014](0014-data-driven-boundaries.md) 与 [ADR 0067](0067-global-stat-curves-modifier-and-unlock-domains.md) 需要建筑只在“运营中（非 `UnderConstruction`）”才授予解锁与阵营修正值，且被摧毁后立刻失效。
4. **对局结算缺少关键 KPI 遥测**：`MatchSummaryChannel` 需要记录停电耗时、断链周期、峰值在场单位与按标签占领数，同时严禁引入会泄露战争迷雾信息的细粒度击杀统计。

## 决策

### 1. 正交战斗原语（`combat` + `kernel` 调度队列）

- **内容 Schema（`features/combat/content.ts`、`features/units/content.ts`、`content/resolve-structures.ts`）**：
  - `weaponSchema` 新增可选字段：`minRange`、`delivery`（`'instant' | 'homing' | 'ballistic'`，默认 `'instant'`）、`projectileSpeed`、`aoeRadius`、`targetDomains`（`'ground' | 'air' | 'both'`，默认 `'both'`）、`armorPierceBp`（默认 `0`）、`status`（`{ kind: 'slow' | 'armor_shred', magnitudeBp, duration }`）与 `energyDrain`。
  - `unitSchema` 新增 `domain`（`'ground' | 'air'`，默认 `'ground'`）与 `armor`（默认 `0`）；结构默认 `domain = 'ground'` 并支持可选 `armor`。loader 派生写入 `frontline_td:domain.ground` / `frontline_td:domain.air` 主题标签。
- **延迟投送与落点结算（[ADR 0021](0021-scheduled-effects-entity-relations.md)）**：
  - `instant` 保持即时发出 `DamageIntent` 与效果意图；`homing` / `ballistic` 按距离与 `projectileSpeed` 计算确定性飞行 tick（最小 1 tick），调用 `ctx.schedule('frontline_td:combat.impact', { phase: 'combat_intent', delayTicks, payload })` 写入可序列化调度队列。
  - `homing` 锁定合法目标句柄追踪，开火发射后即使发射者中途死亡仍确定性命中；`ballistic` 锁定发射瞬间地标（`targetX`, `targetY`），到期在 `combat_intent` 阶段通过分桶网格收集敌对目标（按 `aoeRadius` 溅射或单体命中），且 `BeamsLayer` 对 `DamagePayload` / `ShotPayload` 新增可选字段保持向后兼容。
- **定额护甲、破甲下限、状态修饰符与能源消耗**：
  - 受伤结算按公式 `effectiveArmor = floor(targetArmor * (10000 - clamp(armorPierceBp, 0, 10000)) / 10000)` 扣减，同时保留 `10%` 基础伤害保底（即不低于 `ceil(damage * 1000 / 10000)`，最低 `1` 毫血，并沿用 `DamageTaken` 双曲抗性曲线）。
  - 命中附带 `status` 时，在受击实体挂接具名修饰符（`slow` 作用于 `MoveSpeed` `mult_bp`、`armor_shred` 作用于 `DamageTaken` `rate_bp`），写入 `StatusTimers { slowUntil, shredUntil }` 并调度 `frontline_td:combat.status_expire`（`resolve` 阶段）。同类效果重复命中只刷新 `until` 与调度到期，并用同 tick 过期-重施保护避免误删刚刷新的状态。
  - `energyDrain` 由攻击命中后读取配置中注入的 `CombatOptions.energyCargo` 发出 `ConsumeIntent`，抽空目标货槽中的能源货物。

### 2. 高地射程/视野与空地空间域（`combat`、`vision`、`capture`）

- **空间域常量与目标过滤**：`combat/protocol.ts` 定义 `DOMAIN_GROUND = 0`、`DOMAIN_AIR = 1` 与掩码 `DOMAIN_MASK_*`；`Targetable` 扩展 `{ radius, domain, armor }`。`findNearest` 与开火判定统一过滤 `targetDomains` 与 `minRange`。
- **高地射程加成**：`createCombatModule(options?: CombatOptions)` 接收 `heightAt?: (x, y) => number`；仅对 `domain === DOMAIN_GROUND` 的攻击者生效（空中单位不吃高地差加成），当攻击者所处整数格高度大于目标（地面攻击点或目标格）时，获得 `min(2, floor((attackerH - targetH) * 0.5))`（换算为 `0.5/阶`，上限 `+2` 格）的射程加成，与 `WeaponRange` 对数曲线叠加后参与射程判定与 `inWeaponReach`。
- **高地视野加成**：`vision` 的 `createVisionModule` 地形参数支持可选 `heights?: Uint8Array`；在 `stampSightDiscs` 中若视野源所在格高度 `cellH > 0`，向最终视野半径追加 `+min(2, floor(cellH / 2))` 格加成。
- **占领排除规则**：`createCaptureModule(db, options?)` 新增 `CaptureOptions.canCapture?: (ctx, entityId) => boolean`，由 `app/sim-registry.ts` 注入为仅允许地面单位（`Targetable.domain === DOMAIN_GROUND`）推进与占领废墟，彻底解耦 `capture` 对 `combat` 的双向依赖。

### 3. 运营建筑阵营授予（`construction` 单一写者聚合）

- `structureSchema` 新增 `factionGrant?: { unlocks?: ContentId[], modifiers?: FactionModifierSpec[] }`；[ADR 0067](0067-global-stat-curves-modifier-and-unlock-domains.md) 的拓扑半径静态不变式（`footprint`、`exclusion`、`connect`、`service`）严格保持不受动态修饰符影响。
- `construction` 模块通过独立域 `'frontline_td:construction.structure_grants'` 在 `command` 阶段（`structuralRevision()` O(1) 快路径脏检查）与 `PlaceCommand` / `ActivateCommand` 入口前即时调用 `syncGrants`，按各阵营**当前运营中且非 `UnderConstruction`** 的建筑聚合写入 `ctx.setFactionUnlocks` 与 `ctx.setFactionModifiers`；建造未完工或仅存蓝图时不生效，建筑一旦损毁立即失效并同步清除。

### 4. 无雾泄 KPI 遥测（`protocol/match-summary.ts` & `modes/assault/summary.ts`）

- `FactionMatchSummary` 新增 4 项遥测：
  - `powerOutEntityTicks`：己方带电实体累计断电实体-tick 数；
  - `interceptedCycles`：己方物流链路存在被截断的物流调度周期数（经 `LogisticsModule.hadInterceptedLink(faction)` 暴露窄查询）；
  - `peakUnitsAlive`：己方单局最高同时在场单位峰值；
  - `capturesByTag`：按废墟结构标签（如 `kind.*`、`domain.*`）累计的己方占领完成次数。
- 严格遵守 [ADR 0071](0071-meta-foundation-hub-lifecycle-and-local-saves.md) 迷雾防泄露不变式：`MatchSummaryChannel` 仅在 `ended === true` 后向结束画面发布，且绝不添加 `killsByTag` 等细粒度敌方击杀统计；累加器随模式状态确定性序列化与读档还原。

## 后果

- 底层 4 类正交模拟能力全部落地且不改变客户端既有 `Instant` 弹道视觉层向后兼容契约；ADR 0021 的 kernel 延迟队列正式进入生产链路，从“待定与暂缓”清单毕业。
- 新增 `domain.ground` 派生标签、高地射程/视野规则（`proto_01` 等带高低差地形）及 KPI 累加器导致模拟状态哈希变化，已验证两次重跑与读档还原确定性一致，并更新了黄金哈希：
  - `frontend/src/features/movement/sim/determinism.test.ts`：`GOLDEN_HASH` 更新为 `a9289511e52bea44`。
  - `frontend/eval/match-smoke.scenario.test.ts`：`GOLDEN_HASH` 更新为 `23a170491231b41c`。
- 后续里程碑（防空/空军单位与炮塔内容包、多样化武器库、星际合约多关组 KPI 结算与科研/实践点数双货币）可直接通过纯内容数据与 Meta 编译层组合消费上述原语，无需再改写战斗与占领核心循环。
