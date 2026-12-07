# 0065. 第三轮外部评审整改与 Agent 防误判护栏

- 状态：已取代（见 0083）
- 实现：已实现
- 日期：2026-11-28
- 决策者：wislap
- 批次：治理
- 领域：工程
- 部分取代：0017（棘轮指标新增 `viMockReact: 0`，强制禁止 `vi.mock('react')` 手写 Hook 替身）
- 部分取代：0041（补齐客户端 UI 与纯 Node 测试防线，收口“React 组件测试仍缺”未覆盖项）
- 部分取代：0043（Worker 崩溃路径升级为 `ErrorBoundary` + `ToastStack` `runtime.restart` 重建失效 Worker 与 WebGL 上下文丢失 `<Canvas>` 重挂恢复；`sim-order.test.ts` 扩展为 4 组全量依赖序断言）
- 部分取代：0045（`combat` 空间分桶由跨 tick 复用升级为同 tick 阶段保鲜惰性重建与 `combat_intent` 刷新并统一 `findNearestHostile`；补充 Worker 崩溃后可恢复路径）

## 背景

在第三轮外部评审中，一方面核实并确认了若干高价值缺陷（战斗跨 tick 陈旧空间分桶与重复索敌逻辑、`restoreState` 的 `changedLayers` 污染与读档首拍网格层误标脏、`tick = 0` 存档恢复越界、Worker 硬崩溃与 WebGL 上下文丢失缺少恢复路径、模块序测试覆盖不全、`cycle.ts` 过长以及测试中的 `vi.mock('react')` 替身），另一方面也识别出一批源于上下文缺失的误报建议（例如建议把热循环的 `as number` 改成 `?? 0`、在模拟暂停时把 `<Canvas>` `frameloop` 切为 `"demand"`、强行合并外发与回收循环、在内核引入重型拓扑排序器、或为单测引入 `jsdom`）。本文统一沉淀本轮整改结论，并把“有意为之的设计先例”固化为长期护栏，防止后续贡献者与 AI agent 回退正确实现。

## 决策

### 1. 第三轮外部评审缺陷整改（P0–P3）

- **P0 战斗分桶阶段保鲜与搜索统一**（`features/combat/sim/module.ts`）：
  - 引入 `builtTick` 跟踪分桶构建拍数，抽离 `rebuildBuckets`（原地清空桶数组并按 `[Health, Targetable, Position, InWorld, Faction]` 重建）与统一搜索函数 `findNearestHostile`。
  - `nearestHostile` / `inWeaponReach` 在 `movement` 之前（如 `orders` 阶段）首次查询且 `builtTick !== ctx.tick` 时惰性重建分桶，消除跨 tick 陈旧分桶与 `tick = 0` 空查询；`combat.fire` 在 `movement` 之后的 `combat_intent` 阶段无条件刷新分桶并统一调用 `findNearestHostile` 索敌。继续保留 `ctx.has(...)` 对回收 ID 的字段读校验（[ADR 0040](0040-entity-id-reuse-component-reads.md)、[ADR 0045](0045-second-review-conventions.md)）。
  - `eval/match-smoke.scenario.test.ts` 的黄金哈希（`c63a8667114b72df`）保持不变且通过；同步更新 `combat/sim/query.test.ts`、`combat/README.md`，并在 `assault-persistence.scenario.test.ts` 补充首射后跨越 `SQUAD_PERIOD` 连续存档恢复（+1/+50 tick）的一致性回归测试。
- **P0 内核序列化与读档首拍网格层干净恢复**（`kernel/serialize.ts`、`kernel/simulation.ts`、`features/logistics/sim/roads.ts`、`features/logistics/sim/attach.ts`、`features/terrain/sim/terrain-api.ts`、`features/terrain/sim/module.ts`）：
  - `restoreState` 将 `i.changedLayers = new Set()` 与 `i.lastChangedLayers = new Set(state.changedLayers)` 移至 `moduleStates` `load()` 循环之后，避免模块加载阶段将存档镜像写入网格层时污染恢复后首拍的 `changedLayers`。
  - `restoreSimulation` 将 `snapshotCache.tick` 钳制为 `Math.max(0, i.tick - 1)`，修复 `tick = 0` 存档恢复触发非负整数校验 `RangeError` 的问题；在 `kernel/determinism.test.ts` 补齐 `tick = 0` 往返与 `load()` 写网格层的单测。
  - 修复读档后首拍的假性脏层写回：`loadRoads` 清零 `env.roadDirty = false`；`terrain-api.ts` `store.load` 清零 `dirty = false`；`terrain/sim/module.ts` 的 `mirror_blocked`（在 `takeDirty() || ctx.tick === 0` 时）及 `logistics/sim/attach.ts` 的 `rebuildTopo` 在调用 `ctx.writeLayer(...).set(...)` 前均执行字节比对，仅数据实际变化时才标脏写入。
