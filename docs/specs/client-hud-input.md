# 客户端交互、HUD、系统菜单与输入现行规约（Living Spec）

> 本文为 **现行规约（Living Spec）**：随代码与规则变化就地覆盖更新，不保留历史补丁堆叠。
> 吸收归档 ADR：[0028](../adr/0028-rendering-camera-picking.md)、[0048](../adr/0048-interaction-modes-and-inspector-contract.md)、[0049](../adr/0049-hud-design-system-and-layout.md)、[0060](../adr/0060-orbital-3d-camera-ray-anchored-controls-and-volume-picking.md)、[0063](../adr/0063-field-visual-pipeline-hud-and-camera-evolution.md)、[0070](../adr/0070-system-pause-menu-overlay-stack-and-preferences.md)、[0072](../adr/0072-construction-hud-preview-and-draft-inspection.md)、[0073](../adr/0073-command-waypoints-trajectory-and-motion-prediction.md)、[0084](../adr/0084-unified-hdr-industrial-battle-rendering-and-denoised-topdown.md)；相关契约见 [ADR 0032](../adr/0032-host-display-autopause.md)（自动暂停）、[ADR 0062](../adr/0062-client-contribution-registry.md)（贡献点装配）与 [ADR 0069](../adr/0069-construction-lifecycle-pause-plan-rebuild-and-capture.md)（建造生命周期）。

## 1. 客户端三域存储与订阅契约

- **三域清晰隔离（App/Host · Hub · Match）**：
  - **App/Host 域**：持久偏好（`client/preferences.ts` 托管，与 `DebugPanel` 临时 `debugGraphicsOverride` 分层隔离，设置页改单项仅清对应覆写）与不可关闭顶层 `'context-lost'` 叠加层；
  - **Hub 域**：`useHubStageStore`（纯数据 store，`useStationOverlaySync` 归位 `ui/hub/useStationOverlaySync.ts`）、`useWarTableStore` 与 `'hub-*'` 弹窗；
  - **Match 域**：`interactionStore`（一级模式 `command`/`build`/`logistics` 与互斥二级工具，拆除确认按需订阅选区无导入期副作用）、`selectionStore`（仅己方可控实体）、`inspectorStore`（`hovered` / `pinned`）、`cameraStore`、`uiStore` 单局遥测瞬态（`renderStats`/`gpuStats`）及对局弹窗（`'pause'`/`'settings'`/`'end-screen'`），由 `client/session.ts` 的 `resetClientState()` 调用 `resetMatchOverlays()` 统一重置而不误伤 App/Hub 状态。
- **零轮询快照与事件流订阅**：逐 tick 实体状态绝不进 React/Zustand（渲染在 `useFrame` 直接读快照缓冲）；`sim-client.ts` 钳制 `MAX_INTERP_INTERVAL_MS = 250` 防止暂停恢复漂移，并提供 O(1) 快路径与顺序切片的 `eventsSince(cursor)`。UI 面板（`StockPanel`/`RoadPanel`/`SquadPanel`/检视器）在收起或非激活态门控卸载快照订阅，小地图经 `MinimapRasterDef.subscribe` / `MinimapMarkDef.subscribe` 响应暂停态 `Ctrl+Z` 变更。
- **贡献点装配**：场景层、HUD 面板、检视器主体、小地图贡献、音频贡献（[audio.md](audio.md)）与画布意图由各功能声明并在 `src/app/` 统一装配；客户端壳层严禁导入 `features/*`。

## 2. 双视觉域、8 槽位 HUD 与模式流

- **局外**：深空 FUI 主题（`TitleOverlay` / `HubOverlay` / `WarTableFocusHud` / `HubModalShell`）。翼板、状态点、徽章、危险栏与焦点环通过 CSS Modules `composes` 复用 `ui/hub/HubShared.module.css`，War Table 交互控件保留 `:focus-visible`。
- **局内**：晴野固定信号黄无框胶囊 HUD，由 `HudShell` 8 槽位、`RightRail` 和默认收起的 `KeyGuideRail` 组成。
- [HUD 文字预热](../../frontend/src/ui/Hud.tsx)仅在出击转场中分帧排版本地化文字样本。样本不参与交互和可访问性树，转场结束或取消后卸载。战场面板及其快照订阅仍在着陆时启用。
- **浮空文字**：`RightRail`、`StockPanel` 与默认 `surface="scrim"` 的 `SegmentedTabs` 复用 [tokens.css](../../frontend/src/ui/styles/tokens.css) 中的 `--surface-hud-scrim` 和 `--text-shadow-scrim`，保证强光下可读。面板内嵌倍速切页用 `surface="inline"` 避免嵌套毛玻璃。
- **继承边界**：自带底色的组件在自身样式中重置 `text-shadow: none`，避免继承父级字影，见 [Kbd](../../frontend/src/ui/kit/Kbd.module.css) 和 [RateBadge](../../frontend/src/ui/kit/RateBadge.module.css)。
- **模式快捷交互**：
  - `F1` 指挥：`1–9` 选队、`Ctrl+1–9` 编队；右键推进、`Ctrl+右键` 驻守、`Shift+右键` / `Ctrl+Shift+右键` 追加路径点（上限 8 步）；`CommandOrderLayer` 通过统一 `CommandGroupSubject` 管线（`command-order-emit.ts` / `command-order-geometry.ts`）渲染小队、散兵与悬停预览（单调前向游标防折返吞段、同 `goalId` 分簇防撞键、格心归一化与部分选中准确预览）。
  - `F2` 建造：`1–9` 直选当前分类内建筑槽位，`bottomLeft` 的 `BuildPreviewPanel` 展示经当前阵营修饰求值后的造价与规格（悬停优先于已选工具）；默认自动切换去噪 3D 正交俯视（可锁定），激活建造/道路/拆除工具时在地形光标处显现 `r = 13.5` 径向勘测网格。
  - `F3` 物流：`R` 进道路工具，默认自动切换 2D 并开启物流覆盖层；`StockPanel` 将模拟侧无状态稳态 `LogisticsNetwork` 流率与客户端 5 秒（100 tick）滑动窗口突发消费聚合器（`features/logistics/ui/burst-rates.ts` 消费 `LogisticsBurstConsumedEvent`）叠加展示。

