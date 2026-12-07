# 0073. 战术指令路径点、走廊预测轨迹与小队运动可视化

- 状态：已归档（见 docs/specs/client-hud-input.md）
- 实现：已实现
- 日期：2026-12-04
- 决策者：wislap
- 批次：战术指挥与预览
- 领域：UI
- 部分取代：0034（己方 `SquadView` 新增 `waypoints`、`slots`、`heading`、`cruiseSpeed`、`resupplyTarget`、`blocked`，`SquadsOrder` 支持最多 8 步路径点队列）
- 部分取代：0048（`command` 模式下扩充 `Shift+右键` / `Ctrl+Shift+右键` 路径点追加与暂停态可撤销指令队列）

## 背景

此前在 `command` 模式下选中单位或小队后右键下达移动指令，只有短时消失的落点圈，既无法串接多段路径点，也看不到绕障预测路线、通路走廊收窄、小队终局阵型站位以及散兵群组队移动预览；且暂停期间无法离线编辑路径点队列并统一撤销。

## 决策

### 1. 右键路径点队列与黄金哈希兼容序列化

- 交互保持左键点选 / 框选、`Shift+左键` 加选不变；`command` 模式下右键语义统一为：
  - 右键：覆盖为单段推进（`advance`）；
  - `Ctrl+右键`：覆盖为单段驻守（`guard`）；
  - `Shift+右键`：追加 `advance` 路径点；
  - `Ctrl+Shift+右键`：追加 `guard` 路径点（队列上限 `MAX_SQUAD_WAYPOINTS = 8`、`MAX_UNIT_WAYPOINTS = 8`）。
- 模拟层小队（`features/squads/sim`）与散兵（`features/movement/sim`）各自维护有界路径点队列与提前切点窗口；`movement` 另暴露只读 `MoveOrdersChannel` 给客户端，不破坏 `sim.hash()`（仅序列化非空 `waypoints`，单段指令零额外存档字段）。

### 2. 防泄密客户端走廊预测与共享阵型规则

- `features/pathing/rules/client-route.ts` 的 `buildKnownBlockerGrid` 与 `predictCorridorRoute` **仅**读取 `StructuresChannel`（排除 `STATE_BLUEPRINT` / `STATE_WAITING`）、`VisionMemoryChannel` 与已下达非蓝图草稿，严禁读取真值阻挡层，防止战争迷雾泄密。
- 阵型槽位布局、排序与朝向提取至纯规则模块 `features/squads/rules/formation-layout.ts`，供模拟层与客户端终点幽灵预览共用，避免双份阵型算法漂移。

### 3. 暂停可编辑指令队列与时间序跨队列撤销

- 新增 `usePauseCommandStore` 与单调序号分配器 `client/pause-undo.ts`，暂停态下 `Right-click` / `Shift+Right-click`（含超上限提示）直接写入客户端预览草稿并在恢复时与建造队列 `usePausePlanStore` 原子冲刷；`Ctrl+Z` 按单调 `seq` 在建造草稿与指令草稿间按操作先后顺序交错撤销。

### 4. 三维 / 二维共用 S1 光学全息战术轨迹层与小地图贡献

- `features/squads/render/CommandOrderLayer.tsx` 与 `command-route-shader.ts` 在 3D 观战与 2D 战术视角下呈现 **S1 光学全息沙盘** 视觉：
  - **单次烘焙与常量世界宽度边界线**：`command-order-stream.ts` 与 `command-order-commit.ts` 在指令提交 / 预览时一次性烘焙不可变的 `BakedCorridorPlan`（含 3-tap 外围边界轨 `leftRail`/`rightRail`、纵列车道 `files[]` 与前垫 `bakedFrontPad`），行军期仅按单调推进的 `consumedArc` 对静态几何切片，并在多段路径 `li > 0` 拐点继承首段分道以防 90° 转弯跳线；外围边线统一走常量世界宽度静态丝带（`CommandRibbonPolyline`，`flowSpeed === 0`，窄口 `aperture < 0.64` 高亮琥珀色，并在迷雾/窄口切换处共享过渡顶点以零断缝呈现），同时以电光青（`#5ee3ff`）炭黑双衬中轴脊线连接多段航程。
  - **三档终点全息与预览/下令同构**：`command-order-hull.ts` 通过 `DestinationHullTier` 区分 `'committed'` / `'preview'` / `'ambient'`（左键取消选中后轨迹简化为静默主脊，并保留淡化凹包轮廓、目标菱形锚点与淡化前锋箭头，隐去边界轨/纵列/填充/槽点；单兵绘静默圆环）；`command-order-flow.ts` 通过 `emitGroupCorridorAndDestination` 统一收口多兵/小队渲染，散兵预览与回退共用有界 BFS 连通的 `collectKnownSpiralSlots`，小队预览/草案/多段共用全局方位朝向并按来路切线 `approachHeading` 计算 `computeHullBackoffFromSlots`，确保右击与自定义朝向不跳形；配合 `L0–L2` 个体信息（`command-order-individuals.ts`）呈现阻断 `×`、补给与电量预警 `⚡N`、交战拆分及个人射程弧。
  - **克制显露异常与耗时**：不可达目标按“可达段 + 红色止步横杠 + 红虚线延伸”精准拆分；迷雾后降饱和虚线；驻守仅绘 `0.26` 低透明度细虚环；路径点数字外偏防压线；`CommandOrderLayer.tsx` 通过 `selectionKey` 识别选中集合身份，保证暂停同规模切换立即可见，ETA 耗时仅在 `Shift` 规划、暂停草稿或悬停时呈现。
- `features/squads/ui/minimap.ts` 通过 `squads.own_orders` 贡献小地图电光青己方多路径点折线。

## 后果

- 玩家可在实时或暂停态以零迷雾泄密前提直观规划多段迂回包抄、预判窄口拥堵与阵型朝向，同时完整保留既定单段指令存档与确定性回放哈希。
- 客户端路由缓存与纯几何生成集中于 `command-order-geometry.ts` 与 `client-route.ts`，后续若调整阵型或新增战术指令类型，只需扩展对应 `rules/` 与渲染投影层。
