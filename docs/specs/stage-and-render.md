# 常驻舞台、3D 轨道舰桥与 WebGPU/TSL 渲染现行规约（Living Spec）

> 本文为 **现行规约（Living Spec）**：随代码与规则变化就地覆盖更新，不保留历史补丁堆叠。
> 吸收归档 ADR：[0050](../adr/0050-tactical-sandbox-rendering-and-gpu-lifecycle.md)、[0051](../adr/0051-scene-culling-depth-precision-and-decal-stack.md)、[0079](../adr/0079-persistent-stage-deploy-portal-and-render-watchdog.md)、[0080](../adr/0080-orbital-bridge-vrm-glb-and-war-table-hologram.md)、[0082](../adr/0082-webgpu-tsl-render-pipeline-and-tooling-guardrails.md)、[0084](../adr/0084-unified-hdr-industrial-battle-rendering-and-denoised-topdown.md)。

## 1. 三层常驻单 Canvas 舞台与生命周期

- **唯一常驻画布（`PersistentStage`）**：应用顶层仅挂载一个 `WebGPURenderer` `<Canvas>`，承载 **Level-1 Title**、**Level-2 Hub（3D 低轨指挥舰桥）** 与 **Level-3 Match（战场 `BattleSceneContent`）**；Foundry 展示台 Three.js 几何由 `PersistentStage` 经 `useGpuResource` 托管，`app/useHubStageData` 仅传递纯数据描述符（旧 2D `HubSectorView.preview` / `client/map-preview.ts` 管线已下线）。
- **统一帧序与单相机归属**：`useHubStageStore` 为全局唯一屏幕与转场真源；`composer-ref.ts` 集中定义 `FRAME_PRIORITY`（`PERF_BEGIN=-1000` → `TRANSITION_DIRECTOR=-510` → `BATTLE_CAMERA=-500` → `HUB_CAMERA=-490` → `DEFAULT=0` → `POST_RENDER=1` → `PERF_END=1000`）；`StageTransitionDirector` 每帧产出唯一 `stageCameraOwnerState.owner`（`'hub' | 'battle'`）与 `stageExitRiseState.progress`，消除 `CameraRig` 与 `HubAvatarRig` 双处独立中点判定；软件光栅开调试面板时由独立 `SoftwareDirectRender` 负责直渲，与 `PerfProbe` 纯遥测解耦。
- **部署、撤离与单一断连真源**：
  - `deploy-dive` 以暂停态启动 Worker（`speedIndex = 0`），着陆时仅在页面未隐藏、无暂停锁叠加层且 `'context-lost'` 未激活时恢复 `1×`；对局终局监听覆盖 `deploy-dive` 期间（含 tick-0 终局）且不清除 `'context-lost'`；
  - `useOverlayStore` 的不可关闭顶层 `'context-lost'` 条目为全局唯一 GPU 断连真源（`PersistentStage`、`useMatchLifecycle`、`main.tsx` 共用，`MatchInputBridge` 不再镜像布尔态），`PersistentStage` 断连时先触发 `onContextLost` 再结算进行中的转场；
  - 退回指挥中心在 `exit-rise` 结束后停止 Worker 并卸载 `BattleSceneContent` 释放战场 GPU 资源；部署/重开必须先 `pauseBridge.onRestart()` 后 `resetClientState()`。
- **冷启渐进门控与看门狗**：`preload-store.ts` 仅门控冷启基础资产，VRM 与战场天空 PMREM 延后至 `idle` 异步加载/预热；`RenderWatchdog` 监测渲染报错与帧健康；Active Pause 保持 `frameloop="always"`，仅在 `document.hidden` 或 `'context-lost'` 时停帧。

## 2. 3D 轨道舰桥、VRM 指挥官与 WarTable 全息沙盘

- **低轨舰桥与资源去重**：舰桥采用程序化空间与仓内原创脚本烘焙的 GLB（`war-table.glb`、`holo-props.glb`）；舰壳与 4 台控制台共用共享 Canvas2D 纹理避免重复显存峰值，全息地形与动态 props 分层构建防冷启双建；地面反射 `ReflectorNode` 经 `guardBridgeReflectorNode` 保护。
- **VRM 指挥官隔离与释放**：`@pixiv/three-vrm*`（MIT）经 `dependency-cruiser` 的 `vrm-only-in-render-hub` 与 `no-vrm-reachable-outside-render-hub` 双规则严格隔离；唯一内置形象为 **`sensei`**（`sensei.vrm`），缺失资产或软件光栅回退为程序化替身；释放链路通过 `render/dispose-texture.ts`（`disposeTextureWithBitmap`）关闭 `ImageBitmap` 防止原生内存泄漏，挂载与瞬移后调用 `resetVrmSpringBones` 先更新完整父链 `matrixWorld` 再重置弹簧骨；本地自定义 `.vrm` 经 `host/vrm-storage.ts` FIFO 串行写入 IndexedDB。
- **WarTable 沙盘与单指针状态机**：`useWarTableStore.selectedPlanetId` 为唯一选中星区真源；星桌 hover/click/orbit 指针机收口于 `war-table-interaction.ts`（单一 `>25` 拖拽阈值），`war-table-deploy-pad.ts` 旋转后立即 `updateMatrixWorld()` 消除 2D 锚点 1 帧滞后；60Hz 轨道物理写入非响应式 `warTableOrbitState`。