- **P1 运行时崩溃自愈与 WebGL 上下文恢复**（`ui/ErrorBoundary.tsx`、`ui/kit/ToastStack.tsx`、`ui/shell-panels.tsx`、`input/intents.ts`、`app/dispatch.ts`、`client/sim-client.ts`、`app/main.tsx`、`app/App.tsx`、`render/GameCanvas.tsx`、`e2e/resilience.spec.ts`）：
  - 主应用 `App.tsx` 使用 `ErrorBoundary` 包覆 `<main>` 内容，捕获渲染异常后呈现本地化回退卡片（`hud.crash_title`、`hud.crash_hint`）并提供重置重开；`ToastStack` 在 Worker 报错条提供可交互重开按钮（`pointer-events: auto`），经 `ToastsPanel` 派发 `runtime.restart` 意图触发 `restart()`。
  - `createSimClient(workerOrFactory)` 支持传入 Worker 工厂；当 `onerror` / `onmessageerror` 置位 `hardFailed` 后，调用 `restart(setup)` 会终止旧实例并新建 Worker 恢复仿真，不再锁死。
  - `GameCanvas.tsx` 挂载 `ContextLossBridge` 监听 `webglcontextlost`（`preventDefault()`、若未暂停则自动暂停模拟）与 `webglcontextrestored`，丢失期间显示本地化恢复遮罩（`hud.webgl_lost` / `hud.webgl_rebuild`），恢复或手动重建时清除丢失状态并递增 `canvasKey` 基于 live worker 最新快照重挂 `<Canvas>`；当 `(!isCaptureMode() && docHidden) || contextLost` 时将 `frameloop` 切为 `"never"`。补充浏览器端 `e2e/resilience.spec.ts`。
- **P2 模块与系统依赖顺序全量钉住**（`app/sim-registry.ts`、`app/sim-order.test.ts`）：
  - `sim-registry.ts` 在注释中明确区分 JS 装配依赖实例化顺序、`PHASES` 阶段顺序与 `modules[]` 注册顺序；`sim-order.test.ts` 以数值元组比较器 `precedes(a, b)` 取代易受十进制字典序误判的数组 `<`，完整钉住 4 组关键顺序：`terrain.blocked_overlay` 先于 `pathing.goals`、`construction` 先于 `units`、`capture.progress` 先于 `vision.recompute`（`capture_fog`），以及 `movement.release_dead` / `construction.free_dead` 先于 `combat.despawn`（`cleanup`）。
- **P3 物流循环拆解与 UI 测试替身清零**（`features/logistics/sim/cycle.ts`、`client/use-snapshot.ts`、`features/construction/ui/BuildMenu.tsx`、`features/squads/ui/ThreatBanner.tsx`、`ui/shell-panels.tsx`、`tooling/ratchet.ts`、`ratchet.json`）：
  - 将 `runCycle` 拆分为 `applySlotRates`、`linkVolumeCaps`、`pathAllocationCap`、`allocateOutbound`、`allocateInbound` 与 `syncMoverEnergyModifiers`，消除超长函数警告。
  - 彻底移除全部 4 处 `vi.mock('react')` 手写 Hook 替身：抽离纯 `.ts` 辅助（`createSnapshotReader`、`scheduleBuildMenuThumbnails`、`selectThreat`/`sameThreat`、`installRejectedToastDrain`）直测状态与定时器，配合 `renderToStaticMarkup` 验证组件输出；并在 `tooling/ratchet.ts` 与 `ratchet.json` 锁定 `viMockReact: 0`。

