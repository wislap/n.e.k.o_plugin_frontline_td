# 客户端交互、HUD、系统菜单与输入现行规约（Living Spec）

> 本文为 **现行规约（Living Spec）**：随代码与规则变化就地覆盖更新，不保留历史补丁堆叠。
> 吸收归档 ADR：[0028](../adr/0028-rendering-camera-picking.md)、[0048](../adr/0048-interaction-modes-and-inspector-contract.md)、[0049](../adr/0049-hud-design-system-and-layout.md)、[0060](../adr/0060-orbital-3d-camera-ray-anchored-controls-and-volume-picking.md)、[0063](../adr/0063-field-visual-pipeline-hud-and-camera-evolution.md)、[0070](../adr/0070-system-pause-menu-overlay-stack-and-preferences.md)、[0072](../adr/0072-construction-hud-preview-and-draft-inspection.md)、[0073](../adr/0073-command-waypoints-trajectory-and-motion-prediction.md)；相关契约见 [ADR 0032](../adr/0032-host-display-autopause.md)（自动暂停）、[ADR 0062](../adr/0062-client-contribution-registry.md)（贡献点装配）与 [ADR 0069](../adr/0069-construction-lifecycle-pause-plan-rebuild-and-capture.md)（建造生命周期）。

## 1. 客户端三态与订阅契约

- **三态分离（集中于 `client/session.ts` 跨局重置）**：
  - `interactionStore`：一级模式（`command` `F1` / `build` `F2` / `logistics` `F3`）与互斥二级工具；
  - `selectionStore`：仅己方可控实体句柄；
  - `inspectorStore`：`hovered` 与 `pinned`（地形格仅可悬停不可固定，支持 `multi_own` 与 `paused_placement`）。
- **零轮询快照订阅**：逐 tick 实体状态绝不进 React/Zustand（渲染在 `useFrame` 直接读快照缓冲）。UI 面板统一经事件驱动的 `useSnapshotValue` 读取引用稳定切片；模拟暂停且无交互时 HUD 与小地图零轮询、零空转重绘。深查检视走强类型 `*Inspection` 契约。
- **贡献点装配**：场景层、HUD 面板、检视器主体、小地图贡献与画布意图由各功能声明并在 `src/app/` 统一装配；客户端壳层严禁导入 `features/*`。

## 2. 双视觉域、8 槽位 HUD 与模式流

- **双域隔离**：局外指挥中心使用深空 FUI 主题（`TitleOverlay` / `HubOverlay` / `WarTableFocusHud` / `HubModalShell`）；局内使用晴野固定信号黄无框胶囊 HUD（`HudShell` 8 槽位 + `RightRail` + 默认收起的 `KeyGuideRail`），原语与 Token 收口于 `src/ui/kit/` 与 `src/ui/styles/`。
- **模式快捷交互**：
  - `F1` 指挥：`1–9` 选队、`Ctrl+1–9` 编队；右键推进、`Ctrl+右键` 驻守、`Shift+右键` / `Ctrl+Shift+右键` 追加路径点（上限 8 步）；轨迹层（`CommandOrderLayer`）仅在 `Shift`/暂停/悬停时显露 ETA，未选中时退为静默脊线。
  - `F2` 建造：`1–9` 直选当前分类内建筑槽位，`bottomLeft` 的 `BuildPreviewPanel` 展示经当前阵营修饰求值后的造价与规格（悬停优先于已选工具）；默认自动切换 2D 视角（可锁定）。
  - `F3` 物流：`R` 进道路工具，默认自动切换 2D 并开启物流覆盖层；`StockPanel` 直接消费模拟侧 `LogisticsNetwork` 流率。

## 3. 主动暂停规划、系统菜单与叠加层栈

- **Active Pause 与暂停草稿**：暂停态下建造/激活/休眠/取消缓冲于 `usePausePlanStore`，右键指令队列缓冲于 `usePauseCommandStore`，`Ctrl+Z` 按 `client/pause-undo.ts` 单调 `seq` 跨队列按时间序撤销；解除暂停时确定性冲刷进模拟层，暂停草稿支持悬停与固定检视。
- **叠加层栈（`useOverlayStore`）与 `installOverlayPauseBridge`**：
  - 统一托管系统暂停枢纽、三分页设置工作台（常规与显示 / 画面与性能 / 键位与操控）、`EndScreen`、不可关闭顶层 `'context-lost'`，以及 Hub 各弹窗；
  - 顶部 `GaugePill` 最左侧集成 `≡` 系统菜单按钮；打开模态弹窗时底层 HUD 设置 `receded` + `inert`；
  - 暂停归属桥区分「菜单触发的临时暂停（关闭恢复原倍速）」与「玩家主动 `Space` 暂停（关闭保持暂停并保留草稿）」；切换/失焦/重开/上下文丢失时清除恢复标记。
- **`Esc` 逐层回退阶梯**：先执行栈顶内部拦截器（改键捕获 / 二次确认 / 搜索清空）→ 关闭栈顶可关闭弹窗 → 取消运转中拆除确认 → 退出二级工具 → 取消固定检视 → 打开系统暂停枢纽。

## 4. 单一真源输入、镜头与纯 Node UI 测试

- **输入与三槽位改键**：按键/鼠标 → 意图 → 命令。`input/keymap.ts` 为唯一真源（含 `WASD`/方向键/`Q`/`E` 镜头键与舰桥 `HUB_INTERACT_CHORD`），支持每动作最多 3 槽位绑定、按层冲突检测、一键原子 Swap 与全 HUD `<Kbd>` 实时刷新。
- **镜头与三维拾取**：R2 全向 3D 轨道阻尼镜头，射线锚定平移/缩放与三维包围体优先拾取（`info2d > 0.3` 时 2D 视图优先命中屋顶上方空军）；`Tab` 触发 3D↔2D Dolly-Zoom 过渡，中远视距锁定基准高度水平滑翔，近距特写贴合平滑高程。
- **纯 Node UI 测试纪律**：单元测试运行于纯 Node（不引入 `jsdom`/`happy-dom`，严禁 `vi.mock('react')` 替身），状态控制器抽离为纯 `.ts` 单测，静态结构用 `renderToStaticMarkup`，真实 DOM 与双后端交互交由 `frontend/e2e/` 7 套件验证。
