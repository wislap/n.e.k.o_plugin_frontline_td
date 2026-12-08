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
  `ScenePass → Battle-only 0.5× 12-sample GTAO → 9-tap 深度双边 AO 滤波 + 2nd-order Depth-Laplacian 折痕/轮廓（post-grade-and-crease.ts，循环变体名带索引后缀，并以 `exploredGuard = smoothstep(0.12, 0.75, col.a)` 屏蔽未探索迷雾上的 AO/轮廓透视） → Bloom(1.15) → 统一 AgX Base + 显示空间内嵌 ASC-CDL Punchy 幂次与高饱和柔肩压缩曲线 → 后置 SMAA → 5-tap AMD CAS + IGN 抖动 → DeployPortal（实例级 hasLocalSnapshot 守卫）→ renderOutput(NoToneMapping + sRGB)`（共享 `stage-tone.ts`：Hub 与 Battle 统一使用 `uContrast = 1.0` 退化兼容的 AgX 曲线）；软件光栅交互模式跳过整条管线。
- **E2E 与截图原生 WebGPU 验证**：本地 Windows 下 Playwright E2E（`playwright.config.ts`）、`tooling/shots.ts` 与 `tooling/perf-probe.ts` 统一通过 `tooling/browser-gl.ts` 启动 Playwright 内置完整 Chromium（`channel: 'chromium'` + `--enable-unsafe-webgpu`；`FTD_GPU=webgl` 可切换硬件 `WebGLBackend` 回退，`FTD_GL=software` 与 CI 维持 SwiftShader），并附带 `requestDevice()` 真值探测与 WGSL `@location(< 16)` 基线限值守卫。
- **去太阳化天空 PMREM、同步流动云影与视锥阴影盒**：`battle-env.ts` 移除太阳圆盘与宽散射瓣污染，保持上半球纯澈天青色天空漫射与下半球微暖大地反弹，经 `generatePmremFromScene(..., 0.035)` 生成战场 IBL（`scene.environmentIntensity = 0.56`）；`SceneLighting` 通过 `sunLight.colorNode` 注入与 `renderNowMs()` 同步的世界空间双频流动云影（与 `uSunRadiance` 合并计算以兼容 `AnalyticLightNode` 语义，衰减直射阳光同时自然向冷天青色天光偏转），并在 `themed-material.ts` 平原 `normalNode` 叠加低频宏观地形微起伏（`macroSwellOff`）；每帧计算视锥自适应且按 `2048` 纹素步长对齐的正交阴影盒，随 `cameraTransitionState.blend` 平滑柔化阴影强度（`1 - blend * 0.68`）。
- **Per-Renderer `WeakMap` 隔离与原子切换**：`composer-ref.ts`（pipeline/activeCamera）与 `camera-transition.ts` 状态按 renderer 存入 `WeakMap`，`<Canvas>` 重建自动隔离无跨实例泄漏；`HubSceneSetup`、`SceneLighting`、`PostEffects` 与 `CameraRig` 在 `useLayoutEffect` 中原子切换场景与初始相机；`StageRendererResourcesSync` 独立托管 per-renderer 激活与卸载清理（`disposeBattleSkyEnvTexture` + `disposeBattlePrewarmTargetScene`）。
- **TSL `NodeMaterial` 契约与工业 PBR 工厂**：
  - `FtdStandardNodeMaterial` / `ScatterStandardNodeMaterial` 显式声明 `static get type()` 与 `customProgramCacheKey()` 防变体碰撞；建筑与单位统一通过 `slot-pbr-material.ts`（4 槽位 + `micro-detail-atlas.ts` 三平面微细节）及 `pad-material.ts` 共享建造，将接地垂直腔体、接缝暗沟与朝天半球可见度直接接入物理 `material.aoNode` 驱动 Three.js Jimenez 镜面遮蔽（不增加任何 `@location` 级间变量，严格保持自定义插值器 `<= 4` / 总 `@location <= 15`）；含 `fwidth`/`dFdx`/`dFdy` 的节点提前 `.toVar()` 提至一致控制流，循环中 `.toConst()` 须具名去重，地形采样以 `.level(0)` 早退；
  - `compileWithPassNodeAsync` 使用 per-renderer `WeakMap` 串行队列，支持 `AbortSignal` / `beforeSyncCompile` / `afterSyncCompile`、拦截 `0×0` 尺寸并在 `await` 前同步归位 RT/MRT；`webgl-fallback` 跳过合成战场预热；
  - 战争迷雾采用 RG 双通道（`R = explored`、`G = visible`）`DataTexture` + 9-tap 圆形卷积核与 `FOG_OOB_FADE = 1.0` 外边界平滑，经 `applyFtdFog` 解耦为三层明度—色度金字塔：**L0 深冷云海浮雕未探索幕布**（三频纯水平低频云顶起伏，屏蔽底层地形高程防透视）+ **视野边缘半影暗环** + **L1 去饱和冷却战术记忆区** + **按 `expMask` 隔离的各向异性瑞利/米氏远景空气透视**，非透明材质将 `expMask` 写入 `ScenePass` `.a` 供后处理屏蔽（透明材质保留自身 alpha），卸载清零 `uFtdFogMap`；1×1 `DataTextureSlot` 占位纹理豁免逐实例释放。
  - 3D 战术 FUI（`dash-ring.ts`、`LogisticsOverlay`、`command-route-shader.ts`）采用深蓝黑光学外框 + 亮芯 + 向内 `0.08` 羽化裙边确保高对比度。

## 4. GPU 生命周期、上传规范与已知特例

- **缓冲区与裁剪**：脏门控缓冲在 WebGPU r187 下统一使用 `THREE.StaticDrawUsage`（禁用 `DynamicDrawUsage`），实例化图层经 `render/instanced-mesh.ts`（`commitInstancedMesh` / `ensureInstancedAttr`）按实际计数调用 `addUpdateRange` 上传；全图动态 `<instancedMesh>` / `<lineSegments>` 必须显式 `frustumCulled={false}` 并由 ESLint 守门；地表贴花集中引用 `render/overlay-elevation.ts`（`OVERLAY_Y` 间距 `>= 0.015`），斜坡实体一律传 `ramps`。
- **统一释放与订阅**：命令式几何、材质、纹理、`LineBuffer`、`RTTNode`、PMREM 与 `ImageBitmap` 卸载/替换时必须 `.dispose()` / `.close()`；丢设备与渲染错误经 `stage-renderer-lifecycle.ts` 的 `WeakMap` 订阅中心统一托管（含 listener 异常隔离）。`GpuProfiler` 仅在调试面板打开时按需开启 `WebGPURenderer` `TimestampQuery`（`trackTimestamp`）。
- **登记特例**：`features/construction/render/thumbnails.ts` 仅在首次进入建造模式时懒创建一次性同步离屏 `WebGLRenderer` 烘焙 4 槽位工业材质 + 底座的建筑静态图标（`AgXToneMapping`，`exposure = 1.08`）并立即 `.dispose()` 灯光/画布 + `forceContextLoss()`（`app/` 注入以保持 `ui ↛ render`）。
