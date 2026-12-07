# 0072. 建造栏槽位快选、建造预览卡片与暂停草稿检视

- 状态：已归档（见 docs/specs/client-hud-input.md）
- 实现：已实现
- 日期：2026-12-03
- 决策者：wislap
- 批次：局外指挥中心与存档底座
- 领域：UI
- 部分取代：0048（F2 数字键 1–9 由分类切换改为建造栏当前分类内槽位直选；`PinnableSubject` 新增 `paused_placement` 变体以支持暂停草稿悬停与固定检视）
- 部分取代：0049（F2 数字键 1–9 由分类切换改为建造栏当前分类内槽位直选；`bottomLeft` 槽位新增 `construction.buildPreview` 建造预览卡片）

## 背景

在 [ADR 0048](0048-interaction-modes-and-inspector-contract.md)、[ADR 0049](0049-hud-design-system-and-layout.md) 与 [ADR 0069](0069-construction-lifecycle-pause-plan-rebuild-and-capture.md) 之后，建造栏和暂停规划草稿已经落地，但仍存在三处高频交互体验缺口：

1. **`F2` 数字键 `1–9` 闲置且按分类切换效率低**：原先预留的“按 `1–9` 切换建造分类”仅覆盖少量分类标签，无法快速点选具体建筑；玩家进入 `F2` 后仍须反复用鼠标在底部建造栏点击建筑卡片。
2. **选建筑前缺少结构化属性预览**：底部建造栏卡片紧凑，仅能显示名称、缩略图与基础造价，玩家在决定是否放置或比较不同建筑时看不到经当前阵营修饰求值后的工时、血量、视野、武器/产线/物流半径与供货摘要。
3. **暂停期规划草稿无法像实建实体一样检视与切换**：[ADR 0069](0069-construction-lifecycle-pause-plan-rebuild-and-capture.md) 将暂停期建造操作缓存在客户端 `usePausePlanStore`，但玩家无法通过悬停或点击固定来查看单条暂停草稿的属性、原地切换休眠蓝图与恢复即建，或定向取消某一条草稿。

## 决策

### 1. `F2` 数字键 `1–9` 当前分类槽位直选与 `useBuildMenuStore`

- **共享建造栏状态（`features/construction/ui/build-menu-store.ts`）**：新增 `useBuildMenuStore` 统一维护当前激活的分类过滤 `category` 与鼠标悬停卡片 `hoveredKindId`，在退出 `build` 模式时自动清空 `hoveredKindId`，并接入 `registerSessionReset` 确保跨局重置。
- **当前分类内槽位直选**：`input/keymap.ts` 在 `build` 层绑定 `Digit1`–`Digit9`（`bindable: false`、`hiddenInSettings: true`，沿用 `build.category.${slot}` / `build.category_digit` 意图路由至 `app/dispatch.ts`），经 `selectBuildDigitSlot(db, snapshot, slot)` 选中当前分类列表中的第 `slot` 张可用建筑卡片（再次按同一槽位退出放置工具）；`BuildMenu` 选中项变更时以 `scrollIntoView({ inline: 'nearest', block: 'nearest' })` 保证窄屏下目标卡片滚动入视野。

### 2. 左下建造预览卡片（`construction.buildPreview`）与共享属性剖面

- **共享属性剖面与展示原语（`structure-catalog.ts`、`StructureSpecSummary.tsx`）**：抽离 `computeStructureBuildProfile` 与 `StructureSpecSummary`，结合当前观察者阵营修饰统一计算建筑造价（含库存对比）、建造工时、血量、视野及武器/生产/物流规格，供建造预览与暂停草稿检视器复用。
- **`BuildPreviewPanel`（`features/construction/ui/BuildPreviewPanel.tsx`）**：通过 `createConstructionHudPanels` 注册为 `construction.buildPreview`（`slot: 'bottomLeft'`，`order: 10`，排在 `shell.selectionBadge` `order: 20` 之前）。仅在 `mode === 'build'` 且存在悬停卡片或当前处于 `place` 工具时渲染（**悬停卡片优先于已选工具卡片**），其余状态下直接返回 `null` 零快照订阅。

### 3. 暂停规划草稿检视器（`PinnableSubject.paused_placement` + `PausedPlacementInspector`）

- **检视器契约扩展（`client/inspector-store.ts`）**：`PinnableSubject` 新增 `{ kind: 'paused_placement'; draftId: number }` 变体，纳入 3D/2D 射线拾取（`features/selection/ui/pick-ray.ts`、`pick.ts`）与焦点范围圈渲染（`selection-highlights.ts`，按草稿建筑规格展示武器/服务/连接范围圈）。
- **`PausedPlacementInspector`（`features/construction/ui/PausedPlacementInspector.tsx`）**：通过 `defineInspectorSubject` 注册 `pausedPlacementSubject`（`inspects: false`，零 Worker 深查请求）。悬停或固定暂停草稿时展示计划状态（休眠蓝图 / 恢复即建）、占地、坐标与 `StructureSpecSummary`；固定态提供「切换休眠蓝图 / 恢复即建」（切换为直接建造前经 `evaluatePlacement` 校验合法性）与「取消该草稿」操作；草稿被撤销或恢复冲刷后自动取消固定并返回 `null`。

## 放弃的方案

1. **按原 ADR 0048 预留把 `F2` `1–9` 绑定为建造分类 Tab**：分类数很少且已有显式分类标签，把宝贵的 `1–9` 键位用于当前分类内建筑槽位直选能显著缩短高频建造路径。
2. **在建造栏卡片内直接展开全部建筑参数或使用悬浮 Tooltip**：会大幅撑高 `bottomCenter` 破坏 `800×600` 防重叠预算，且悬浮层易遮挡画布；复用既有 `bottomLeft` 槽位与 `TacticalPanel` 原语保持布局稳定且零额外窗口。
3. **仅允许 `Ctrl+Z` 顺序撤销暂停草稿、不支持单独拾取检视**：暂停期批量铺设多座建筑后难以定向修改或移除较早的一座；将其纳入既有 `PinnableSubject` 与 `InspectorPanel` 体系保持“万物皆可悬停/固定检视”的统一交互语言。

## 后果

- **正面**：`F2` 键盘建造流与建筑属性查阅形成完整闭环；暂停规划草稿具备与实建蓝图一致的悬停、固定、范围圈预览与就地编辑能力；`StructureSpecSummary` 避免了建造预览与草稿检视重复拼装规格展示。
- **约束与成本**：`F2` `1–9` 保持不可改键（`bindable: false`、`hiddenInSettings: true`）以避免与 `F1` 编队数字键产生配置复杂度；后续若新增建造分类过滤规则，须通过 `listBuildMenuStructures` 保持 `BuildMenu` 与 `selectBuildDigitSlot` 顺序同源。
