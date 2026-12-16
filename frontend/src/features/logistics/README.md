# logistics

## 职责
按阵营维护物流网络：拓扑推导（节点、链路、覆盖）、每 tick 意图结算与工地转正、车辆运力分配、资源运输、供应与正交断电状态、无状态稳态流率与突发消耗事件及检查器。

## 公开接口
- `sim/index.ts`：`createLogisticsModule(db, terrain, opts)`（可选 `healthBp` / `hasWeapon` / `producerFlow`）；`PowerOffline` /
  `isEntityPowerOffline`；`unitParts`/`structureParts`/`roadSegmentParts`/`exportStoreInit`；`LogisticsModule`。
- `protocol.ts`：三项 `StatDef`——`LogisticsLoad`、`SupplyUpkeep`、`CargoCapacity`（ADR 0067）；`CARGO_SURPLUS`、
  `SetPrioritiesCommand`、`ConsumeIntent`/`DepositIntent`、unmet 原因码、`LogisticsNetworkChannel`（稳态 `prodRate`/`consRate`/`netRate` 与己方在世断电计数 `powerOfflineCount`）、
  `LogisticsBurstConsumedEvent`、`SERVICE_LAYER_ID`/`ROAD_LAYER_ID`、`LOGISTICS_INSPECTOR_ID`。
- `content.ts`：货物、store、node 与全局配置 schema（含 `emptySpeedBp`、`roadLevels`、`'surplus'` 档位）、`lowestBuildableRoadLevel`。
- `rules/index.ts`：纯道路选路与链路键归一辅助（`extendRoute` / `nearestLink` / `linkKey` / `sameKey` / `linkIndices`）。
- `render/`：`logisticsSceneLayers`（RoadLayer、LogisticsOverlay、RoadToolLayer）。
- `ui/`：`logisticsHudPanels`（StockPanel 经内部 `burst-rates.ts` 叠加客户端 5s 突发流率 / RoadPanel）、
  `logisticsCanvasIntents`、`logisticsMinimapRasters`、`createLogisticsAudioContribution`、`LogisticsSection`、道路选路辅助（`useRoadToolStore` / `submitRoadOrder` / `nearestLink`）。
- 导出全表见 [exports.md](../../../../docs/generated/exports.md) 与 [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- `CargoStore`（含 `baseCap0..3`/`syncedEpoch`）、`SiteStore`、`PowerOffline`（正交设施断电标签，ADR 0081）、
  `EnergyLowModifier`/`EnergyEmptyModifier`/`PowerOutModifier`（第三段 `mult_bp`，其中 `PowerOutModifier` 仅挂有武器实体）：本模块 `claimWriter`。
- `LogisticsNode`/`Interceptor`/`FixedAttach`：spawn 挂载、经 `ownComponent` 声明归属（ADR 0047）。
- 网格层：`frontline_td:logistics.road`（全局）、`frontline_td:logistics.service`（按阵营）。
- 序列化状态：`frontline_td:logistics.state`、`frontline_td:logistics.roads`。

## 不变量
- 经 `onAfterStructural` 与 `logistics.resolve` 无状态同步 `CargoCapacity`（工地/回收/路段免疫）：首次 `SLOT_SPAWN_FILLED` 填满并清标志，此后严守货物守恒（ADR 0067）；工地竣工即时将
  `SiteStore` 转为 `CargoStore`。
- `logistics.allocate` 周期拍按 `SupplyUpkeep` 缩放负速率并按 `LogisticsLoad` 执行生命线分诊、主干优先与储备兜底（Stage B 严格排除 `CARGO_RESERVE`/`CARGO_SURPLUS` 需求与 `SLOT_EXPORT` 源槽）、
  回收级联及能量修正（ADR 0066/0067）；`capture_fog` 系统 `logistics.sync_completed_power` 监听 `ConstructionCompleted` 原子挂接 `PowerOffline`（ADR 0081）。
- 电量耗尽硬停止：`emptySpeedBp = -10000` 归零第三段乘区，速度加成无法复活断电单位（ADR 0068）；`LogisticsNode` 半径严格静态。
- 模拟侧流速账本（`flow-rates.ts`）保持完全无状态，仅汇总 `producerFlow` 与维护持续速率；突发消耗（开火弹药/受击能耗，不含已计入稳态 `producerFlow` 的生产投料）按阵营迷雾发射
  `LogisticsBurstConsumedEvent`，由客户端 5s 滑动窗口聚合叠加至 `StockPanel`（保持 `sim.hash()` 与读档完全确定，ADR 0036 / ADR 0081）。
- 每方向由上游付费；满额拦截链路自动绕行并归因 `UNMET_INTERCEPTED`；数量统一用整数 milli；派生拓扑不序列化、阻挡变更或读档后按需重算；道路 `pave` 只升不降，选择存 `RoadLinkKey`。

## 对应设计
- [ADR 0013](../../../../docs/adr/0013-modifier-pipeline.md)、
  [ADR 0025](../../../../docs/adr/0025-logistics-model.md)、
  [ADR 0030](../../../../docs/adr/0030-logistics-implementation.md)、
  [ADR 0036](../../../../docs/adr/0036-controller-state-save-load.md)、
  [ADR 0047](../../../../docs/adr/0047-component-ownership-manifest.md)、
  [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)、
  [ADR 0066](../../../../docs/adr/0066-supply-triage-cascading-coverage-and-power-blackout.md)、
  [ADR 0067](../../../../docs/adr/0067-global-stat-curves-modifier-and-unlock-domains.md)、
  [ADR 0068](../../../../docs/adr/0068-energy-blackout-hard-stop-and-stranded-squad-isolation.md)、
  [ADR 0081](../../../../docs/adr/0081-sim-flow-rates-power-offline-fow-combat-and-p1-errata.md)、
  [ADR 0085](../../../../docs/adr/0085-procedural-web-audio-pipeline-and-contributions.md)。
- [client-hud-input.md](../../../../docs/specs/client-hud-input.md)（`F3` 物流模式与 `StockPanel` 5s 突发流率平滑）、
  [audio.md](../../../../docs/specs/audio.md)（阵营断电上升沿警报音频贡献）、
  [stage-and-render.md](../../../../docs/specs/stage-and-render.md)（`LogisticsOverlay` 三层暗边 3D FUI）、
  [architecture.md §6.11](../../../../docs/design/architecture.md#611-修正值管线)。
