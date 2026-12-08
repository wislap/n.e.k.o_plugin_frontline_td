# construction

## 职责
负责建筑与道路工程的放置与生命周期：蓝图预订、放置校验、工地材料需求、建造/拆除进度、取消退款、废料与废墟实体、`UpgradeLinksCommand` 链路升级项目、`RoadSegment` 分段施工、拆除视效及运营建筑阵营授予。

## 公开接口
- `sim/index.ts`：`createConstructionModule(db, terrain, logistics, opts)`（注入 `structureParts`/`starts`/`neutralRuins` 等）；`structureStateOf`；
  `Structure`/`Core`。
- `protocol.ts`：三项 `StatDef`——`BuildSpeed`、`BuildCost`、`SalvageRate`（ADR 0067）；
  `PlaceCommand`/`ActivateCommand`/`DeactivateCommand`/`CancelCommand`/`UpgradeLinksCommand`、`ConstructionCompleted`、`StructuresChannel`、
  `SalvageChannel`/`RoadWorksChannel` 与等待/状态码。
- `rules/index.ts`：`checkFootprint`/`checkRange`、`FOOTPRINT_CODES`/`RANGE_CODES`、`makePlacementView`（迷雾安全占位且排除空中单位）/`evaluateFootprintCells`、
  取消分类与退款规则。
- `content.ts`：结构基础字段、`BUILD_CATEGORIES`、`STRUCTURE_SILHOUETTES`/`STRUCTURE_GLYPHS`。
- `render/index.ts`：`constructionSceneLayers`（共享 4 槽位工业 PBR 建筑与钢边混凝土底座、战略远景/俯视屋顶徽章、重建蓝图、HP、RoadWorks、Ghost 预览、拆除覆盖与爆环 `DemolishOverlayCache`）、
  `createSilhouetteGeometries`/`disposeSilhouetteGeometries`、`renderStructureThumbnails`（同步离屏 `AgX` 4 槽位+底座烘焙特例，ADR 0082 / ADR 0084）。
- `ui/index.tsx`：`createConstructionHudPanels`、`constructionInspectorSubjects`、`constructionCanvasIntents`、
  `usePausePlanStore`/`findPausedPlacementAt`、`subscribeGhostSync`（保留 3D 拆除悬停，ADR 0081）。
- 导出全表见 [exports.md](../../../../docs/generated/exports.md) 与 [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- `Structure`（含 `paidCostBp: 'u32'`）、`Construction`（毫工进度）、`Blueprint`、`Core`：本模块 `claimWriter`。
- `Salvage`/`Ruin`/`RoadSegment`：spawn 挂载、经 `ownComponent` 声明归属（ADR 0047）。
- 认领 kernel `UnderConstruction` 写权，并在创建建筑/蓝图/路段时烘入 `SubjectTags`；工地与建成建筑立即 `setBlocked` 占地。
- 序列化状态：`frontline_td:construction.reservations`、`frontline_td:construction.road_projects`。

## 不变量
- 所有命令先校验再改动（ADR 0027）：`unexplored` 先于地形/矿点硬拒，灰雾可放蓝图，直建与开工须实时视野；`CancelCommand` 须校验 `ctx.has(Faction, id)` 且非 `Ruin`（ADR 0040 / ADR 0081）。
- `Blueprint` 支持激活/休眠双向切换并缓存 `waitingReason`；直放遇 `units_in_way` 落等待蓝图；客户端与模拟 `moversInside` 均忽略 `ignoresBlockers` 空中单位（ADR 0075）。
- 暂停草案进 `usePausePlanStore`（含单调 `revision`），恢复时确定性刷出；建造进度受已交付材料封顶，`paidCostBp` 锁定拆除返还上限。
- 运营中且未断电（`!isEntityPowerOffline`）建筑的 `factionGrant` 经单一写者域 `frontline_td:construction.structure_grants` 聚合，按 `(faction, kind.id)` 同型唯一去重、默认
  `visibility: 'faction'` 防迷雾泄密；由 `capture_fog` 系统 `construction.sync_grants_post` 与已受理的 `CancelCommand` 即时同步（ADR 0074 / ADR 0081）。
- `capture` 结构战毁或取消生成 `Ruin`；`UpgradeLinksCommand` 逐段铺路并校验上游节点。

## 对应设计
- [ADR 0012](../../../../docs/adr/0012-construction-as-entity.md)、
  [ADR 0027](../../../../docs/adr/0027-map-terrain-flowfield-movement.md)、
  [ADR 0038](../../../../docs/adr/0038-outposts-ruins-capture-exclusion.md)、
  [ADR 0039](../../../../docs/adr/0039-vision-fog-of-war.md)、
  [ADR 0040](../../../../docs/adr/0040-entity-id-reuse-component-reads.md)、
  [ADR 0047](../../../../docs/adr/0047-component-ownership-manifest.md)、
  [ADR 0067](../../../../docs/adr/0067-global-stat-curves-modifier-and-unlock-domains.md)、
  [ADR 0069](../../../../docs/adr/0069-construction-lifecycle-pause-plan-rebuild-and-capture.md)、
  [ADR 0074](../../../../docs/adr/0074-combat-elevation-domain-grants-and-kpi-telemetry.md)、
  [ADR 0075](../../../../docs/adr/0075-air-movement-layer-visuals-and-tactical-content-pack.md)、
  [ADR 0081](../../../../docs/adr/0081-sim-flow-rates-power-offline-fow-combat-and-p1-errata.md)、
  [ADR 0082](../../../../docs/adr/0082-webgpu-tsl-render-pipeline-and-tooling-guardrails.md)、
  [ADR 0084](../../../../docs/adr/0084-unified-hdr-industrial-battle-rendering-and-denoised-topdown.md)。
- [architecture.md §6.10](../../../../docs/design/architecture.md#610-建造)。
