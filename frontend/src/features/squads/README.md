# squads

## 职责
编队指挥：把移动单位编成 squad，在 `orders` 阶段错峰运行 AI，
维护持久阵型槽位与巡航控速。成员驱动只通过 movement 的
`MoveIntent`（含显式 `slots`）/`StopIntent`/`FormationGuideIntent`，
从不直写 `MoveTarget` 或 `FormationGuide`。

## 公开接口
- `protocol.ts`：命令 `squads.create / assign / disband /
  set_strength / order(guard|advance, append) / gather`，事件
  `SquadsLaunched`，快照通道 `SquadsChannel`（己方全量含路径点与阵型，
  敌方公开视图：集结点、launchTick、目标与存储路径）。
- `sim/index.ts`：`createSquadsModule(deps)`。
- `rules/`：`gatheringThreats` / `routedThreats` / `arrowSpots` /
  `bannerThreat` 与纯阵型布局 `computeFormationLayout` 等。
- `render/`：`squadsSceneLayers`（ThreatsLayer 敌方预警与
  CommandOrderLayer 己方 S1 全息轨迹 / 贴障凹包全息阵地 / 右键拖拽朝向预览 /
  L0-L2 个体异常与悬停槽位连线透视，卸载释放 GPU 资源）；
  `ui/`：`squadsHudPanels`、`squadsCanvasIntents`、`usePauseCommandStore`、
  `squadsMinimapMarks`（敌方威胁路径与己方 `own_orders` 路线）。导出全表见
  [exports.md](../../../../docs/generated/exports.md) 与
  [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- `SquadMember { squad }`（内部组件，本模块写）。
- 模块状态 `Map<squadId, Squad>` + 单调计数器，随存档序列化，
  状态键 `frontline_td:squads`。

## 不变量
- `SquadsCreate`/`SquadsAssign` 先完整校验所有句柄：任一句柄无效、非己方
  或非带正速度 `Mover` 单位即整条命令拒绝（`invalid_units`）；assign 前
  先退出原小队；玩家直接 `MoveCommand` 把成员移出小队（读 `MoveOrdered`）。
- 空小队下次更新删除；集结中小队保留到 `launchTick`，若到时仍为空则直接
  删除且不发 `SquadsLaunched`，非空则发射（不受补给阻塞）并发 `SquadsLaunched`。
- guard：锁定半径内敌对目标后追击，超出牵引范围则放弃返回；
  到达 advance 目标点自动转 guard。
- 交战拆分：射程内有敌的成员停火（StopIntent），其余推进；
  目标漂移重取只在 engaging 生效。
- `squad.route` 在 gather 时沿 pathing 下降沿生成有界长度折线，仅作场景与
  小地图威胁情报展示；实际行军仍跟随流场与走廊链。advance 目标不可达时
  转打最近可达敌对建筑（排除废墟），摧毁后重新评估。
- 补给：成员平均能量低于阈值撤向己方覆盖格（优先对本移动类可通行且
  `resupplyCovered` 连通主网或有储备之格，ADR 0066），回到高位再复原
  命令；全员无电池永不进 resupplying；存在活跃成员时，排除有效覆盖区外
  移速归零的停机滞留成员以防锁死（ADR 0068），全员停机则回退全量成员。idle 订单不触发走失召回。
- 增援：新出生单位补进缺编最大的同阵营小队，平局取最小 id。
- 敌方通道视图经 `VisibilityQuery` 过滤：质心可见或为集结/路线
  推进才出现（ADR 0039）。
- 混编小队统一用重型档求目标与控速（防分道），纯标准小队用
  标准档；`SquadsOrder`/`SquadsGather` 置 `immediate` 次拍即动。
- 槽位持久：同目标只对缺失/早停成员增量补发，预留已定槽位
  占地；减员超过阈值或目标变更才整体重建。

## 对应设计
- [ADR 0023](../../../../docs/adr/0023-grid-layers-groups-commands-rng-runtime-limits.md)、
  [ADR 0034](../../../../docs/adr/0034-squads.md)、
  [ADR 0039](../../../../docs/adr/0039-vision-fog-of-war.md)、
  [ADR 0040](../../../../docs/adr/0040-entity-id-reuse-component-reads.md)、
  [ADR 0054](../../../../docs/adr/0054-squad-leader-anchor-role-formations-and-cruise-sync.md)、
  [ADR 0057](../../../../docs/adr/0057-geodesic-distance-cruise-pacing-and-immediate-squad-orders.md)、
  [ADR 0059](../../../../docs/adr/0059-damped-aperture-locomotion-mixed-cohesion-and-surround-arcs.md)、
  [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)、
  [ADR 0066](../../../../docs/adr/0066-supply-triage-cascading-coverage-and-power-blackout.md)、
  [ADR 0068](../../../../docs/adr/0068-energy-blackout-hard-stop-and-stranded-squad-isolation.md)、
  [ADR 0073](../../../../docs/adr/0073-command-waypoints-trajectory-and-motion-prediction.md)。
- [game_design.md §4.7](../../../../docs/design/game_design.md#47-我方小队)
  （小队玩法）。
