# 0084. 统一 HDR 工业战场渲染、去噪正交俯视与单调双通道战争迷雾

- 状态：已归档（见 docs/specs/stage-and-render.md）
- 实现：已实现
- 日期：2026-12-08
- 决策者：wislap
- 批次：统一 HDR 工业战场视觉与去噪俯视重构
- 领域：UI
- 部分取代：0063（废弃 `info2d` 暗黑涂鸦皮肤与双视角多套质感，改为 `cameraTransitionState.blend` 驱动连续去噪正交俯视；升级单色雾效与发光基地底座为 RG 双通道单调迷雾与机加工混凝土底座）
- 部分取代：0075（空中投影/拾取与建筑屋顶徽章平滑切换统一读取 `cameraTransitionState.blend`，不再以 `info2d` 布尔/标量门控视觉语义）
- 部分取代：0082（战场与舰桥统一采用 `AgXToneMapping` + Oklab 感知整形、相机视锥自适应世界纹素对齐阴影盒、程序化 Rayleigh/Mie 天空 PMREM、共享 4 槽位工业 PBR 工厂与三层暗边 3D FUI）

## 背景

随 `WebGPURenderer` + TSL 管线（[ADR 0082](0082-webgpu-tsl-render-pipeline-and-tooling-guardrails.md)）落地，战场视觉与俯视切换暴露出四类结构性建模错位：

1. **双视角两套皮肤（`info2d` 涂鸦模式）**：原设计把"几何平滑俯视（`tacticalBlend`）"与"重绘全场景黑暗皮肤（`info2d`）"强耦合——切换建造/物流视图时把天空涂黑（`#0c0f11`）、地形刷成 `#14281f` 暗沼、单位与建筑强行抹平，不仅在 2D↔3D 过渡产生跳变，也让设置页长期背负多余的 `2D 信息视图` 开关。
2. **光照、PMREM 与色调映射失配**：Hub 使用 `AgX` 而战场使用 `NeutralToneMapping`，且 `visual.ts` 保留 `NoToneMapping` 遗留的荧光黄绿草地、过高 `environmentIntensity` 与偏后方逆光的 `sunDir`，同时旧地形贴图 `codes` 条形码贴花、发光橙色基地边框与固定全图阴影盒导致近景塑料感与锯齿阴影闪烁。
3. **单通道迷雾与低频散射噪声**：原单通道迷雾依赖 `fwidth` 与暗边框补偿，在未探索/记忆/可见交界形成黑环与左边界外泄条纹；俯视模式下高频草簇与花朵叠加正交栅格产生摩尔纹噪点。
4. **孤立道路格与低对比度 FUI**：旧道路为 `0.96` 孤立发光橙框，水面缺乏下凹岸壁与波纹，3D 范围环/路线丝带在亮混凝土与深阴影间缺少暗色光学外框导致可读性不足。

## 决策

以**四项建模收口、七项冗余删减、五根正交渲染支柱**重建统一工业 HDR 战场管线（严守零新增不必要 `NodeMaterial`、TSL 偏导 `.toVar()` 一致控制流与前向可读性）：

### 1. 删减清单与建模统一

- **彻底移除 `info2d` 双皮肤与 `uInfo2D`**：删除设置项 `info2d`（同步清理 `ui-store.ts`、`preferences.ts`、`GeneralSection.tsx`、`GraphicsSection.tsx`、`DebugPanel.tsx` 及 `en.json`/`zh-CN.json` 文案，保留 `storage.test.ts` 对老存档未知字段的忽略兼容校验）、删除 [decal-texture](../../frontend/src/features/construction/render/StructuresLayer.tsx) 条形码贴花文件、`SetInfo2dUniforms`、地形 `info2d` 暗沼分支与 `applyScatterInfo2d`；[camera-transition.ts](../../frontend/src/render/camera-transition.ts) 仅保留 `blend`、`extraDist` 与 `visualPitchDeg`。
- **共享语义与去噪正交俯视**：空中单位悬停（`airHoverOffset`）、单位血条高度、立体拾取（`pick-ray.ts`）、屋顶徽章透明度（`resolveGlyphOpacity`）与装饰草花平滑退隐全部统一绑定 `cameraTransitionState.blend`；进入 `F2`/`F3` 俯视仅对地形做轻微柔化（`<= 8%`）、淡出高频草花而完整保留矿点/岩石/灌木/物理材质与日光。

### 2. 五根正交渲染支柱

1. **物理大气 IBL 与前侧黄金角日光**（[battle-env.ts](../../frontend/src/render/theme/battle-env.ts)、[SceneLighting.tsx](../../frontend/src/render/theme/SceneLighting.tsx)、[ThemeBackground.tsx](../../frontend/src/render/theme/ThemeBackground.tsx)、[visual.ts](../../frontend/src/render/theme/visual.ts)）：
   - `VISUAL` 按 HDR `AgX` 与 `scene.environmentIntensity = 0.95` 重标定：温带橄榄草地（`#4a6741`–`#789158`）、黄金前侧太阳方向 `[-0.52, 0.68, 0.48]`（`sunIntensity = 3.1`）、暖日色 `#fff3dc` 与冷天光补光。
   - 程序化天空去除平顶天顶截断，采用 `pow(clamp(h, 1e-5, 1), 0.55)` 渐变、Rayleigh 地平辉光与太阳方向的 HDR 太阳圆盘 + Mie 前向散射瓣，配合 `generatePmremFromScene(..., 0.035)` 生成锐利高光反射；移除 `THREE.Fog` 改用 TSL 高度 + 距离大气散射。
   - 方向光正交阴影盒每帧按视锥可见地面范围自适应夹紧 `[18, diag * 0.62]` + 迎风 `14` 格遮挡余量，并在光空间对齐 `2048` 纹素步长消除镜头平移阴影游走；`tacticalBlend` 上升时平滑柔化阴影强度（`1 - blend * 0.68`）。
