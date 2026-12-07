# 0079. 三层常驻单 Canvas 舞台、全息部署传送门与渲染看门狗

- 状态：已归档（见 docs/specs/stage-and-render.md）
- 实现：已实现
- 日期：2026-12-06
- 决策者：wislap
- 批次：三层舞台与常驻渲染底座
- 领域：架构
- 部分取代：0063（以 `PersistentStage` 三层单 `<Canvas>`、`DeployPortal` 全息过渡与 `RenderWatchdog` 取代原进入/退出战局即销毁重建画布的生命周期假设）
- 部分取代：0071（指挥中心与战局由双态 `hub ↔ match` 演进为 `title ↔ hub ↔ match` 三层常驻舞台；删除旧 `<GameCanvas>` 独立画布并重构为 `BattleSceneContent`；移除 `MatchInputBridge.screen` 改以 `useHubStageStore` 为单一屏幕/转场真源；移除死 `'battle'` 预加载遮罩改由 GPU Deploy Portal 承接；`deploy-dive` 以暂停态启动 Worker 并按 ADR 0032 在着陆时受控自动恢复；`'context-lost'` 以不可关闭顶层叠加层保留底层 `end-screen`/`hub-directive-offer`）

## 背景

在 [ADR 0071](0071-meta-foundation-hub-lifecycle-and-local-saves.md) 确立指挥中心与战局双态后，随着 3D 轨道舰桥与全息战术沙盘落地，沿用「退回指挥中心即销毁 `<Canvas>`、进入战局再新建 `<Canvas>`」的策略会带来三类结构性问题：

1. **首帧重建黑屏与上下文抖动**：在 3D 标题界面、3D 轨道舰桥与 3D 战场之间频繁销毁重建 WebGPU/WebGL 上下文，会触发全量着色器与管线重建，且在宿主面板内产生明显白屏/黑屏闪烁。
2. **双真源状态撕裂与过渡期偷跑**：旧 `MatchInputBridge.screen` 与 `useHubStageStore.screen` 并存时，`deploy-dive` 过渡期内 Worker 已 1× 推进但 `screen` 滞后为 `'hub'`，绕过 [ADR 0032](0032-host-display-autopause.md) 的失焦自动暂停并可能丢弃战后结算；同时未使用的 `'battle'` 预加载遮罩分支沦为死代码。
3. **上下文丢失恢复破坏非可关闭叠加层与帧序**：上下文丢失时直接 `closeAll(true)` 会驱逐 `end-screen` 与 `hub-directive-offer`，且 `CameraRig` 先于过渡导演执行会导致传送门合成错位一帧。

## 决策

### 1. `PersistentStage` 三层常驻单 `<Canvas>`（`src/render/PersistentStage.tsx`、`src/render/GameCanvas.tsx`）

- 应用顶层仅挂载唯一常驻 `<Canvas>`（[PersistentStage.tsx](../../frontend/src/render/PersistentStage.tsx)），统一承载 **Level-1 Title**、**Level-2 Hub（轨道舰桥）** 与 **Level-3 Match（战场）** 三层内容及四类转场（`title-to-hub`、`hub-to-title`、`deploy-dive`、`exit-rise`）。
- 原独立画布 `<GameCanvas>` 重构为场景子树 `BattleSceneContent`（[GameCanvas.tsx](../../frontend/src/render/GameCanvas.tsx)）。退出战局时在 `exit-rise` 结束后调用 `SimClient.stop()` 并卸载 `BattleSceneContent` 释放全部战场几何、纹理与实例缓冲；对局期间舰桥子树以 `visible={false}` 常驻避免二次加载与首帧重建。
- `AppRoot.tsx` 收口为轻量编排壳（<500 行），状态与生命周期拆入 [useHubStageData.ts](../../frontend/src/app/useHubStageData.ts)、[useMatchLifecycle.ts](../../frontend/src/app/useMatchLifecycle.ts) 与 [hub-slot-helpers.ts](../../frontend/src/app/hub-slot-helpers.ts)；`applyHubUpdate` 同步写入 `hubRef.current` 再提交状态更新，消除 React 批处理下连续档案变更丢失。

