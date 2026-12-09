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
- **冷启渐进门控与看门狗**：`preload-store.ts` 仅门控冷启基础资产，`main.tsx` 于启动期预热 5 层地形 PBR 图集（`warmTerrainPbrAtlas`），VRM 与战场天空 PMREM 延后至 `idle` 异步加载/预热；`RenderWatchdog` 监测渲染报错与帧健康；Active Pause 保持 `frameloop="always"`，仅在 `document.hidden` 或 `'context-lost'` 时停帧。

## 2. 3D 轨道舰桥、VRM 指挥官与 WarTable 全息沙盘

- **低轨舰桥与资源去重**：舰桥采用程序化空间与仓内原创脚本烘焙的 GLB（`war-table.glb`、`holo-props.glb`）；舰壳与 4 台控制台共用共享 Canvas2D 纹理避免重复显存峰值，全息地形与动态 props 分层构建防冷启双建；地面反射 `ReflectorNode` 经 `guardBridgeReflectorNode` 保护。
- **VRM 指挥官隔离与释放**：`@pixiv/three-vrm*`（MIT）经 `dependency-cruiser` 的 `vrm-only-in-render-hub` 与 `no-vrm-reachable-outside-render-hub` 双规则严格隔离；唯一内置形象为 **`sensei`**（`sensei.vrm`），缺失资产或软件光栅回退为程序化替身；释放链路通过 `render/dispose-texture.ts`（`disposeTextureWithBitmap`）关闭 `ImageBitmap` 防止原生内存泄漏，挂载与瞬移后调用 `resetVrmSpringBones` 先更新完整父链 `matrixWorld` 再重置弹簧骨；本地自定义 `.vrm` 经 `host/vrm-storage.ts` FIFO 串行写入 IndexedDB。
- **WarTable 沙盘与单指针状态机**：`useWarTableStore.selectedPlanetId` 为唯一选中星区真源；星桌 hover/click/orbit 指针机收口于 `war-table-interaction.ts`（单一 `>25` 拖拽阈值），`war-table-deploy-pad.ts` 旋转后立即 `updateMatrixWorld()` 消除 2D 锚点 1 帧滞后；60Hz 轨道物理写入非响应式 `warTableOrbitState`。

## 3. WebGPU/TSL 渲染管线与双后端约定

- **单一 `WebGPURenderer` 架构与 LookDev/AOV 诊断**：`stage-renderer*.ts`、`gpu-profiler.ts` 与 `gpu-instrument.ts` 仅面向 `WebGPURenderer`（覆盖原生 `WebGPUBackend` 与内置 `WebGLBackend` 回退，`?renderer=webgl` 可强制回退），已剪除不可达的旧独立 `THREE.WebGLRenderer` 运行时分支与零调用控制接口。后处理零第三方库，采用单目标原生 `RenderPipeline`：
  `半分辨率不透明 normalPre（0.5×，normalView MRT + ftdNormalPre: true）→ 0.5× 12-sample 真法线 GTAONode → 9-tap 深度双边 AO 滤波（filteredAo >= 0.24，经 scenePass builtinAOContext 仅作用于间接光/IBL，保持直射阳光表面洁净）→ ScenePass → 6-tap 屏幕空间接触阴影 + 克制 2nd-order Depth-Laplacian 折痕/凸边高光（post-grade-and-crease.ts，并以 exploredGuard = smoothstep(0.12, 0.75, col.a) 屏蔽未探索云下透视）→ Bloom(1.08) → uHubTone 世界分支色调映射（Hub 使用 AgX Base + 轻度 ASC-CDL，Battle 使用 0.18 中灰支点调光 + Zero-Toe Khronos PBR Neutral 有理高光肩压缩，单一 TSL 管线不触发世界切换重编译）→ 后置 SMAA → 5-tap AMD CAS(0.14/0.08) + IGN 抖动 → DeployPortal（实例级 hasLocalSnapshot 守卫）→ renderOutput(NoToneMapping + sRGB)`（`stage-tone.ts` 在软件光栅回退直渲路径同步切分 Hub `AgXToneMapping` 与 Battle `NeutralToneMapping`）；软件光栅交互模式跳过整条管线。`render/lookdev/aov-debug.ts`、`LookDevCalibrationRig.tsx` 与 `app/lookdev-setup.ts` 支持 `?aov=albedo|normal|roughness|ao|indirect|direct|shadow`（`normal`/`roughness`/`ao` 输出前做 `pow(2.2)` 线性读数补偿）及 `?lookdev=1` / `?capture=lookdev*` 5 校准球标定场景，常态 `'beauty'` 下零开销。
