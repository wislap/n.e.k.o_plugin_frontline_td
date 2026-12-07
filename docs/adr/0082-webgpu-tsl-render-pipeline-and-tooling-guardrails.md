# 0082. WebGPU/TSL 原生渲染管线、双后端生命周期与工程门禁加固

- 状态：已归档（见 docs/specs/stage-and-render.md）
- 实现：已实现
- 日期：2026-12-06
- 决策者：wislap
- 批次：WebGPU/TSL 渲染迁移与门禁加固
- 领域：UI
- 部分取代：0003（主渲染引擎切换为异步 `WebGPURenderer`——WebGPU 优先、自动回退 WebGL2、支持 `?renderer=webgl`；材质与着色器全面切换为 TSL `NodeMaterial` 与 `@pixiv/three-vrm/nodes` `MToonNodeMaterial`）
- 部分取代：0007（`dependency-cruiser` 新增 `vrm-only-in-render-hub` 与 `app-features-public-only` 并扩展 `no-three-reachable-outside-render` 覆盖 `@pixiv/three-vrm*`；`ratchet.ts` 将 `*.module.css` 纳入 >600 预警 / >800 红线门禁）
- 部分取代：0018（彻底卸除 `@react-three/postprocessing`、`postprocessing`（Zlib）与 `n8ao`（ISC）；构建采用 Vite 8 `rolldownOptions.output.codeSplitting.groups` 拆分供应商分包，并将 `check-size.ts` `static/` 体积预警线由 `4 MiB` 上调至 `6 MiB`）
- 部分取代：0028（以 TSL `NodeMaterial`、1×1 `DataTextureSlot` 占位契约与 `FtdStandardNodeMaterial`/`ScatterStandardNodeMaterial` 显式 `static get type()` / `customProgramCacheKey()` 取代 GLSL `onBeforeCompile`）
- 部分取代：0050（扩展 GPU 资源 `.dispose()` 治理边界至 WebGPU/TSL 新资源族：`RenderPipeline`/PassNode、`SMAANode`/`DeployPortalNode` 内部 `RTTNode`、PMREM 纹理、脏门控 `StaticDrawUsage` 缓冲规则，以及正式登记 `thumbnails.ts` 一次性同步 `WebGLRenderer` 有意例外）
- 部分取代：0063（以单目标原生 `RenderPipeline` 取代 `EffectComposer`/`N8AO`/`NoToneMapping`，确立 `ScenePass → Battle-only GTAO → Bloom → Grade → pre-sRGB SMAA → DeployPortal → outputColorTransform(AgX+sRGB)` 信号链；Hub 场景关闭 GTAO 并删除失效 `cannotReceiveAO`）
- 部分取代：0065（将设备/上下文丢失恢复扩展至 WebGPU `onDeviceLost` 与 WebGL2 `webglcontextlost` 统一 `WeakMap` 订阅中心、按需 `trackTimestamp` + 单调 `info.frame` 采样，以及 7 套件 Playwright E2E 双后端校验）
- 部分取代：0079（`DeployPortal` 底层由后期 Pass 演进为接入原生 `RenderPipeline` 的 TSL `DeployPortalNode`，包含 owned `RTTNode` 释放与空闲 1×1 收缩）

## 背景

在 Three.js 0.187 与 WebGPU 成熟后，继续依赖旧 `WebGLRenderer` + `@react-three/postprocessing` + `n8ao` + GLSL `onBeforeCompile` 面临三重瓶颈：第三方后处理栈与 `WebGPURenderer` 不兼容、GLSL 字符串拼接脆弱且难以维护、以及 WebGPU/WebGL2 双后端下的管线预编译、显存释放与缓冲上传语义存在深层差异（例如 `WebGPURenderer` 会对 `DynamicDrawUsage` 缓冲每帧无条件全量重传，且 `DrawingPipeline.project()` 会跳过 `visible === false` 子树）。同时，伴随 3D 舰桥 GLB 与 WebGPU 双后端引入，`static/` 体积进入 4–5 MiB 区间，需要配套调整构建分包与静态门禁。

## 决策

### 1. 异步 `WebGPURenderer` 双后端与 `RenderPipeline` 信号链

