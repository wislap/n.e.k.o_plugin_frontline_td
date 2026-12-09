# terrain

## 职责
解析并持有地图地形数据：地表类型、高度、坡道与动态阻挡覆盖层（建筑等占格）。
可通行性由本模块统一并入单档（1×1）`passable`/`stepCost` 并经 `rules/` 共享只读
`PassabilityGridView`；动态阻挡覆盖层仅在仿真内经 `builder.state` 序列化，不向客户端广播。

## 公开接口
- `sim/index.ts`：`createTerrainModule(grid, surfaces, classes?)` → `{ module, api }`；
  `createTerrainApi` → `TerrainApi`（扩展 `PassabilityGridView`，提供
  `ignoresBlockers`/`ignoresHeight`/`separationLayer`、按移动类查询 `speedBpAt(x,y,cls)`、
  `setBlocked` 仅在实际变化格回调、`onBlockedChange` 供 pathing 与 logistics 失效重算）。
- `protocol.ts`：网格层 ID 常量（height/surface，及仅作兼容测试保留的 blocked）。
- `content.ts`：surface（含仅渲染提示 `SurfaceVisual`）/movementClass/map schema 与 `decodeMap`。
- `rules/index.ts`：`heightStepPassable`、`spiralOffsets`、单档 anchor 工具、共享只读
  `PassabilityGridView` 与走廊/直线/孔径/吸附纯函数原语（客户端与仿真共享）。
- `render/index.ts`：`terrainSceneLayers`（ADR 0062 场景层注册：`TerrainMesh` 将场内
  5 层高度混合 PBR、`4×` 超采样生物群系/SDF、焊接斜角崖壁与 `4×4` 河床、物理 TSL 水面，
  与周界自适应 `340m` 地质界外区（`512×512` 法线/自阴影/AO 与波纹岩肌图集）拆分为两套
  `createThemedTerrainMaterial` 实例以严守 WebGPU `<= 16` 采样纹理上限；`ScatterLayer`
  生成矿晶/岩石/次表面透射草木并淡出装饰草花），
  `readTerrainHeights`（GameCanvas 读取高度）、`warmTerrainPbrAtlas`（启动预热 PBR 图集）。
- `ui/`：`terrainInspectorSubjects`（ADR 0062 检视器主题：`cell`/
  `cell_unexplored` 地形格检视）、`terrainMinimapRasters`（ADR 0062 小地图
  栅格：基础地形着色）。
- 导出全表见 [exports.md](../../../../docs/generated/exports.md) 与
  [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- 网格层 `frontline_td:terrain.height`（u8）、`frontline_td:terrain.surface`（u16）。
- 模块状态 `frontline_td:terrain.blocked_overlay`（仅仿真内序列化，不外泄至快照层）。

## 不变量
- 8 邻居边规则：等高可通，或高差为 1 且较低格为坡道（带 `ignoresHeight` 能力标记的
  空中移动类跳过高度差限制）；对角步要求四条正交腿均可通行；`ignoresBlockers`
  移动类可飞越建筑动态阻挡层，普通移动类按阻挡层不可通行（ADR 0075）。
- 统一单档（1×1）净空锚点模型；高度与地表不可变；`setBlocked` 在 tick 中途
  （`command`/`cleanup`/`construction`）立即更新阻挡覆盖层并经 `onBlockedChange` 通知失效。

## 对应设计
- [architecture.md §6.8](../../../../docs/design/architecture.md#68-地形模型)。
- [ADR 0010](../../../../docs/adr/0010-terrain-model-sector-flowfields.md)、
  [ADR 0027](../../../../docs/adr/0027-map-terrain-flowfield-movement.md)、
  [ADR 0052](../../../../docs/adr/0052-terrain-clearance-tiers-and-smooth-flow-gradients.md)、
  [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)、
  [ADR 0063](../../../../docs/adr/0063-field-visual-pipeline-hud-and-camera-evolution.md)、
  [ADR 0075](../../../../docs/adr/0075-air-movement-layer-visuals-and-tactical-content-pack.md)、
  [ADR 0084](../../../../docs/adr/0084-unified-hdr-industrial-battle-rendering-and-denoised-topdown.md)。
