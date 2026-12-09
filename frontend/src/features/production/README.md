# production

## 职责
建筑生产：按结构种类的配方把输入货物转换为输出货物或轮换生成单位；货物经物流 `ConsumeIntent`/`DepositIntent` 结算，单位产出经 `SpawnIntent` 转交 units 生成，并向物流流率账本汇报持续产耗。

## 公开接口
- `sim/index.ts`：`createProductionModule(db)`、`structureParts`（为带 `producer` 配方的结构注入 `Producer`）、`collectActiveProductionRates`（遵循单拍 1-craft
  上限与整数 `floorDiv` 舍入，供 `logistics` 流率账本汇总，ADR 0020 / ADR 0081）。
- `protocol.ts`：`ProductionSpeed`（`linear` 曲线，ADR 0067）；`PRODUCTION_INSPECTOR_ID` 与
  `PRODUCTION_STATES`/`ProductionInspection`/`ProductionStateName`。
- `ui/`：`ProductionSection`（ADR 0062 检视器生产小节）。
- `content.ts`：`producerSchema`（`inputs`/`outputs` + `time` 秒；可选 `unitOutput` 轮换表与 `ramp` 阶梯周期表；支持无输入配方如 `hive`）。
- 导出全表见 [exports.md](../../../../docs/generated/exports.md) 与 [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- `Producer { kind, progress, cycle }`（本模块 `claimWriter` 拥有并写入）；`progress` 以毫工记录周期进度，`cycle` 为 `unitOutput` 轮换索引。

## 不变量
- 系统每 tick 运行于 `construction` 阶段，排除 `UnderConstruction`（查询同时带 `Faction`/`Producer`/`InWorld`/`CargoStore`，ADR 0040）。
- 生产步进由 `ctx.stat(ProductionSpeed, id, MILLI)` 驱动；`ProductionSpeed <= 0` 时不耗料也不推进。
- 无输入配方不耗货即可持续运转；有输入配方须输入足额且输出 export 槽有余量才开工（先发 `ConsumeIntent` 扣料再推进）。
- 单位配方开工与扣料前先经 `ctx.isUnlocked(faction, unitKind.requiresUnlock)` 门控；多单位轮换表 `unitOutput` 经
  `pickUnlockedUnit` 跳过未解锁项，仅全表未解锁时汇报 `'locked'`（ADR 0067）。
- 货物完工发 `DepositIntent` 于下拍 `logistics.resolve` 入账；单位完工发 `SpawnIntent` 于同拍 `capture_fog` 由 units 生成并推进 `cycle`。

## 对应设计
- [ADR 0020](../../../../docs/adr/0020-numeric-time-capacity-conventions.md)、
  [ADR 0025](../../../../docs/adr/0025-logistics-model.md)、
  [ADR 0030](../../../../docs/adr/0030-logistics-implementation.md)、
  [ADR 0035](../../../../docs/adr/0035-assault-mode-director-victory.md)、
  [ADR 0040](../../../../docs/adr/0040-entity-id-reuse-component-reads.md)、
  [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)、
  [ADR 0067](../../../../docs/adr/0067-global-stat-curves-modifier-and-unlock-domains.md)、
  [ADR 0081](../../../../docs/adr/0081-sim-flow-rates-power-offline-fow-combat-and-p1-errata.md)。
- [client-hud-input.md](../../../../docs/specs/client-hud-input.md)（检视器契约与暂停规划交互）。
