# 0081. 模拟侧经济流率、正交断电组件、迷雾战斗门控与 Phase 1 勘误

- 状态：已采纳
- 实现：已实现（注：`burstLedgers` 后已迁出为无状态 `LogisticsBurstConsumedEvent` + 客户端 `burst-rates.ts`，`refinery` 输入槽进一步下调为 `class: 'surplus'`，`pick-ray.ts` 已随 ADR 0084 改读 `tacticalBlend`）
- 日期：2026-12-06
- 决策者：wislap
- 批次：模拟底座收口与 Phase 1 勘误
- 领域：模拟
- 部分取代：0025（以模拟侧无状态稳态流率 `logistics/sim/flow-rates.ts` 配合 `LogisticsBurstConsumedEvent` 取代客户端差分估算 `client/stock-rate.ts`；引入正交 `PowerOffline` 标签解耦设施断电与武器停火；精炼厂矿石/能量输入槽现为 `class: 'surplus'`，低于 `'production'` 与 `'reserve'`）
- 部分取代：0036（补齐 `SavedSquad` 的 `cruiseSpeed`/`resupplyTarget`/`blocked` 持久化；原 `burstLedgers` 非序列化豁免已随其迁出为无状态事件而移除）
- 部分取代：0048（`BeamsLayer` 绑定模拟时钟响应 Active Pause 与倍速；消除 `demolishHover` 20Hz 2D/3D 覆写竞态与 2D 视图屋顶上方空军拾取遮挡）
- 部分取代：0049（`StockPanel` 叠加消费模拟侧稳态流率与客户端 `burst-rates.ts` 突发滑窗并统一对称舍入显示）
- 部分取代：0074（勘误 `0074` 正文与实现偏差的 `weaponSchema`/公式/扫描细节；补录 `combat.fire` 与 `squads/engage` 战争迷雾门控、`PowerOffline` 竣工即刻同步与离线设施视野硬封顶 `2`、`grants.ts` `capture_fog` 同步与默认 `visibility: 'faction'`、以及 `0078` 超时平局遥测口径注记）

## 背景

在 Phase 1（[ADR 0074](0074-combat-elevation-domain-grants-and-kpi-telemetry.md)–[ADR 0078](0078-multi-sector-balance-eval-and-kpi-calibration.md)）与 Phase 2 演进之后，模拟内核与跨阶段玩法交界暴露出五类需要以统一原语收口的问题：

1. **客户端流率估算失真**：旧 `client/stock-rate.ts` 在客户端差分库存，受运载抖动与倍速影响严重；同时模拟侧新增的 `burstLedgers` 刻意不进存档，需要明确的 [ADR 0036](0036-controller-state-save-load.md) 豁免登记。
2. **长射程与混编小队击穿战争迷雾假设**：`mortar_battery` 与混编小队打破「射程 ≤ 视野」前提，缺乏视野门控会导致自动盲打迷雾敌军并经弹道泄露落点。
3. **借壳 `PowerOutModifier` 造成无武器设施语义错位**：无武器设施（`tactical_radar`）挂载战斗 `FireRate` 修正符导致检视器误报停火、非周期拍竣工白嫖至多 19 tick 光环，且离线视野压缩位于高地/增益之前可被绕过；`grants.ts` 位于 `command` 阶段前也违背 [ADR 0027](0027-map-terrain-flowfield-movement.md) 并默认 `'all'` 跨雾泄密。
4. **精炼厂矿槽优先级倒挂与空地混编四重缺陷**：`refinery` 使用 `'production'` 矿槽会与 `power_plant` 抢矿并早于免费精炼的 `main_base` 吃矿；空地混编小队在集结吸附、域过滤、部分被堵到达/召回、测地控速及路点分桶上存在耦合缺陷。
5. **ADR 0074 / 0078 历史正文不可改写但需正式勘误**：遵循不可变历史 ADR 纪律，将源码核实后的契约口径统一沉淀在本 ADR。

## 决策

### 1. 模拟侧经济流率账本与 `burstLedgers` 非序列化豁免