2. **统一 `AgX` + Oklab 感知后处理链**（[stage-tone.ts](../../frontend/src/render/theme/stage-tone.ts)、[post-grade-and-crease.ts](../../frontend/src/render/theme/post-grade-and-crease.ts)、[PostEffects.tsx](../../frontend/src/render/theme/PostEffects.tsx)）：
   - Hub 与 Battle 统一 `AgXToneMapping`（战场 `exposure = 1.08`、`contrast = 1.06`、`saturation = 1.08`）；后处理按 `ScenePass → 0.5x 12-sample GTAO → 9-tap 深度双边 AO 滤波 + 二阶 Depth-Laplacian 工业折痕/倒角高光/轮廓线 → Bloom(threshold=1.15) → AgX+Oklab 感知曲线 → 后置 SMAA → 5-tap AMD CAS + IGN 抖动 → DeployPortal → renderOutput` 执行，循环内 TSL `.toConst()` 均带索引后缀消除声明碰撞警告。
3. **RG 双通道单调战争迷雾与高度 Rayleigh 大气**（[shaders.ts](../../frontend/src/render/shaders.ts)、[fog-of-war.tsx](../../frontend/src/features/vision/render/fog-of-war.tsx)）：
   - `FogOfWar` 将视野层写入 RGBA `DataTexture` 的 `R = explored`、`G = visible` 双通道（未启用占位为 `[255, 255, 0, 255]`）；`applyFtdFog` 采用 9-tap 圆形各向同性卷积核（`0.28 / 0.11 / 0.07`、`level(0)`，Blur 半径随 3D `0.80` → 2D `0.42` 收紧），并收紧 `FOG_OOB_FADE = 1.0`（`0.15 -> 1.0`）消除地图左缘水平条纹，按 `unexpCol -> seenCol -> litCol` 单调过渡后叠加世界高度 + 距离 Rayleigh 散射。
4. **共享 4 槽位微细节 PBR、地形构造刻画与连通道路**（[micro-detail-atlas.ts](../../frontend/src/render/micro-detail-atlas.ts)、[slot-pbr-material.ts](../../frontend/src/render/slot-pbr-material.ts)、[pad-material.ts](../../frontend/src/features/construction/render/pad-material.ts)、[geometry.ts](../../frontend/src/features/terrain/render/geometry.ts)、[themed-material.ts](../../frontend/src/features/terrain/render/themed-material.ts)、[RoadLayer.tsx](../../frontend/src/features/logistics/render/RoadLayer.tsx)、[thumbnails.ts](../../frontend/src/features/construction/render/thumbnails.ts)）：
   - 单例程序化 `256×256` 工业/地形微细节贴图（`NoColorSpace` + `anisotropy = 4`）与 `createSlotPbrMaterial`（`Slot 0` 哑光陶瓷漆、`Slot 1` 枪金属骨架、`Slot 2` 阵营高亮 + 边缘警戒带、`Slot 3` >=2.0 线性 HDR 自发光），建筑与单位 `createThemed*Material` 统一委托该工厂（减少自定义 `NodeMaterial` 总数至 `36`），所有建筑/单位/草花补齐 `receiveShadow`；基地底座改为带伸缩缝与角锚螺栓的冷调钢边混凝土台；建造缩略图同步烘焙 4 槽位顶点色、底座平板与 `AgX` 色调映射；迷雾记忆建筑改用冷蓝全息 `createHoloMaterial`（alpha `0.26`）。
   - `buildTerrainGeometry` 对非坡道内部水域顶点数平滑下凹 `-0.16` 形成真实岸坡；地形着色器整合岩层分层与悬崖风化、坡道防滑凸肋、双反向滚动水面毛细波纹法线（粗糙度 `0.07`）+ 湿润暗岸（`#4d4a3c`），以及仅在建造/道路/拆除工具激活时围绕鼠标显现的 `r = 13.5` 高斯径向勘测网格。
   - 道路由孤立 `0.96` 橙框升级为无缝 `1.0` 受光 `FtdStandardNodeMaterial`，以 4-bit `aRoadMask` 在未连通边绘制钢质路缘与琥珀导向点、在连通轴向对齐连续沥青车辙。
5. **三层暗边光学外框 3D 战术 FUI**（[dash-ring.ts](../../frontend/src/render/dash-ring.ts)、[LogisticsOverlay.tsx](../../frontend/src/features/logistics/render/LogisticsOverlay.tsx)、[command-route-shader.ts](../../frontend/src/features/squads/render/command-route-shader.ts)）：
   - 范围/选中环、物流连线与指挥路线丝带在信号亮芯外围包裹深蓝黑光学外框（`vec3(0.02, 0.035, 0.055)`）与向内 `0.08` 柔和羽化裙边，确保高光地面与阴影下均具稳定 4.5:1+ 对比度。

## 后果

- **正面**：Hub 与战场共享统一物理 HDR `AgX` + Oklab 视觉基准与真实天光 PMREM；2D 建造/物流模式彻底告别黑屏涂鸦且无摩尔纹；`customNodeMaterials` 棘轮由 `37` 降至 `36`；双通道迷雾、水体、崖壁、底座、道路与 3D FUI 可读性与工业质感显著提升。
- **约束**：[visual.ts](../../frontend/src/render/theme/visual.ts) 中 `materials.slotRoughness` / `slotMetalness` 与 `post.*`、`lighting.*` 已按 `AgX` 标定，后续仅需调参而不再引入分叉材质或 `info2d` 皮肤开关。