## 3. 主动暂停规划、系统菜单与叠加层栈

- **Active Pause 与暂停草稿**：暂停态下建造/激活/休眠/取消缓冲于 `usePausePlanStore`（批量激活/停用写入单条原子批历史，一步 `Ctrl+Z` 全量撤回），右键指令队列缓冲于 `usePauseCommandStore`（`flushed` 条目与未冲刷 `history` 彻底隔离，撤销不复活已执行轨迹），`Ctrl+Z` 按 `client/pause-undo.ts` 单调 `seq` 跨队列按时间序撤销；解除暂停时确定性冲刷进模拟层。
- **叠加层栈（`useOverlayStore`）与 `ownerOverlayId` 归属**：
  - 统一托管系统暂停枢纽、四分页设置工作台（常规与显示 / 画面与性能 / 音频 / 键位与操控）、`EndScreen`、不可关闭顶层 `'context-lost'`，以及 Hub 各弹窗；`resolveOverlayLayer(stack, id)` 为唯一层级派生真源（集中于 `HubModalShell`，消除 7 个弹窗重复计算与透传）；
  - `registerEscapeInterceptor(fn, ownerOverlayId?)` 显式声明归属：`null` 仅在底台（`stack.length === 0`）生效，指定 ID 仅在栈顶为该弹窗时生效；`WarTableFocusHud`、`PauseHubCard` 与 `ControlsSection` 在失去栈顶/处于 `inert` 时停用全局键盘监听并取消确认/录键态，彻底阻断底层抢键；
  - 暂停归属桥区分「菜单触发的临时暂停（关闭恢复原倍速）」与「玩家主动 `Space` 暂停（关闭保持暂停并保留草稿）」；切换/失焦/重开/上下文丢失时清除恢复标记。
- **`Esc` 逐层回退阶梯**：`'context-lost'` 置顶拦截 → 栈顶归属拦截器（改键捕获 / 二次确认 / 搜索清空）→ 关闭栈顶可关闭弹窗 → 取消运转中拆除确认 → 退出二级工具 → 取消固定检视 → 打开系统暂停枢纽。

## 4. 单一真源输入、镜头与纯 Node UI 测试

- **输入与三槽位改键**：按键/鼠标 → 意图 → 命令。`input/keymap.ts` 为唯一真源（含 `WASD`/方向键/`Q`/`E` 镜头键、完整纳入冲突检测与原子 Swap 的 `build.category.1..9`，以及舰桥 `HUB_INTERACT_CHORD`）；`?` 跨键盘布局回退检查改绑后的镜头键，下游 `canvas-intents.ts` 补齐工具/模式守卫防止拖拽中途切模式误执行。
- **指针与预览**：输入层记录画布内的指针位置，捕获拖动期间仍更新，离开、取消或输入受阻时清除预览。战斗镜头更新后、场景图层绘制前，指针、镜头矩阵或画布尺寸变化均通过同一套拾取处理刷新悬停与建造预览。建造、拆除和道路工具在画布外松开左键时取消该次操作，返回画布内松手则按释放位置和当前镜头拾取。
- **镜头与三维拾取**：R2 全向 3D 轨道阻尼镜头（观战最低仰角放宽至 `SPECTATE_MIN_PITCH_DEG = 13°`），射线锚定平移/缩放与三维包围体优先拾取（`CanvasInputEnv.tacticalBlend` 注入连续 `cameraTransitionState.blend`，3D 模式下禁止空军被地面 2D 回落幽灵拾取；已移除旧 `info2d` 皮肤分支与偏好项）；`Tab` 触发 3D↔2D Dolly-Zoom 过渡。手动切换匹配地面视野，建造和物流自动切换时限制低仰角造成的视野过度扩大。两者均保留进入前的观战视距，战术视角平移和转向不改变返回视距，调整缩放或重置俯角后按新视野重新匹配。中远视距锁定基准高度水平滑翔，近距特写贴合平滑高程。
- **纯 Node UI 测试纪律**：单元测试运行于纯 Node（不引入 `jsdom`/`happy-dom`，严禁 `vi.mock('react')` 替身），状态控制器抽离为纯 `.ts` 单测，静态结构用 `renderToStaticMarkup`，真实 DOM 与双后端交互交由 `frontend/e2e/` 7 套件验证。