- **E2E 与截图原生 WebGPU 验证**：本地 Windows 下 Playwright E2E（`playwright.config.ts`）、`tooling/shots.ts`（含 `--aov` 通道参数与默认 / `lookdev` 预设）与 `tooling/perf-probe.ts` 统一通过 `tooling/browser-gl.ts` 启动 Playwright 内置完整 Chromium（`channel: 'chromium'` + `--enable-unsafe-webgpu`；`FTD_GPU=webgl` 可切换硬件 `WebGLBackend` 回退，`FTD_GL=software` 与 CI 维持 SwiftShader），并附带 `requestDevice()` 真值探测与 WGSL `@location(< 16)` 基线限值守卫。
- **高对比云光 PMREM、2-Cascade CSM 与 5 层高度混合地形 PBR**：
  - `ThemeBackground.tsx` 渲染纯蓝白晴空天穹（`#2a76d8` → `#6db3f2` → `#edf4fb` + 高空日照云层与 Mie 光晕）；`battle-env.ts` 构建含高对比积云带、窄立体角 HDR 太阳高光瓣及暗橄榄大地反弹的天空 IBL（`scene.environmentIntensity = 0.56`）；`SceneLighting` 采用暖金日光 `[-0.58, 0.54, -0.44]`（`sunIntensity = 3.7`）与冷蓝天光（`hemiIntensity = 0.34` / `rimIntensity = 0.2`，约 `4.2:1` 冷暖主辅光比），挂载 2-cascade `CSMShadowNode`（`1536` 分辨率，近景级联 `44m`，远景覆盖透视 `165m` / 正交 `260m`，正交盒每帧 texel 对齐并随 `cameraTransitionState.blend` 柔化阴影）；
  - `terrain-pbr-atlas.ts` 预生成 5 层可平铺 `256×256` PBR 数组纹理（草地 / 夯土砾石 / 岩壁板岩 / 湿润河卵石 / 林地苔藓腐殖层）；`surface-texture.ts` 生成 `4×` 超采样域扭曲生物群系图与地形冠缘/坡麓 SDF 及 `rampMap`；`terrain-sculpt.ts` 焊接斜角崖壁（保持 `[0.20..0.80]` 建造台全平、斜坡平滑过渡）与 `4×4` 焊接下凹河床；`themed-material.ts` 执行双尺度抗平铺 5 路 height-lerp 混合与坡道凸肋；`water-material.ts` 实现毛细波纹法线、水下折射河床、太阳焦散、Beer-Lambert 深度吸收与岸线泡沫；`scatter-assets.ts` / `scatter-geometries.ts` 为双面草叶与灌木提供朝上混合法线与太阳背光次表面透射（SSS）。