- [stage-renderer.ts](../../frontend/src/render/stage-renderer.ts) 与 [PersistentStage.tsx](../../frontend/src/render/PersistentStage.tsx) 采用 `three/webgpu` `WebGPURenderer`（WebGPU 优先，缺失适配器时自动回退内置 `WebGLBackend`，`?renderer=webgl` 可强制回退）。
- 彻底卸除 `@react-three/postprocessing`、`postprocessing`、`n8ao` 及相关类型声明；后处理统一由 [PostEffects.tsx](../../frontend/src/render/theme/PostEffects.tsx) 挂载原生单目标 `RenderPipeline`，严格按以下信号链执行：
  `ScenePass → GTAO（仅战场启用，resolutionScale = 0.6 且 emissiveGuard = smoothstep(1.35, 2.5, luma).oneMinus()；Hub 场景经 hubActive 置零关闭）→ Bloom → 线性调色（Grade）→ pre-sRGB SMAA（符合 r187 SMAANode 线性契约，并显式释放内部 RTTNode）→ DeployPortal → RenderPipeline outputColorTransform（Hub 采用 AgXToneMapping / exposure 1.12，Battle 采用 NeutralToneMapping / exposure 1.02 + sRGB）`。
- **双场景色彩与光照分离**：`SceneLighting` 将战场 `scene.environmentIntensity` 调谐为 `0.5` 并收紧 `shadow-normalBias = 0.012`（匹配 `battle-prewarm.ts` 合成场景），配合 [visual.ts](../../frontend/src/render/theme/visual.ts) 中收缩的雾效与线性对比/饱和度（`contrast = 1.10`、`saturation = 1.16`），防止战场晴野与金属单位装甲发灰；[HubSceneSetup](../../frontend/src/render/PersistentStage.tsx)、`SceneLighting`、`PostEffects.hubActiveRef` 与 `StageToneMappingSync.hubActiveRef` 均在 `useLayoutEffect` 中原子同步雾效（`FogExp2`↔`Fog`）、PMREM 环境与色调映射，避免 Hub↔Battle 中点切换时产生首帧双编译停顿。
- **中点编译卡顿墙钟追赶**：[stage-transition-state.ts](../../frontend/src/render/stage-transition-state.ts) 的 `stepDeployDiveProgress` 在跨过中点且单帧受同步着色器编译阻塞（`dtSec > MAX_DIVE_STEP_SEC`）时按 `elapsedWallMs` 平滑追赶进度，防止后半程滑翔被 `50ms` 步长上限拉长。
- 保留 `preferences.ts` / `ui-store.ts` 内部字段 `renderCost.n8ao` 以兼容老存档，所有用户可见 UI 文案统一改为 `GTAO` 与 `WebGPU/WebGL2`；删除未实现的 `'traa'` 死枚举与不可达的 legacy `WebGLRenderer` 预热代码。
- 软件光栅器在交互模式跳过整条 `RenderPipeline`（`?capture=` 保留完整管线以支持离线视觉基线），`isSoftwareRenderer(gl)` 收窄参数为 `SoftwareRendererTarget` 防止误传 `GPUCanvasContext`。

### 2. TSL `NodeMaterial` 契约、预编译与缓冲上传规则

- **着色器与缓存键**：[shaders.ts](../../frontend/src/render/shaders.ts) 与 [scatter-assets.ts](../../frontend/src/features/terrain/render/scatter-assets.ts) 为 `FtdStandardNodeMaterial` / `ScatterStandardNodeMaterial` 显式声明 `static get type()` 与 `customProgramCacheKey()` 防止变体碰撞；`ftdHash` / `ftdValueNoise` 声明 `.setLayout()` 避免 60× 内联膨胀；矿点采用 `castShadowPositionNode` 保持阴影缩放同步；所有含 `fwidth`/`dFdx`/`dFdy` 的 TSL 着色器（`dash-ring.ts`、`themed-material.ts`、`command-route-shader.ts`）必须以 `.toVar()` 提升至一致控制流，地形采样通过 `.level(0)` 实现合法早退；`DataTextureSlot` 1×1 模块级占位纹理豁免逐实例释放并关闭 `updateMatrix`。
- **双后端预编译闭环**：[stage-renderer-lifecycle.ts](../../frontend/src/render/stage-renderer-lifecycle.ts) 对 `compileWithPassNodeAsync` 实施 per-renderer `WeakMap` 串行队列，复用匹配 `PassNode` 上下文（禁止 `EMPTY_RENDERER_CONTEXT` 击穿 `nodeBuilderCache`），在同步 `compileAsync` 投影窗口内临时显隐隐藏子树（战场与 Hub 战术全息）并在 `await` 前还原；保留 `webgl-fallback` 跳过合成战场预热的有意取舍，避免 `WebGLBackend` 同步编译卡死 Deploy Dive。
- **WebGPU r187 缓冲上传规范**：凡由 `dirtyKey` 或显式 `needsUpdate` / `addUpdateRange` 门控的实例与顶点缓冲，一律使用 `THREE.StaticDrawUsage`（禁止 `DynamicDrawUsage` 触发 r187 `Attributes.update` 每帧全容量重传）；`ScatterLayer` 预分配 `instanceColor` 避免 WebGPU 锁定无色管线。

