# terrain

## 职责
解析并持有地图地形数据：地表类型、高度、坡道与动态阻挡覆盖层（建筑等占格）。
可通行性由本模块统一并入 `passable`/`stepCost`，支持两档净空查询；覆盖层经
`builder.state` 序列化并镜像进 `blocked` 网格层。

## 公开接口
- `sim/index.ts`：`createTerrainModule(grid, surfaces, classes?)` → `{ module, api }`；
  `createTerrainApi` → `TerrainApi`（通行/代价查询可选 `tier` 净空参数、
  `ignoresBlockers`/`ignoresHeight`/`separationLayer` 与按移动类查询 `speedBpAt(x,y,cls)`、
  `setBlocked` 仅在实际变化格回调、`onBlockedChange` 供 pathing 与 logistics 失效重算）。
- `protocol.ts`：三层网格层 ID 常量（height/surface/blocked）。
- `content.ts`：surface（含仅渲染提示 `SurfaceVisual`）/movementClass/map schema 与 `decodeMap`。
- `rules/index.ts`：`heightStepPassable`、`spiralOffsets`、净空分档规则
  （`CLEARANCE_*`、`clearanceTierForRadius`、anchor 工具；纯规则，客户端共享）。
- `render/index.ts`：`terrainSceneLayers`（ADR 0062 场景层注册：`TerrainMesh`
  含 `buildOutskirtsGeometry` 界外裙边、静态地表/动态矿床 `DataTexture` 着色器合成
  与 `ScatterLayer` 按地表视觉类型生成矿晶/岩石/灌木/草簇）、
  `readTerrainHeights`（GameCanvas 经 `app/` 注入的高度读取）。
- `ui/`：`terrainInspectorSubjects`（ADR 0062 检视器主题：`cell`/
  `cell_unexplored` 地形格检视）、`terrainMinimapRasters`（ADR 0062 小地图
  栅格：基础地形着色）。
- 导出全表见 [exports.md](../../../../docs/generated/exports.md) 与
  [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- 网格层 `frontline_td:terrain.height`（u8）、`frontline_td:terrain.surface`
  （u16）、`frontline_td:terrain.blocked`（u8，`terrain.mirror_blocked` 于
  `capture_fog` 写入）。
- 模块状态 `frontline_td:terrain.blocked_overlay`（序列化）。

## 不变量
- 8 邻居边规则：等高可通，或高差为 1 且较低格为坡道（带 `ignoresHeight` 能力标记的
  空中移动类跳过高度差限制）；对角步要求两条正交腿均可通行；`ignoresBlockers`
  移动类可飞越建筑动态阻挡层，普通移动类按阻挡层不可通行（ADR 0075）。
- 净空两档（标准档 1×1、重型档 2×2，按半径分档）；重型要求四格均在界内且
  内部边均可通行，子步代价取四格最大。
- 高度与地表不可变；`setBlocked` 在 tick 中途（`command`/`cleanup`/
  `construction`）立即更新阻挡覆盖层并经 `onBlockedChange` 通知失效。
- `terrain.mirror_blocked` 在最后阶段 `capture_fog` 将脏覆盖层镜像进
  `blocked` 快照层并清除脏标志，确保脏标志绝不跨越 tick 边界。

## 对应设计
- [architecture.md §6.8](../../../../docs/design/architecture.md#68-地形模型)。
- [ADR 0010](../../../../docs/adr/0010-terrain-model-sector-flowfields.md)、
  [ADR 0027](../../../../docs/adr/0027-map-terrain-flowfield-movement.md)、
  [ADR 0052](../../../../docs/adr/0052-terrain-clearance-tiers-and-smooth-flow-gradients.md)、
  [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)、
  [ADR 0063](../../../../docs/adr/0063-field-visual-pipeline-hud-and-camera-evolution.md)、
  [ADR 0075](../../../../docs/adr/0075-air-movement-layer-visuals-and-tactical-content-pack.md)。
