# pathing

## 职责
为各移动类别提供单一 `1×1` 通行寻路：按 `cls` 懒惰烘焙格子通行性、连通分量 O(1) 可达性、按目标增量展开的距离/流向场（Eikonal），以及连续方向与距离查询；同时保留 `dijkstra` 供物流图路由复用。单位移动结算在 movement，本模块只提供查询。

## 公开接口
`sim/index.ts`:
- `createPathingModule(terrain, classCount)` → `{ module, api }`
- `PathingApi`：`acquireGoal` / `releaseGoal` / `goalRefCount` /
  `reachable` / `distanceAt` / `directionAt` / `smoothDirectionAt` /
  `invalidateCells`
- `DIR_ORDER`（固定邻序）、`UNREACHABLE`、`dijkstra`（供 logistics 图路由复用）
- `rules/`：`buildKnownBlockerGrid`、`predictCorridorRoute`、`projectKnownFormationSlots`
  （复用 `terrain/rules` 共享 `PassabilityGridView` 与走廊原语的防迷雾客户端轨迹预测）
- 导出全表见 [exports.md](../../../../docs/generated/exports.md) 与
  [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- 无实体组件、无网格层。目标表（id → cell/class/refcount）经
  `builder.state` 序列化，状态键 `frontline_td:pathing.goals`。
  网格缓存、连通分量与距离场为派生数据，不序列化。

## 不变量
- 代价与队列为整数定点，Eikonal 更新只用确定性的 `Math.sqrt`；展开顺序固定
  （起点 + `DIR_ORDER`），保证确定性；单档 `1×1` 通行判据复用 `terrain/rules`。
- `reachable` 只查连通分量，不展开距离场；`directionAt` /
  `smoothDirectionAt` 返回内部复用 scratch，调用方不得长期持有。
- 距离场与队列池化并随释放/失效回收；热路径零堆分配。
- `invalidateCells` 跳过 `terrain.ignoresBlockers(cls)` 的空中槽位与流场（建筑不阻断空中航线，
  ADR 0075），回收其余地面 Eikonal 距离场、重置受影响格烘焙标志并懒惰失效连通分量；
  接线时经 `terrain.onBlockedChange` 自动触发；`ensureCellBaked` 对 `ignoresHeight` 跳过坡道高度检查。
- 状态载入时重置全部派生数据——地形覆盖层必须先于 pathing 载入
  （sim-registry 顺序）。

## 对应设计
- [architecture.md §6.8](../../../../docs/design/architecture.md#68-地形模型)
  （流场与通行性）。
- [ADR 0010](../../../../docs/adr/0010-terrain-model-sector-flowfields.md)、
  [ADR 0052](../../../../docs/adr/0052-terrain-clearance-tiers-and-smooth-flow-gradients.md)、
  [ADR 0055](../../../../docs/adr/0055-resumable-upwind-eikonal-and-component-reachability.md)、
  [ADR 0059](../../../../docs/adr/0059-damped-aperture-locomotion-mixed-cohesion-and-surround-arcs.md)、
  [ADR 0073](../../../../docs/adr/0073-command-waypoints-trajectory-and-motion-prediction.md)、
  [ADR 0075](../../../../docs/adr/0075-air-movement-layer-visuals-and-tactical-content-pack.md)。