## 3. WebGPU/TSL 渲染管线与双后端约定

- **单一 `WebGPURenderer` 架构**：`stage-renderer*.ts`、`gpu-profiler.ts` 与 `gpu-instrument.ts` 仅面向 `WebGPURenderer`（覆盖原生 `WebGPUBackend` 与内置 `WebGLBackend` 回退，`?renderer=webgl` 可强制回退），已剪除不可达的旧独立 `THREE.WebGLRenderer` 运行时分支与零调用控制接口。后处理零第三方库，采用单目标原生 `RenderPipeline`：
  `ScenePass → Battle-only 0.5× 12-sample GTAO → 9-tap 深度双边 AO 滤波（filteredAo >= 0.44）+ 克制 2nd-order Depth-Laplacian 折痕/高光（post-grade-and-crease.ts，循环变体名带索引后缀且无轮廓黑线，并以 `exploredGuard = smoothstep(0.12, 0.75, col.a)` 屏蔽未探索迷雾上的 AO/折痕透视） → Bloom(1.08) → uHubTone 世界分支色调映射（Hub 使用 AgX Base + 轻度 ASC-CDL，Battle 使用 0.18 中灰支点调光 + Zero-Toe Khronos PBR Neutral 有理高光肩压缩，单一 TSL 管线不触发世界切换重编译） → 后置 SMAA → 5-tap AMD CAS(0.14/0.08) + IGN 抖动 → DeployPortal（实例级 hasLocalSnapshot 守卫）→ renderOutput(NoToneMapping + sRGB)`（`stage-tone.ts` 在软件光栅回退直渲路径同步切分 Hub `AgXToneMapping` 与 Battle `NeutralToneMapping`）；软件光栅交互模式跳过整条管线。
