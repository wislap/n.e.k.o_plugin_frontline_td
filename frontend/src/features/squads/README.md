# squads

## 职责
编队指挥：把移动单位编成 squad，在 `orders` 阶段错峰运行 AI，维护持久阵型槽位与巡航控速。成员驱动只通过 movement 的 `MoveIntent`（含显式 `slots`）/`StopIntent`/`FormationGuideIntent`，从不直写
`MoveTarget` 或 `FormationGuide`。

## 公开接口
- `protocol.ts`：命令 `squads.create / assign / disband / set_strength / order(guard|advance, append) / gather`，事件 `SquadsLaunched`，快照通道
  `SquadsChannel`（己方全量含路径点与阵型，敌方公开视图：集结点、launchTick、目标与存储路径）。
- `sim/index.ts`：`createSquadsModule(deps)`。
- `rules/`：`gatheringThreats` / `routedThreats` / `arrowSpots` / `bannerThreat` 与纯阵型布局 `computeFormationLayout` 等。
- `render/`：`squadsSceneLayers`（ThreatsLayer 敌方预警与 CommandOrderLayer 己方全息轨迹/凹包阵地/拖拽朝向预览/悬停槽位透视，`selectRepresentativePreviewClass` 选代表预览移动类，卸载释放
  GPU 资源）；
- `ui/`：`squadsHudPanels`、`squadsCanvasIntents`、`usePauseCommandStore`（含单调 `revision`）、`squadsMinimapMarks`。导出全表见
  [exports.md](../../../../docs/generated/exports.md) 与 [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- `SquadMember { squad }`（内部组件，本模块写）。
- 模块状态 `Map<squadId, Squad>` + 单调计数器，随存档完整序列化（含 `cruiseSpeed`/`resupplyTarget`/`blocked`，ADR 0036 / ADR 0081），状态键 `frontline_td:squads`。

## 不变量
- `SquadsCreate`/`SquadsAssign` 先完整校验所有句柄；assign 前先退出原小队；玩家直接 `MoveCommand` 把成员移出小队（读 `MoveOrdered`）。
- 空小队下次更新删除；集结中小队保留到 `launchTick`，非空则发射并发 `SquadsLaunched`。`SquadsGather` 先对受阻目标格吸附再寻路生成 `squad.route`（优先地面移动类），保证敌方预警线完整（ADR 0081）。
- 空地跨移动类混编按移动类分组探测、按类计算测地控速与拆分发令（`groupByMoveClass`/`emitMoveByClass`）；`advance` 部分移动类被堵时分流可达子集并豁免被堵成员走失召回，阻挡目标按可达组转打障碍建筑（ADR 0075 / ADR 0081）。
- 交战拆分与迷雾门控：`engage` 经 `VisibilityQuery` 多格视野检查，且按活跃成员 `Weapon.targetDomains` 过滤空间域（对地单位不追空军）；射程内有敌成员停火、其余推进（ADR 0074 / ADR 0081）。
- 补给按四级多类可达性选格并排除有效覆盖区外停机滞留成员（ADR 0066 / ADR 0068）；无电池全员永不进 `resupplying`；`idle` 订单不触发走失召回。
- 增援补进缺编最大同阵营小队（平局取最小 id）；敌方通道视图经 `VisibilityQuery` 过滤（ADR 0039）。
- 槽位持久：同目标只对缺失/早停成员增量补发，减员超阈值或目标变更才重建；`SquadsOrder`/`SquadsGather` 置 `immediate` 次拍即动。

## 对应设计
- [ADR 0023](../../../../docs/adr/0023-grid-layers-groups-commands-rng-runtime-limits.md)、
  [ADR 0034](../../../../docs/adr/0034-squads.md)、
  [ADR 0036](../../../../docs/adr/0036-controller-state-save-load.md)、
  [ADR 0039](../../../../docs/adr/0039-vision-fog-of-war.md)、
  [ADR 0040](../../../../docs/adr/0040-entity-id-reuse-component-reads.md)、
  [ADR 0054](../../../../docs/adr/0054-squad-leader-anchor-role-formations-and-cruise-sync.md)、
  [ADR 0057](../../../../docs/adr/0057-geodesic-distance-cruise-pacing-and-immediate-squad-orders.md)、
  [ADR 0059](../../../../docs/adr/0059-damped-aperture-locomotion-mixed-cohesion-and-surround-arcs.md)、
  [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)、
  [ADR 0066](../../../../docs/adr/0066-supply-triage-cascading-coverage-and-power-blackout.md)、
  [ADR 0068](../../../../docs/adr/0068-energy-blackout-hard-stop-and-stranded-squad-isolation.md)、
  [ADR 0073](../../../../docs/adr/0073-command-waypoints-trajectory-and-motion-prediction.md)、
  [ADR 0074](../../../../docs/adr/0074-combat-elevation-domain-grants-and-kpi-telemetry.md)、
  [ADR 0075](../../../../docs/adr/0075-air-movement-layer-visuals-and-tactical-content-pack.md)、
  [ADR 0081](../../../../docs/adr/0081-sim-flow-rates-power-offline-fow-combat-and-p1-errata.md)。
- [game_design.md §4.7](../../../../docs/design/game_design.md#47-我方小队)（小队玩法）。
