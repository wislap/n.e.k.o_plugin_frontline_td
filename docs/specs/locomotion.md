# 地形、寻路与集群运动现行规约（Living Spec）

> 本文为 **现行规约（Living Spec）**：随代码与规则变化就地覆盖更新，不保留历史补丁堆叠。
> 吸收归档 ADR：[0027](../adr/0027-map-terrain-flowfield-movement.md)、[0034](../adr/0034-squads.md)、[0052](../adr/0052-terrain-clearance-tiers-and-smooth-flow-gradients.md)–[0059](../adr/0059-damped-aperture-locomotion-mixed-cohesion-and-surround-arcs.md)；地形与高地基础模型见 [ADR 0010](../adr/0010-terrain-model-sector-flowfields.md) 与 [ADR 0074](../adr/0074-combat-elevation-domain-grants-and-kpi-telemetry.md)–[0075](../adr/0075-air-movement-layer-visuals-and-tactical-content-pack.md)。

## 1. 地形抽象与共享通行原语

- **格子与边**：格子维护整数高度层级、地表类型（陆地 / 浅水 / 深水等）与地表修正；不同高度层级的边不可通行（坡道除外）。城墙与建筑占格不属于地形，而是写入阻挡层。
- **单档 `1×1` 移动类别与共享规则下沉**：已裁剪 `CLEARANCE_HEAVY`（`2×2`）分档，每个 `movementClass` 维护单一 `1×1` 代价场与流场；通用通行视图与走廊原语（`PassabilityGridView`、`gridPassable` / `gridStaticPassable` / `gridStepCost`、`lineWalkableOnGrid`、`probeLateralClearance`、`computeApertureProfile`、`snapPassableCell`）已下沉至 `features/terrain/rules/{passability,corridor}.ts`，由模拟层（`pathing/sim`、`movement/sim`）与客户端（`pathing/rules`、`squads/render`）1:1 共用（含 `ignoresSurfaceSlow` 覆写与单次 `GATE_CLEAR_INSET`）。
- **空陆分离**：空中移动类通过数据配置声明跨建筑/悬崖/水体通航，按 `separationLayer` 在独立空间域与占用层运行，不参与地面据点占领。
- **迷雾安全**：快照不再发布真值 `TERRAIN_BLOCKED`；客户端预测与可达性（`features/pathing/rules/known-grid.ts`）仅依据 `StructuresChannel`、`VisionMemoryChannel` 与已下达非蓝图草稿构造 `PassabilityGridView`，客户端 A* 使用按 `stamp` 复用的 scratch 缓冲与兼容加速道路的可采纳启发式。

## 2. 迎风 Eikonal 流场与连续梯度

- **可恢复 Eikonal 求解器（`pathing/sim`）**：使用 Dial 环形桶队列按固定起点与固定 `DIR_ORDER` 求解连续距离场，支持每拍预算暂停/恢复，避免大地图或批量建墙瞬间卡顿。
- **O(1) 连通分量可达性**：阻挡变更触发局部失效与懒惰重算，小队推进/集结先做 O(1) 分量连通探针再决定近端吸附或跨墙回退。
- **三段式连续流向梯度（`smoothDirectionAt`）**：
  1. Stage 1：跨格双线性插值；
  2. Stage 2：对称中心差分；
  3. Stage 2b：贴墙单侧迎风合法邻格斜率回退（保留亚格安全门控）。

## 3. 集群运动、孔径走廊与阻尼转向

- **共享几何**：[走廊规则](../../frontend/src/features/terrain/rules/corridor.ts) 提供横向净空探测与前瞻孔径计算。生成门宽时只扣一次 `GATE_CLEAR_INSET`，后续以已扣边距的半宽计算孔径，见[回归测试](../../frontend/src/features/movement/sim/route-chain.test.ts)。
- **数据边界**：模拟侧由 [route-store](../../frontend/src/features/movement/sim/route-store.ts) 构造门宽，[route-chain](../../frontend/src/features/movement/sim/route-chain.ts) 传播宽度并平滑。客户端 [client-route](../../frontend/src/features/pathing/rules/client-route.ts) 只使用已知视图，未知区保留名义宽度，禁止读取模拟真值来对齐预览。
- **统一流域与混编协同**：`MoveIntent` 与小队按移动类别求取主干 `GoalField` 与共享走廊链，所有同层成员共享统一 `1×1` 通行判据与孔径漏斗，避免规则分叉。
- **空间 C¹ 孔径缩列脊柱**：按 `1.5` 格弧长采样 `RouteGate` 与逆向宽度漏斗，前瞻 `[arc, arc + 4.5]` 计算目标孔径并平滑；`steerApertureSpine` 按车道与横向误差引导 V 型缩列行军，不叠加额外人工降速，并在 `dist ∈ [3.8, 8.0]` 平滑渐隐至直连槽位。
- **阻尼非对称避让与传染停驻**：
  - `integrate` 将实际合法位移回写 `Velocity`，`steer` 对航向做保持标量速率的惯性滤波，避免 `separate` 推开与 `steer` 覆写正交抽动；
  - 同阵营行进中实施纵向后车让行与单侧切向滑步，到达区设置减速带与守位迟滞死区；
  - 被同阵营已落位者近距挡路且连续 3 tick 实速过低时，记录 `blockedByHolder` 并传染停驻（参与 `movement.routes` 存档往返）；到达或取消时及时释放 `FormationGuide` 与 `StopIntent`。

## 4. 小队 AI、多路径点与包抄

- **职责边界**：小队 AI 只提交移动意图（`MoveIntent` / `FormationGuideIntent`），不直接写移动底层组件；`SquadsOrder` / `SquadsGather` 下令后次 tick 立即生效，所有目标与吸附分支对比吸附后坐标；低电回撤优先选择对本移动类可达且连通主网或持有本地能量储备的有效覆盖格，到达/召回判定自动隔离停电失能成员。
- **多路径点队列**：小队与散兵支持最多 `8` 步路径点队列（`advance` / `guard`），单段指令零额外存档字段，维持既有黄金哈希。
- **弧形包抄**：交战推进调用 `projectSurroundArcSlots` 沿 15 射线射程扇弧落位，并对同射程带执行 2-opt 解交叉，确保后排向两翼包抄而非顶撞前排。
