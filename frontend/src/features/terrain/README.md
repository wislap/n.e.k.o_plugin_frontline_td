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
- [静态地形数据](render/terrain-data.ts)按地图尺寸、高度、坡道、解析后的地表 RGBA 和界外参数复用。24 MiB 常驻数组预算包括输入副本、贴图字节、位置、顶点法线和索引，按最近使用顺序淘汰。超过预算的单图仍正常生成，不挤出已有缓存。
- [地形材质图集](render/terrain-pbr-atlas.ts)按页面共用一次烘焙。启动时由独立 Worker 并行生成，地表、场内水面和界外区域使用同一份结果，水波纹理由两侧水面共享。进入舰桥无需等图集，战场挂载前同时等待图集和地图数据。取消出击不取消共用图集。
- 首次部署从快照取值，缓存未命中时由[地形加载器](render/terrain-loader.ts)单独启动一次 [Worker](render/terrain-worker.ts)，只向主线程转移结果缓冲区。成功、失败、取消均终止 Worker。取消后不写缓存，脚本加载或通信失败时使用相同算法在主线程完成本次准备。
- [散布图层](render/ScatterLayer.tsx)在等待地图时，按当前地图的静态地表生成草木与矿石位置。实例显隐仍由挂载后的视野、建造和道路快照决定。
- [TerrainMesh](render/TerrainMesh.tsx) 每次挂载独立创建几何、属性、纹理和材质。地形塑形完成后，Worker 为地表、水面和界外区计算顶点法线，随位置和索引一起转移。缓存只持有只读的 CPU 数据，不持有对局快照、渲染器或动态高亮。软件交互跳过界外区，直拍仍使用完整地形。
- 8 邻居边规则：等高可通，或高差为 1 且较低格为坡道（带 `ignoresHeight` 能力标记的
  空中移动类跳过高度差限制）；对角步要求四条正交腿均可通行；`ignoresBlockers`
  移动类可飞越建筑动态阻挡层，普通移动类按阻挡层不可通行（ADR 0075）。
- 统一单档（1×1）净空锚点模型；高度与地表不可变；`setBlocked` 在 tick 中途
  （`command`/`cleanup`/`construction`）立即更新阻挡覆盖层并经 `onBlockedChange` 通知失效。

## 对应设计
- [locomotion.md](../../../../docs/specs/locomotion.md)（地形规则、统一 `1×1` 净空与寻路契约）、
  [stage-and-render.md](../../../../docs/specs/stage-and-render.md)（5 层地形 PBR、地质界外区与物理水面现行规约）、
  [architecture.md §6.8](../../../../docs/design/architecture.md#68-地形模型)。
- [ADR 0010](../../../../docs/adr/0010-terrain-model-sector-flowfields.md)、
  [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)、
  [ADR 0075](../../../../docs/adr/0075-air-movement-layer-visuals-and-tactical-content-pack.md)。