### 3. GPU 生命周期边界、性能探针与 `thumbnails.ts` 例外

- **统一事件订阅中心**：[stage-renderer-lifecycle.ts](../../frontend/src/render/stage-renderer-lifecycle.ts) 以 `WeakMap<WebGPURenderer, Hub>` 托管 `subscribeRendererLoss` 与 `subscribeRendererError`，避免 `webgl-fallback` 双触发失活与非 LIFO 退订泄漏，并将 WebGPU 错误对象结构化格式化输出。
- **显存完整回收**：`DeployPortalNode.dispose()` 释放自有 `RTTNode` 并在空闲帧将目标收缩至 `1×1`；`battle-env.ts` 在卸载与丢设备时经 `disposeBattleSkyEnvTexture` 释放 PMREM 纹理，`SceneLighting` 上限化重试；`StageToneMappingSync` 在存在活跃后处理管线时让位避免每帧互抢 `toneMapping`。
- **`GpuProfiler` 契约**：默认不开启 `trackTimestamp`，仅在打开遥测面板时按需启用（[gpu-instrument.ts](../../frontend/src/render/gpu-instrument.ts)），在 R3F 自管 rAF 下显式递增单调 `renderer.info.frame`，以 `Promise.allSettled` 与 `try/catch` 保护异步时间戳读取，并在 `supportsPerObject === false`（WebGPU）时跳过全场景遍历。
- **有意例外登记（[ADR 0050](0050-tactical-sandbox-rendering-and-gpu-lifecycle.md)）**：[thumbnails.ts](../../frontend/src/features/construction/render/thumbnails.ts) 在首次进入建造模式时保留一次性同步离屏 `THREE.WebGLRenderer` 烘焙静态图标位图，并立即执行 `.dispose()` 与 `forceContextLoss()`，作为轻量同步离屏特例继续沿用。

### 4. 构建分包、体积基线与静态/E2E 门禁加固

- **分包与体积预警**：[vite.config.ts](../../frontend/vite.config.ts) 采用 Vite 8 `rolldownOptions.output.codeSplitting.groups` 拆分 `vendor-vrm` / `vendor-three` / `vendor-r3f` / `vendor-react` / `vendor-app`；鉴于 3D 舰桥 GLB 与 WebGPU/TSL 双后端的合理基线增量，[check-size.ts](../../frontend/tooling/check-size.ts) 将 `static/` 预警线上调至 **6 MiB**（硬限保持 32 MiB）。
- **依赖与长度棘轮**：[dependency-cruiser.config.ts](../../frontend/dependency-cruiser.config.ts) 强制 `vrm-only-in-render-hub` 与 `app-features-public-only`；[ratchet.ts](../../frontend/tooling/ratchet.ts) 扩展覆盖 `*.module.css`（>600 预警、>800 计入 `longFiles` 棘轮且基线维持 `0`）；[gen-index.ts](../../frontend/tooling/gen-index.ts) 补登 `ui/loading/index.ts`、`host/hub-assets.ts`、`host/vrm-storage.ts`。
- **工具链与 7 套件 E2E**：[shots.ts](../../frontend/tooling/shots.ts) 改用首帧快照后相对沉降帧计数、拦截 `pageerror`/`GPUValidationError`、记录后端 provenance 并在 Windows 清理预览进程树；`frontend/e2e/` 全部 7 个套件共享 `collectFailures`，`resilience.spec.ts` 消除 `test.skip` 盲区并覆盖 WebGPU + WebGL2 恢复。

## 后果

- **正面**：渲染底座统一到 Three.js r187 原生 WebGPU + TSL 管线且零第三方后处理依赖，保留自动 WebGL2 回退；消除隐式预热失效、每帧全量缓冲重传与全屏 RTTNode 显存泄漏；静态门禁与 E2E 全面覆盖 VRM、CSS 体积与双后端恢复。
- **代价**：`three/webgpu` 双后端增大主 bundle 体积，依赖代码分包与 `6 MiB` 预警线持续看护；跨 WebGPU 与 `?renderer=webgl` 后端的 `shots:diff` 像素基线不可直接混比。
