# 常驻舞台、3D 轨道舰桥与 WebGPU/TSL 渲染现行规约（Living Spec）

> 本文为 **现行规约（Living Spec）**：随代码与规则变化就地覆盖更新，不保留历史补丁堆叠。
> 吸收归档 ADR：[0050](../adr/0050-tactical-sandbox-rendering-and-gpu-lifecycle.md)、[0051](../adr/0051-scene-culling-depth-precision-and-decal-stack.md)、[0079](../adr/0079-persistent-stage-deploy-portal-and-render-watchdog.md)、[0080](../adr/0080-orbital-bridge-vrm-glb-and-war-table-hologram.md)、[0082](../adr/0082-webgpu-tsl-render-pipeline-and-tooling-guardrails.md)。

## 1. 三层常驻单 Canvas 舞台与生命周期

- **唯一常驻画布（`PersistentStage`）**：应用顶层仅挂载一个 `WebGPURenderer` `<Canvas>`，承载 **Level-1 Title**、**Level-2 Hub（3D 低轨指挥舰桥）** 与 **Level-3 Match（战场 `BattleSceneContent`）**。
- **单一屏幕真源与转场**：`useHubStageStore` 为全局唯一屏幕与转场真源（`title-to-hub` / `hub-to-title` / `deploy-dive` / `exit-rise`）；`StageTransitionDirector` 以 `useFrame` 优先级 `-510` 运行，早于 `CameraRig (-500)`、`HubAvatarRig (-490)` 与 `PostEffects (+1)`。
- **部署与撤离闭环**：
  - `deploy-dive` 以暂停态启动 Worker（`speedIndex = 0`），着陆时仅在页面未隐藏、无暂停锁叠加层且设备未丢失时恢复 `1×`；跨过中点若遭遇同步着色器编译阻塞，按墙钟 `elapsedWallMs` 平滑追赶进度；
  - 退回指挥中心在 `exit-rise` 结束后停止 Worker 并卸载 `BattleSceneContent` 释放战场 GPU 资源，舰桥子树在对局期间保持 `visible={false}`；部署/重开必须先 `pauseBridge.onRestart()` 后 `resetClientState()`。
- **冷启渐进门控与看门狗**：`preload-store.ts` 仅门控冷启基础资产，VRM 与战场天空 PMREM 延后至 `idle` 异步加载/预热；`RenderWatchdog` 监测渲染报错与帧健康；Active Pause 保持 `frameloop="always"`，仅在 `document.hidden` 或设备丢失时停帧，设备丢失压入不可关闭顶层 `'context-lost'` 保留底层 `end-screen`/`hub-directive-offer`。

## 2. 3D 轨道舰桥、VRM 指挥官与 WarTable 全息沙盘

- **低轨舰桥与 Blender GLB**：舰桥采用程序化空间与仓内原创脚本烘焙的 GLB（`war-table.glb`、`holo-props.glb`）；地面反射 `ReflectorNode` 必须经 `guardBridgeReflectorNode` 保护（预编译期跳过同步渲染、反射期冻结灯光阴影更新、激活态门控 `uReflectionMix`）。
- **VRM 指挥官隔离边界**：`@pixiv/three-vrm*`（MIT）经 `dependency-cruiser` `vrm-only-in-render-hub` 严格隔离在 `src/render/hub/**`；默认内置形象为开源许可的 `sister1.0.vrm`（`'sister'`），缺失资产或软件光栅回退为程序化替身；本地自定义 `.vrm` 经 `host/vrm-storage.ts` 校验 GLB v2 魔数与体积后存 IndexedDB，Vite dev/preview 均挂载 `/static/vrm/*`。
- **WarTable 沙盘与非响应式轨道物理**：`useWarTableStore.selectedPlanetId` 为唯一选中星区真源；60Hz 轨道物理写入非响应式 `warTableOrbitState` 避免触发 React 重渲染；全息透明阶梯遵循 `HOLO_RENDER_ORDER`。

## 3. WebGPU/TSL 渲染管线与双后端约定

- **双后端与原生 `RenderPipeline`**：`stage-renderer.ts` 优先使用 `three/webgpu` WebGPU 后端，缺失适配器自动回退内置 `WebGLBackend`（`?renderer=webgl` 可强制回退）。后处理零第三方库，采用单目标原生 `RenderPipeline`：
  `ScenePass → Battle-only GTAO → Bloom → 线性调色（Grade）→ pre-sRGB SMAA → DeployPortal → outputColorTransform（Hub 用 AgX / Battle 用 Neutral + sRGB）`；软件光栅交互模式跳过整条管线。
- **双场景原子切换**：`HubSceneSetup`、`SceneLighting`、`PostEffects` 与 `StageToneMappingSync` 在 `useLayoutEffect` 中原子切换雾效、环境光强与色调映射，消除中点双编译停顿。
- **TSL `NodeMaterial` 契约**：
  - `FtdStandardNodeMaterial` / `ScatterStandardNodeMaterial` 显式声明 `static get type()` 与 `customProgramCacheKey()` 防变体碰撞；含 `fwidth`/`dFdx`/`dFdy` 的节点提前 `.toVar()` 提至一致控制流，地形采样以 `.level(0)` 早退；
  - `compileWithPassNodeAsync` 使用 per-renderer `WeakMap` 串行队列并传匹配 `PassNode` 上下文；`webgl-fallback` 跳过合成战场预热；
  - 迷雾与物流覆盖层通过 `DataTexture` + uniform 折叠进地表着色器混合，不克隆第二份全图网格；1×1 `DataTextureSlot` 占位纹理豁免逐实例释放。

## 4. GPU 生命周期、上传规范与已知特例

- **缓冲区与裁剪**：脏门控缓冲在 WebGPU r187 下统一使用 `THREE.StaticDrawUsage`（禁用 `DynamicDrawUsage` 防止每帧全容量重传）；全图动态 `<instancedMesh>` / `<lineSegments>` 必须显式 `frustumCulled={false}` 并由 ESLint 守门；地表贴花遵循统一 Y-lift 栈，2D 视角关闭平行光阴影，细碎散射物不开阴影。
- **统一释放与订阅**：命令式几何、材质、纹理、`LineBuffer`、`RTTNode`、PMREM 与 `ImageBitmap` 卸载/替换时必须 `.dispose()` / `.close()`；丢设备与渲染错误经 `stage-renderer-lifecycle.ts` 的 `WeakMap` 订阅中心统一托管。`GpuProfiler` 仅在调试面板打开时按需开启 `trackTimestamp`。
- **登记特例**：`features/construction/render/thumbnails.ts` 仅在首次进入建造模式时懒创建一次性同步离屏 `WebGLRenderer` 烘焙建筑静态图标并立即 `.dispose()` + `forceContextLoss()`（`app/` 注入以保持 `ui ↛ render`）。