- 删除旧 `client/stock-rate.ts`，由 [flow-rates.ts](../../frontend/src/features/logistics/sim/flow-rates.ts) 在模拟侧结合持续产耗（`collectActiveProductionRates`，遵循单拍 1-craft 上限与 [ADR 0020](0020-numeric-time-capacity-conventions.md) `floorDiv` 整数舍入）与滚动突发放耗窗（`burstLedgers`）计算 `LogisticsNetwork.{prodRate, consRate, netRate}`；[StockPanel.tsx](../../frontend/src/features/logistics/ui/StockPanel.tsx) 消费精确流率并以对称舍入避免 `-50 milli/s` 显示为灰色 `0/s`。
- **正式豁免（[ADR 0036](0036-controller-state-save-load.md)）**：`logistics/sim/module.ts` 的 `burstLedgers` 仅作为 HUD 衍生遥测滚动窗，绝不参与任何模拟决策或状态转移，因此**刻意不序列化**以保证读档后 `sim.hash()` 与连续运行完全一致（由 `flow-rates.test.ts` 锁定）。

### 2. 正交 `PowerOffline`、精炼厂 `'reserve'` 槽与 `grants.ts` 边界修复

- 在 [components.ts](../../frontend/src/features/logistics/sim/components.ts) 引入正交标签组件 `PowerOffline`（`'frontline_td:logistics.power_offline'`）与实时查询 `isEntityPowerOffline`；`PowerOutModifier`（`FireRate -10000`）严格限定于有武器实体。新增 `capture_fog` 系统 `frontline_td:logistics.sync_completed_power`，读取 `ConstructionCompleted` 在竣工当拍原子挂接离线态，消除 0–19 tick 漏窗。
- 视野模块（[vision/sim/module.ts](../../frontend/src/features/vision/sim/module.ts)）改读 `isEntityPowerOffline`，并在 `ctx.stat(VisionRange) + heightBonus` 之后施加无武器离线设施视野硬封顶 `POWER_OUT_FACILITY_VISION_RADIUS = 2`。
- 阵营授予（[grants.ts](../../frontend/src/features/construction/sim/grants.ts)）默认 `visibility: 'faction'` 杜绝敌方迷雾建毁广播；移出 `PlaceCommand`/`ActivateCommand` 校验前副作用，新增 `capture_fog` 系统 `frontline_td:construction.sync_grants_post`（早于 `tick_state` 与 `vision.recompute`）并仅在已受理的 `CancelCommand` 拆除含 `factionGrant` 建筑后即时同步；同步补齐 `CancelCommand` 的 `ctx.has(Faction, id)` 与 `!ctx.has(Ruin, id)` 守卫（[ADR 0040](0040-entity-id-reuse-component-reads.md)）。
- [structures.ts](../../frontend/src/content/frontline_td/structures.ts) 将 `refinery` 的 `ore` 与 `energy` 输入槽设为 `class: 'reserve'`，确保 `power_plant`（`'production'`）优先拿矿、基线余矿由 `main_base` 免费精炼，精炼厂专注承接中后期盈余产能。
- [summary.ts](../../frontend/src/modes/assault/summary.ts) 的 `powerOutEntityTicks` 与 `structuresAlive` 统一挂接 `OPERATIONAL_EXCLUDE` 并改读 `PowerOffline`，避免拆除中或施工中残壳污染合同 KPI。

### 3. 战争迷雾战斗门控、混编小队闭环与战局客户端时钟/交互