- **E2E 与截图原生 WebGPU 验证**：本地 Windows 下 Playwright E2E（`playwright.config.ts`）、`tooling/shots.ts` 与 `tooling/perf-probe.ts` 统一通过 `tooling/browser-gl.ts` 启动 Playwright 内置完整 Chromium（`channel: 'chromium'` + `--enable-unsafe-webgpu`；`FTD_GPU=webgl` 可切换硬件 `WebGLBackend` 回退，`FTD_GL=software` 与 CI 维持 SwiftShader），并附带 `requestDevice()` 真值探测与 WGSL `@location(< 16)` 基线限值守卫。
- **去太阳化晴空/解耦大地反弹 PMREM、340m 连续远景地貌与蓝白云层天穹**：`ThemeBackground.tsx` 仅渲染无任何绿色成分的纯蓝白晴空天穹（蔚蓝天顶 `#2a76d8` → 天蓝中空 `#6db3f2` → 纯亮白雾地平线 `#edf4fb` + 透视投影高空日照云层与太阳 Mie 光晕，已退役假平面 `Platform` 底板）；`buildOutskirtsGeometry`（`skirtCells = 340`）采用近密（`1m`）远疏渐进步长径向网格将三维丘陵与远山轮廓（无 `-1.6m` 下沉截断）无缝延展至 `380m` 天穹地平线；`battle-env.ts` 移除太阳圆盘污染并以解耦的 `#788a68`/`#5d6e52` 暖绿地面反弹构建低对比天空 IBL（`scene.environmentIntensity = 0.48`）；`SceneLighting` 采用纯净 `[-0.56, 0.66, -0.42]` 侧逆直射日光（`sunIntensity = 3.5` 与 `hemiIntensity = 0.24` / `rimIntensity = 0.14` 保持约 `3.8:1` 光比），每帧计算视锥自适应且按 `2048` 纹素步长对齐的正交阴影盒并随 `cameraTransitionState.blend` 平滑柔化阴影强度（`1 - blend * 0.68`）。
- **Per-Renderer `WeakMap` 隔离与原子切换**：`composer-ref.ts`（pipeline/activeCamera）与 `camera-transition.ts` 状态按 renderer 存入 `WeakMap`，`<Canvas>` 重建自动隔离无跨实例泄漏；`HubSceneSetup`、`SceneLighting`、`PostEffects` 与 `CameraRig` 在 `useLayoutEffect` 中原子切换场景与初始相机；`StageRendererResourcesSync` 独立托管 per-renderer 激活与卸载清理（`disposeBattleSkyEnvTexture` + `disposeBattlePrewarmTargetScene`）。
- **TSL `NodeMaterial` 契约与工业 PBR 工厂**：
  - `FtdStandardNodeMaterial` / `ScatterStandardNodeMaterial` 显式声明 `static get type()` 与 `customProgramCacheKey()` 防变体碰撞；建筑与单位统一通过 `slot-pbr-material.ts`（4 槽位 + `micro-detail-atlas.ts` 三平面微细节，适度衰减传统 `vShade` 避免与阴影/AO 叠加黑化）及 `pad-material.ts` 共享建造，将微接缝、锚栓与温和朝天可见度接入 `material.aoNode`（地板 `>= 0.56`，不新增 `@location` 级间变量，严格保持自定义插值器 `<= 4` / 总 `@location <= 15`）；含 `fwidth`/`dFdx`/`dFdy` 的节点提前 `.toVar()` 提至一致控制流，循环中 `.toConst()` 须具名去重，地形采样以 `.level(0)` 早退；
  - `compileWithPassNodeAsync` 使用 per-renderer `WeakMap` 串行队列，支持 `AbortSignal` / `beforeSyncCompile` / `afterSyncCompile`、拦截 `0×0` 尺寸并在 `await` 前同步归位 RT/MRT；`webgl-fallback` 跳过合成战场预热；
  - 战争迷雾采用 RGBA 双模 `DataTexture`（`R/G` 经 2 遍 CPU 二项分布 `[1,2,1]/4` 平滑供 3D 形成自然云影半影，消除 `1m` 锯齿手指；`B/A` 保持二值锐利供 2D 战术对齐）+ 9-tap 圆形卷积核；`applyFtdFog` 在 3D 观战下将未探索自然地形与普通草石植被（`scatter-assets.ts` 保留环境散射、仅按探索态隐藏战术 `ore` 晶簇与 `themed-material.ts` 矿床底层材质）保留在均匀云影压暗下，仅在 `105m..332m`（扣除当前焦距后的超距）与外缘 `255..332m` 将远山溶入蓝白晴空空气透视，2D 战术则收拢至高对比深冷板岩 `#1f2830`；非透明材质将 `expMask` 写入 `ScenePass` `.a` 供后处理屏蔽（透明材质保留自身 alpha），卸载清零 `uFtdFogMap`；1×1 `DataTextureSlot` 占位纹理豁免逐实例释放。
  - 3D 战术 FUI（`dash-ring.ts`、`LogisticsOverlay`、`command-route-shader.ts`）采用深蓝黑光学外框 + 亮芯 + 向内 `0.08` 羽化裙边确保高对比度。

## 4. GPU 生命周期、上传规范与已知特例

- **缓冲区与裁剪**：脏门控缓冲在 WebGPU r187 下统一使用 `THREE.StaticDrawUsage`（禁用 `DynamicDrawUsage`），实例化图层经 `render/instanced-mesh.ts`（`commitInstancedMesh` / `ensureInstancedAttr`）按实际计数调用 `addUpdateRange` 上传；全图动态 `<instancedMesh>` / `<lineSegments>` 必须显式 `frustumCulled={false}` 并由 ESLint 守门；地表贴花集中引用 `render/overlay-elevation.ts`（`OVERLAY_Y` 间距 `>= 0.015`），斜坡实体一律传 `ramps`。
- **统一释放与订阅**：命令式几何、材质、纹理、`LineBuffer`、`RTTNode`、PMREM 与 `ImageBitmap` 卸载/替换时必须 `.dispose()` / `.close()`；丢设备与渲染错误经 `stage-renderer-lifecycle.ts` 的 `WeakMap` 订阅中心统一托管（含 listener 异常隔离）。`GpuProfiler` 仅在调试面板打开时按需开启 `WebGPURenderer` `TimestampQuery`（`trackTimestamp`）。
- **登记特例**：`features/construction/render/thumbnails.ts` 仅在首次进入建造模式时懒创建一次性同步离屏 `WebGLRenderer` 烘焙 4 槽位工业材质 + 底座的建筑静态图标（`AgXToneMapping`，`exposure = 1.08`）并立即 `.dispose()` 灯光/画布 + `forceContextLoss()`（`app/` 注入以保持 `ui ↛ render`）。