### 2. 单一屏幕真源、冷启预加载门控与暂停式 `deploy-dive`

- 删除 `MatchInputBridge.screen`，以 [hub-stage-store.ts](../../frontend/src/client/hub-stage-store.ts) 的 `useHubStageStore` 作为全局唯一屏幕与转场真源；战场输入通过 `isMatchScreenActive()` 判定（`screen === 'match' && transition.kind === 'idle'`）。
- 删除未接线的 `'battle'` 预加载管线与 8 条不可达 `loading.*` 词条，[preload-store.ts](../../frontend/src/client/preload-store.ts) 专注冷启阶段（`'boot'`：`storage` → `bridge_scene` → `war_table_glb` → `holo_props_glb` → `vrm_avatar` → `hub_shaders` → `steady_frame`）；`LoadingOverlay` 在冷启期间启用焦点隔离（`role="dialog"`、`inert` 与 `Escape` 拦截器）。
- 部署战区时以暂停态启动模拟 Worker（`client.setSpeedIndex(0)`），并携带 `matchKey` 进入 `deploy-dive` 防止 React 异步提交前锁空目标；着陆完成时仅在页面未隐藏（与 `installVisibilityPause` 按 `client.isRunning()` 联动）、无暂停锁叠加层且设备未丢失时自动恢复 `1×`。

### 3. 全息部署传送门与帧序治理（`StageTransitionDirector`、`DeployPortal`）

- 战局部署与撤离由 GPU 双缓冲全息传送门承接（冻结舰桥快照 + 战场 `TerrainMesh` 实体化扫光；底层实现随 [ADR 0082](0082-webgpu-tsl-render-pipeline-and-tooling-guardrails.md) 演进为原生 `RenderPipeline` 内的 `DeployPortalNode`）。
- 独立抽取 [StageTransitionDirector.tsx](../../frontend/src/render/StageTransitionDirector.tsx) 以优先级 `-510` 运行，严格早于 `CameraRig (-500)`、`HubAvatarRig (-490)` 与 `PostEffects (+1)`，消除过渡门户 1 帧相机错位。

### 4. `RenderWatchdog` 与非破坏性上下文恢复

- 新增 [render-watchdog.ts](../../frontend/src/render/render-watchdog.ts) 与 [RenderWatchdogBridge.tsx](../../frontend/src/render/RenderWatchdogBridge.tsx) 监控渲染错误与帧健康，采用惰性上下文读取回调避免热路径逐帧分配。
- 设备/上下文丢失时经 `useOverlayStore.getState().openContextLost()` 压入不可关闭的顶层 `'context-lost'` 叠加层（`pausesSim: true`），不再调用 `closeAll(true)` 驱逐底层的 `end-screen` 或 `hub-directive-offer`，保持 `Esc` 的 LIFO 语义；恢复重挂画布时收口在途转场并清空 `activeSceneCameraRef`、`renderPipelineRef` 与 `compiledMatchKey`。

## 后果

- **正面**：消除 Title/Hub/Match 切换时的上下文销毁闪烁；`deploy-dive` 与失焦自动暂停、结算、上下文恢复三者状态机完全闭合；`AppRoot.tsx` 退出 800 行红线风险带。
- **代价**：对局期间舰桥静态几何与材质保留在常驻上下文中，占用额外常驻显存（通过隐藏舰桥子树与关闭舰桥反射/GTAO 控制帧耗时为零）。
- **放弃方案**：在退回指挥中心时保留整个战场 `BattleSceneContent` 隐藏常驻（否决：战场实体缓冲与贴图规模大，且每局地图不同，退出即卸载战场子树更省显存且隔离干净）。
