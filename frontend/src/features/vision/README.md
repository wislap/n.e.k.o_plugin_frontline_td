# vision

## 职责
按阵营维护战争迷雾：视野源盖章出 `vision.state` 层（0 未见 / 1 记忆 / 2 可见），并把不在当前视野内的非己方结构记入 `vision.memory` 通道。过滤一律走注入的 `VisibilityQuery`，本模块不进入被过滤的功能模块。

## 公开接口
- `content.ts`：单位与结构上的 `vision` 视野半径（格）；`visionLandmark` 在开局 `onPostStart`（tick 0 前）将地标结构（`outpost`/`hive`/`spire_hive`）种入所有阵营记忆。
- `protocol.ts`：`VisionRange`（`log` 曲线，ADR 0067）；`VISION_STATE_LAYER_ID`（按阵营分层）与 `VisionMemoryChannel`（6 列：handles、kind、x、y、faction、state；废墟
  faction 记 0，不含 progressBp/hpBp）。
- `sim/index.ts`：`createVisionModule` 返回 `{ module, api: VisionApi }`（`visible`/`visibleRect`/`explored`/`rememberedOccupied`）；`VisionLayer`；
  `unitVisionParts`/`structureVisionParts`（工地虽挂 `Vision` 但重算跳过 `UnderConstruction`，废墟/蓝图不挂视野）。
- `rules/`：`isCellVisible`、`hostileExcluders`。
- `ui/`：`visionInspectorSubjects`、`visionMinimapRasters`/`visionMinimapMarks`。
- `render/`：`visionSceneLayers`（`FogOfWar` 将 `vision.state` 写入RGBA 双模 `DataTexture`，硬件渲染四周增加 `FOG_PAD_CELLS = 20` 格外框，软件渲染无外框并写满地图边缘：
  外框经二维屏泊松调和延拓补全跨边框圆形视野弧线并严格归零，再做 `R` 4 遍/`G` 2 遍平滑供 3D，`B/A` 二值供 2D 并同步共享 `FogUniforms`，在 3D 观战绘制 `MIST_PAD = 28`
  贴合宏观地势的超薄哑光冷霭雾纱，并经 `applyFtdFog` 执行统一 9-tap 宽幅光学半影、草木轴心就地沉降与单源物理解析高度雾散射；`FogOfWar` 与
  `MemoryLayer`（仅对记忆通道中占地尚未探索的地标绘制战术徽记，探索后按最后已知位置绘制暗色全息轮廓，实时可见时交回建筑层）仅于 `'beauty'` 通道渲染（ADR 0062）。导出全表见 [exports.md](../../../../docs/generated/exports.md) 与
  [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- `Vision { radius, x, y }`（spawn 烘入、归属本模块、无字段写者，ADR 0047）。
- `vision.state` 网格层（按阵营）；序列化状态键 `frontline_td:vision`；全知开关来自 `MatchSetup.factions[i].vision`。

## 不变量
- 按固定周期在 `capture_fog` 阶段无缓存刷新：先将可见格降级为记忆格，再按活跃视野源盖出整数圆盘——基础半径 `> 0` 时先经 `ctx.stat(VisionRange)` 求值并追加高地视野半径加成，随后对经
  `isEntityPowerOffline` 判为断电的无武器供电设施（如 `tactical_radar`）硬封顶至 `POWER_OUT_FACILITY_VISION_RADIUS`（`2` 格），防止高地或增益绕过断电缩雾（ADR 0074 / ADR 0081）。
- 开局 `onPostStart`（tick 0 前）种入 `visionLandmark`（`outpost`/`hive`/`spire_hive`）；记忆占地重入视野时经句柄校验存活，失效逐出、存活交由 `structures` 通道输出（ADR 0040）。
- 快照沿用上一份视野数组时，渲染层跳过格值比较。收到新数组后，按实际显示的格值分别比较已探索范围和当前可见范围。前者变化时更新 R/B，后者变化时更新 G/A。两个范围都没变时复用纹理，有变化时只提交一次 RGBA 纹理。相机参数仍逐帧同步。
- [冷霭雾纱](render/cold-mist.ts)只依赖平滑探索场更新高度和索引。战术视角隐藏雾面时推迟几何更新，重新显示或更换地形网格时按最新探索场同步。
- 渲染迷雾由 `applyFtdFog` 在原生 `RenderPipeline` 线性空间执行，并按 Dolly-Zoom 补偿距离雾效。
- 全知阵营 `visible` 恒真；事件可见性仍为 `all`，隐藏格特效仅客户端过滤。

## 对应设计
- [stage-and-render.md](../../../../docs/specs/stage-and-render.md)（RGBA 双模迷雾、贴地冷霭雾纱与单源物理高度雾现行规约）。
- [ADR 0039](../../../../docs/adr/0039-vision-fog-of-war.md)、
  [ADR 0040](../../../../docs/adr/0040-entity-id-reuse-component-reads.md)、
  [ADR 0047](../../../../docs/adr/0047-component-ownership-manifest.md)、
  [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)、
  [ADR 0067](../../../../docs/adr/0067-global-stat-curves-modifier-and-unlock-domains.md)、
  [ADR 0074](../../../../docs/adr/0074-combat-elevation-domain-grants-and-kpi-telemetry.md)、
  [ADR 0081](../../../../docs/adr/0081-sim-flow-rates-power-offline-fow-combat-and-p1-errata.md)。
