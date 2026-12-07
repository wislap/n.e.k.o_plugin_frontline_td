# 0080. 低轨指挥舰桥、VRM 角色管线、程序化 GLB 与 3D 全息战术沙盘

- 状态：已归档（见 docs/specs/stage-and-render.md）
- 实现：已实现
- 日期：2026-12-06
- 决策者：wislap
- 批次：轨道舰桥与 3D 指挥中心
- 领域：架构
- 部分取代：0003（指挥中心引入低轨指挥舰桥 3D 空间、程序化 Blender GLB 资产与 WarTable 全息沙盘；放弃早期“晨曦云海甲板”背景方案）
- 部分取代：0018（引入 `@pixiv/three-vrm@3.6.1` 与 `@pixiv/three-vrm-animation@3.6.1` 及其全部 15 项 MIT 传递依赖；默认内置 VRM 形象由受限许可 `sensei.vrm` 切换为开源许可 `sister1.0.vrm`）
- 部分取代：0023（新增 `host/vrm-storage.ts` 托管本地自定义 `.vrm` 的 IndexedDB 二进制存储与 GLB v2 魔数/体积校验，并由 Vite dev/preview 中间件统一 `/static/vrm/*` 静态服务边界）
- 部分取代：0050（GPU `.dispose()` 治理边界扩展至舰桥 `ReflectorNode`、`war-table-glb` 共享纹理与 `ImageBitmap.close()`、`motes.points` `InstancedMesh` 及独立材质工厂）
- 部分取代：0070（将 `'hub-wardrobe'` 纳入 `HubOverlayId` 消除直接 `setState` 越权；舰桥交互 `KeyE` 经 `HUB_INTERACT_CHORD` / `input/keyboard.ts` 统一路由；提取 `HubModalShell` 收口 7 个指挥中心弹窗/抽屉并确立局外深空 FUI 与局内晴野 HUD 双视觉体系边界）
- 部分取代：0071（删除旧 2D `HubScreen` 与 `MapThumbnail`，指挥中心全面切换为 3D 舰桥漫游 + `HubOverlay` / `TitleOverlay` / `WarTableFocusHud`；以 `useWarTableStore.selectedPlanetId` 为单一选中星区真源、跨合同切换加二次确认，并将 60Hz 轨道物理移出 Zustand 至非响应式 `warTableOrbitState`）
- 部分取代：0076（研发所、指挥学院与合同台接入舰桥交互工位与 `HubModalShell`，且 `resolveFoundryNodes()` 按前置 DAG 拓扑排序渲染）
- 部分取代：0077（星区选关、地形情报、POI 与合同 KPI 接入 WarTable 3D 全息星系/战术沙盘与本地化 3D 空间 HUD）

## 背景

在 [ADR 0071](0071-meta-foundation-hub-lifecycle-and-local-saves.md)、[ADR 0076](0076-foundry-academy-dual-currency-and-contract-kpis.md) 与 [ADR 0077](0077-star-belt-planet-maps-neutral-ruins-and-contracts-board.md) 之后，2D `HubScreen` 承担了星图、研发、学院、合同、邮件与存档全部交互，缺乏空间代入感，且与持续演进的 3D 战场割裂。同时，Phase 2 引入 3D 舰桥与 VRM 后也暴露出若干边界问题：默认模型许可受限、`vite preview` 缺失 `/static/vrm/*` 挂载、`WarTable` 双真源选中态与 60Hz Zustand 刷新、以及 7 份复制漂移的弹窗外壳。

## 决策

### 1. 低轨指挥舰桥与 Blender 程序化 GLB 管线

- 指挥中心采用全 3D 低轨太空指挥舰桥（放弃早期“晨曦云海”外部背景方案），由 [HubCommandRoom.tsx](../../frontend/src/render/hub/HubCommandRoom.tsx)、[orbital-bridge-shell.ts](../../frontend/src/render/hub/orbital-bridge-shell.ts)、[orbital-bridge-materials.ts](../../frontend/src/render/hub/orbital-bridge-materials.ts) 与 [orbital-bridge-furniture.ts](../../frontend/src/render/hub/orbital-bridge-furniture.ts) 构成；`HubBridgeShellHandle` 封装反射启停而不向外泄漏内部材质。
- 舰桥地面反射通过 TSL `ReflectorNode` 实现，且必须包裹 `guardBridgeReflectorNode`：在 `compileAsync` 预编译期跳过同步渲染、反射 Pass 期间冻结灯光 `shadow.autoUpdate` 避免每帧双倍 2048px 阴影、并按 `hasOutput` 与激活态门控 `uReflectionMix` 防止停更后屏幕空间残影。
- 战术台与全息道具 GLB（`war-table.glb`、`holo-props.glb`）由仓内原创 Python 脚本 [build_war_table.py](../../frontend/tooling/blender/build_war_table.py) 与 [build_holo_props.py](../../frontend/tooling/blender/build_holo_props.py) 程序化烘焙（遵循托管 CI Ruff 规则）；[holo-props-glb.ts](../../frontend/src/render/hub/holo-props-glb.ts) 对 `Holo_AssaultCraft` 提供幂等 `+Z` 机头朝向加载校准，[war-table-glb.ts](../../frontend/src/render/hub/war-table-glb.ts) 卸载时去重释放纹理并关闭 `ImageBitmap`。

### 2. VRM 指挥官角色、许可安全与宿主加载边界