- [sim-registry.ts](../../frontend/src/app/sim-registry.ts) 向 `createCombatModule` 注入 `visible: vision.api.visible`；[combat/sim/buckets.ts](../../frontend/src/features/combat/sim/buckets.ts)、[combat/sim/module.ts](../../frontend/src/features/combat/sim/module.ts) 与 [squads/sim/engage.ts](../../frontend/src/features/squads/sim/engage.ts) 统一通过多格 `isTargetVisible` 对索敌、目标保持与接敌实施迷雾门控，并补齐 `ctx.isPendingDespawn` 守卫消除同拍取消伪战损。
- 混编小队与移动系统收口：[steer.ts](../../frontend/src/features/movement/sim/steer.ts) 在停步/守位清理 `waypointQueue` 并按 `(cls, tier, cellKey)` 分桶路点；`SquadsGather` 吸附受阻目标保留敌军预警线；`engage.ts` 按 `Weapon.targetDomains` 过滤空间域；`orders.ts` 消除 `RETARGET_PERIOD` 状态卡死并按可达子集判定到达与召回；`transit.ts` 分移动类计算测地控速；[state.ts](../../frontend/src/features/squads/sim/state.ts) 完整序列化 `cruiseSpeed`、`resupplyTarget`、`blocked`。
- 客户端表现与拾取对齐：[BeamsLayer.tsx](../../frontend/src/features/combat/render/BeamsLayer.tsx) 经 `advanceSimClockMs` 绑定模拟时钟（Active Pause 冻结、倍速同步）；[RoadWorksLayer.tsx](../../frontend/src/features/construction/render/RoadWorksLayer.tsx) 与 [RoadLayer.tsx](../../frontend/src/features/logistics/render/RoadLayer.tsx) 正确旋转几何并传入 `ramps`；[ghost-sync.ts](../../frontend/src/features/construction/ui/ghost-sync.ts) 停止 20Hz 2D 覆盖 3D `demolishHover`；[pick-ray.ts](../../frontend/src/features/selection/ui/pick-ray.ts) 在 `info2d > 0.3` 下优先命中建筑屋顶上方的空军单位。

### 4. ADR 0074 与 ADR 0078 正式勘误（不改写历史正文）

- **ADR 0074 勘误**：
  1. `weaponSchema` 实际契约：`targetDomains` 默认值为 `'ground'`（非 `'both'`）；`delivery` 为必填字段（非可选默认 `'instant'`）；`status` 强度字段名为 `valueBp`（非 `magnitudeBp`）。
  2. 伤害与射程公式实证：高地射程加成按浮点 `Math.max(0, srcH - dstH) * elevationRangePerLevel` 计算（无 `floor`）；固定护甲 10% 保底作用于 `DamageTaken` 折算后伤害并经整数 `floorDiv(rawDamage, 10)` 取整（非原始伤害 `ceil`）；`ballistic` 范围溅射经 ECS `ctx.query` 线性扫描（非分桶网格）。
  3. 后续补强项：状态效果按高强度/延长持续时间保强覆盖；`combat/sim/status.ts` 去重延迟到期调度；`combat/sim/inspect.ts` 对 `UnderConstruction` 隐藏武器弹药行。
- **ADR 0078 勘误**：
  1. 离线对拍超时平局时，原 `matches.ts` 因未发出终局 `MatchSummaryChannel` 返回 `powerOutEntityTicks: null`，并非「零断电平局」；现 [matches.ts](../../frontend/eval/balance/matches.ts) 已在超时平局路径显式采集并按 `matchWon = false` 评估 KPI，且动态解析合同项目并加固 `parseArgs`。
  2. 黄金哈希随确定性规则修复演进属正常预期，具体当前值以 [match-smoke.scenario.test.ts](../../frontend/eval/match-smoke.scenario.test.ts) 与提交说明为准，不再在 ADR 正文中重复固化易变哈希（[ADR 0061](0061-doc-abstraction-and-tuning-records.md)）。

## 后果

- **正面**：迷雾战术纵深闭合（迫击炮与小队须依赖侦察/雷达开雾）；供电、光环、精炼厂、混编小队与模拟时钟表现均收敛为单一正交原语；`0074`/`0078` 文档与实现彻底对齐。
- **代价**：模拟确定性基线随上述规则修复更新（黄金哈希在同批次随因果注释更新）；`capture_fog` 阶段增加两个轻量同步系统（`logistics.sync_completed_power`、`construction.sync_grants_post`），每拍开销可忽略。