### 2. 有意设计先例（Intentional Design Precedents，禁止回退）

以下五项为经过权衡的有意设计，已在关键代码处补写英文 `"Why Not"` 注释并在 `AGENTS.md` 固化规则，后续评审或 AI agent 不得在无新 ADR 的情况下擅自“优化”回退：

1. **`pathing` 热循环在边界校验后使用 `as number` 与全量池化回收**（`features/pathing/sim/module.ts`）：在 TypeScript `noUncheckedIndexedAccess` 下，`quadPassableBothWays` 等 Eikonal / 梯度最内层循环访问已完成显式边界校验的定长 `TypedArray` 时，刻意采用编译期 `as number` 类型擦除而非 `?? 0`，避免在最热模拟路径中注入大量冗余空值分支（而 `freeIds.shift() ?? 0` 等稀疏 JS 数组仍保留 `??`）。同时，因为上风 Eikonal 距离场属于全局单调波前，单格阻挡切换即可影响远距离最优路径，`invalidateCells` 刻意采取回收全部池化距离场并配合惰性可恢复 `expandUntil` 重展，而非脆弱的局部波前修补。
2. **`GameCanvas` 在 Active Pause 期间保持 `frameloop="always"`**（`render/GameCanvas.tsx`）：Active Pause 仅暂停模拟 tick 推进，镜头平滑阻尼、Dolly-Zoom 3D↔2D 过渡动画与建造放置幽灵预览仍需逐帧渲染响应，因此禁止在模拟暂停时将 `frameloop` 切为 `"demand"`；`frameloop` 仅在 `(!isCaptureMode() && docHidden) || contextLost` 时切为 `"never"`。暂停期间的 HUD 与小地图零轮询由事件驱动快照订阅保证。
3. **`logistics/sim/cycle.ts` 保持外发（outbound）与回收（inbound）环路分离**：外发分配受仓库库存（`state.stock`）门控、包含节点 `CARGO_RESERVE` 储备槽最后一公里回退、`rankDemands` 排序及清空 `store.bottleneck` 语义；回收导入无库存上限入库、采用反向付费方（`inbound = true`）、无储备回退且独立统计 `unmetExport`。两套循环仅通过 `pathAllocationCap` 共享路径与预算限流计算，不强行合并为带布尔分支的单体循环。
4. **以 `sim-order.test.ts` 钉住模块顺序而非引入内核级拓扑排序器**：全仓模拟模块规模受控且集中于 `app/sim-registry.ts` 装配，影响确定性的核心顺序除读写依赖外还包含结构队列决定实体空闲槽复用顺序等隐式因素；通过 `sim-order.test.ts` 显式断言 4 组关键顺序，比在 `kernel/` 内建声明式 `after:` 拓扑排序框架更静态可审计、零额外抽象成本。
5. **单元与场景测试坚持纯 Node 环境而不引入 `jsdom` / `happy-dom`**（`vite.config.ts`）：`vitest` 统一运行在 `environment: 'node'`。有状态订阅与控制器抽离为纯 `.ts` 辅助函数直接单测，静态展示组件用 `renderToStaticMarkup` 验证输出，真实 DOM 事件、焦点与 WebGL 管线由 Playwright `e2e/` 负责；禁止使用 `vi.mock('react')` 在 Node 中伪造 Hook 运行时。

## 后果

- 第三轮评审确认的确定性、状态恢复、运行时韧性、顺序测试与代码整洁度问题全部闭环并附带回归测试与棘轮守门。
- 通过 `AGENTS.md`、关键文件头部的 `"Why Not"` 注释与本 ADR 的先例清单，后续人机协作者能够直接识别有意设计边界，避免重复误报与无效返工。

## 相关

- [ADR 0017](0017-anti-decay-mechanisms.md)、[ADR 0040](0040-entity-id-reuse-component-reads.md)、[ADR 0041](0041-governance-and-indexes-v2.md)、[ADR 0043](0043-review-remediation.md)、[ADR 0045](0045-second-review-conventions.md)、[ADR 0046](0046-doc-consistency-conventions.md)、[ADR 0055](0055-resumable-upwind-eikonal-and-component-reachability.md)、[ADR 0061](0061-doc-abstraction-and-tuning-records.md)