- 核准引入 `@pixiv/three-vrm@3.6.1` 与 `@pixiv/three-vrm-animation@3.6.1`（MIT），经 `dependency-cruiser` 的 `vrm-only-in-render-hub` 与 `no-three-reachable-outside-render` 严格隔离于 `src/render/hub/**`。
- **默认内置形象切换为开源许可模型**：默认 `DEFAULT_AVATAR_PREF.builtinId` 由带 `onlyAuthor`/`personalNonProfit` 限制的 `sensei.vrm` 切换为开源许可的 `sister1.0.vrm`（`'sister'`，[vrm-storage.ts](../../frontend/src/host/vrm-storage.ts)、[hub-stage-store.ts](../../frontend/src/client/hub-stage-store.ts)），并保留缺失资产时的程序化指挥官替身回退。
- **VRM 静态服务与自定义存储校验**：[vite.config.ts](../../frontend/vite.config.ts) 的 `devVrmStaticPlugin` 同时挂接 `configureServer` 与 `configurePreviewServer`，保证开发与预览（含 E2E/`shots`）同源提供 `/static/vrm/*`；自定义上传经 `host/vrm-storage.ts` 存入 IndexedDB 前执行严格的 GLB v2 魔数、版本与长度上限校验（`isValidGlbVrmBytes`），并修复 `onblocked` 后迟到连接泄漏。
- **冷启动渐进加载与纹理减负**：`vrm_avatar` 移出冷启动阻塞门控 `BOOT_ASSET_IDS`（[preload-store.ts](../../frontend/src/client/preload-store.ts)），首屏先挂载零网络阻塞的程序化指挥官替身，待预载进入 `idle` 后后台异步加载完整 VRM 与动画捆绑包；同步将程序化甲板与行星纹理尺寸降至 `512×512` 与 `384×192`（[orbital-bridge-textures.ts](../../frontend/src/render/hub/orbital-bridge-textures.ts)、[orbital-planet-textures.ts](../../frontend/src/render/hub/orbital-planet-textures.ts)），`steady_frame` 首帧稳定门控收紧为 `1` 帧，并将 `includeHiddenWarTable` 战术全息预热与战场天空 PMREM（`getBattleSkyEnvTexture`）延后至 `idle + 150ms` 后台预热（[hub-prewarm.ts](../../frontend/src/render/hub/hub-prewarm.ts)、[PersistentStage.tsx](../../frontend/src/render/PersistentStage.tsx)）。
- 弹簧臂相机（[character-controller.ts](../../frontend/src/render/hub/character-controller.ts)）以障碍物射线 `hitT` 为硬上界防穿模；[HubAvatarRig.tsx](../../frontend/src/render/hub/HubAvatarRig.tsx) 保留安全 `setPointerCapture` 防止 iframe 拖出锁死，并将纯相机计算抽至 [hub-camera-director.ts](../../frontend/src/render/hub/hub-camera-director.ts)。

### 3. WarTable 3D 全息沙盘与 Focus HUD

- 删除 1,277 行已废弃的 `HubScreen` 与 `MapThumbnail` 及 13 个孤儿 CSS Token；指挥中心 UI 统一由 `TitleOverlay`、`HubOverlay`、`WarTableFocusHud` 与共享 [HubModalShell.tsx](../../frontend/src/ui/hub/HubModalShell.tsx)（收口全部 7 个弹窗/抽屉的 FUI Token、焦点陷阱、`overlayZIndex` 与 `inert`）构成；允许局外深空 FUI 与局内晴野胶囊 HUD 两套主题按域并存，禁止混用。
- **单真源与非响应式 60Hz 物理**：删除 `AppRoot.selectedScenarioId`，以 [war-table-store.ts](../../frontend/src/client/war-table-store.ts) 的 `selectedPlanetId` 为唯一选中星区真源；切槽、切合同、退出战局与回标题统一调用 `reset({ preserveBindings: true })`，切星清理 `selectedPoiId`，未竣工合同转签须经内联二次确认与 `Escape` 拦截器；60Hz 轨道姿态移出 Zustand，收敛到非响应式 `warTableOrbitState`。
- **全息渲染与交互隔离**：统一升序 `HOLO_RENDER_ORDER` 透明绘制阶梯、一致的 `Math.floor` 2× 斜坡高度采样、局部法线坡度与正确水体 Fresnel/岸线采样；[war-table-interaction.ts](../../frontend/src/render/hub/war-table-interaction.ts) 仅在 3D 画布拥有悬停时清理状态，避免抹除 2D HUD 按钮悬停；[war-table-spatial-hud.ts](../../frontend/src/render/hub/war-table-spatial-hud.ts) 与 [war-table-spatial-hud-draw.ts](../../frontend/src/render/hub/war-table-spatial-hud-draw.ts) 全量接入 i18n 并将 `i18n.language` 纳入脏签名。
- 舰桥交互热键 `KeyE` 经 `HUB_INTERACT_CHORD`（[keymap.ts](../../frontend/src/input/keymap.ts)）→ [keyboard.ts](../../frontend/src/input/keyboard.ts) → `Intent { kind: 'hub.interact' }` 路由；`'hub-wardrobe'` 纳入 `HubOverlayId`（[overlay-store.ts](../../frontend/src/client/overlay-store.ts)），`useOverlayStore.hasEscapeInterceptors()` 保障无栈顶弹窗时的内联确认 `Esc` 通路。

## 后果

- **正面**：指挥中心具备连贯的 3D 舰桥与全息战术台体验，彻底消除旧 2D Hub 双轨死代码、双真源裂脑、60Hz Zustand 重渲染与受限默认 VRM 许可隐患。
- **代价**：随包 GLB 资产增大 `static/` 体积，需配合 [ADR 0082](0082-webgpu-tsl-render-pipeline-and-tooling-guardrails.md) 的代码分包与 `6 MiB` 体积预警线共同治理；NEKO 生产宿主若需内置 VRM 需同源暴露 `/static/vrm/*` 或依赖程序化替身与本地导入。