- **Per-Renderer `WeakMap` 隔离与原子切换**：`composer-ref.ts`（pipeline/activeCamera）与 `camera-transition.ts` 状态按 renderer 存入 `WeakMap`，`<Canvas>` 重建自动隔离无跨实例泄漏；`HubSceneSetup`、`SceneLighting`、`PostEffects` 与 `CameraRig` 在 `useLayoutEffect` 中原子切换场景与初始相机；`StageRendererResourcesSync` 独立托管 per-renderer 激活与卸载清理（`disposeBattleSkyEnvTexture` + `disposeBattlePrewarmTargetScene`）。
- **TSL `NodeMaterial` 契约与工业 PBR 工厂**：
  - `FtdStandardNodeMaterial` / `ScatterStandardNodeMaterial` 显式声明 `static get type()` 与 `customProgramCacheKey()` 防变体碰撞；建筑与单位统一通过 `slot-pbr-material.ts`（4 槽位 + 三平面微细节 + 面板色调/粗糙度随机打散 + 顶部偏好曲率磨边 + 自下而上尘垢渐变 + Slot 3 `22×12` 发光格栅散热百叶与 `#556376` 结构框）及 `pad-material.ts` 共享建造，`ground-skirt-material.ts` 为建筑基座与 LookDev 标定台提供共享碎石接地过渡裙边；严控自定义插值器 `<= 4` / 总 `@location <= 15`，含 `fwidth`/`dFdx`/`dFdy` 的节点提前 `.toVar()` 提至一致控制流，地形采样以 `.level(0)` 早退；
  - `compileWithPassNodeAsync` 使用 per-renderer `WeakMap` 串行队列，支持 `AbortSignal` / `beforeSyncCompile` / `afterSyncCompile`、拦截 `0×0` 尺寸并在 `await` 前同步归位 RT/MRT；`prewarmBattleGroupAsync` 按 `getPrewarmPassNodes()` 依次预编译 `[scenePass, normalPre]`，消除入局与首帧 GTAO 编译卡顿；`webgl-fallback` 跳过合成战场预热；
  - 战争迷雾采用 RGBA 双模 `DataTexture`（`R` 4 遍 / `G` 2 遍 CPU 二项分布平滑供 3D 半影，`B/A` 保持二值锐利供 2D 战术对齐）+ 9-tap 圆形卷积核；`FogOfWar` 在 3D 观战下绘制 `CLOUD_PAD = 120` 渐进步长网格 + 旋转多倍频 FBM 与无正弦 `ftdHash` 驱动的立体积云云海（自定义混合同步衰减 `sceneColor.a`，阻断云下地表/草丛后处理渗漏），`applyFtdFog` 在云下以冷灰蓝阴天着色密封地面并于 `105m..332m` 过渡至 Rayleigh 地平雾，2D 战术收拢至深冷板岩 `#1f2830`；仅按探索态隐藏战术 `ore` 晶簇与矿床材质，卸载清零 `uFtdFogMap`。
  - 3D 战术 FUI（`dash-ring.ts`、`LogisticsOverlay`、`command-route-shader.ts`）采用深蓝黑光学外框 + 亮芯 + 向内 `0.08` 羽化裙边确保高对比度。

## 4. GPU 生命周期、上传规范与已知特例

- **缓冲区与裁剪**：脏门控缓冲在 WebGPU r187 下统一使用 `THREE.StaticDrawUsage`（禁用 `DynamicDrawUsage`），实例化图层经 `render/instanced-mesh.ts`（`commitInstancedMesh` / `ensureInstancedAttr`）按实际计数调用 `addUpdateRange` 上传；全图动态 `<instancedMesh>` / `<lineSegments>` 必须显式 `frustumCulled={false}` 并由 ESLint 守门；地表贴花集中引用 `render/overlay-elevation.ts`（`OVERLAY_Y` 间距 `>= 0.015`），斜坡实体一律传 `ramps`。
- **统一释放与订阅**：命令式几何、材质、纹理、`LineBuffer`、`RTTNode`、PMREM 与 `ImageBitmap` 卸载/替换时必须 `.dispose()` / `.close()`；丢设备与渲染错误经 `stage-renderer-lifecycle.ts` 的 `WeakMap` 订阅中心统一托管（含 listener 异常隔离）。`GpuProfiler` 仅在调试面板打开时按需开启 `WebGPURenderer` `TimestampQuery`（`trackTimestamp`）。
- **登记特例**：`features/construction/render/thumbnails.ts` 仅在首次进入建造模式时懒创建一次性同步离屏 `WebGLRenderer` 烘焙 4 槽位工业材质 + 底座的建筑静态图标（`AgXToneMapping`，`exposure = 1.08`）并立即 `.dispose()` 灯光/画布 + `forceContextLoss()`（`app/` 注入以保持 `ui ↛ render`）。
