# 0075. 数据驱动空中移动层、空军与多投送弹道渲染及基础战术内容扩充

- 状态：已采纳
- 实现：已实现
- 日期：2026-12-04
- 决策者：wislap
- 批次：Milestone B 空中移动层与局内战术扩充
- 领域：模拟
- 部分取代：0010（补齐数据驱动的空中移动类与跨建筑/悬崖/水体通航、分离层隔离与建造占位忽略）
- 部分取代：0011（补齐追踪导弹与抛物线溅射弹道渲染表现）

## 背景

在 [ADR 0074](0074-combat-elevation-domain-grants-and-kpi-telemetry.md) 补齐正交战斗原语、`ground/air` 目标空间域划分与运营建筑 `factionGrant` 后，主基地周边仍然只有单一地面移动类与寥寥数种建筑/兵种。为真正激活防空（AA）与空军对抗、迫击炮抛物线轰炸、减速控制塔、高地雷达增益与重甲破甲生态，需要：

1. **真正独立的空中运动底层**：空中单位必须能够飞越建筑、悬崖、深水与岩石，不受地形表面减速影响，不与地面单位碰撞分离，也不阻塞地面建筑工地摆放，且不得在模拟逻辑中写死 `'frontline_td:air'` 判断（遵守 [ADR 0014](0014-data-driven-boundaries.md)）。
2. **多维度渲染可视化**：空中单位需在 3D 视角清晰悬停、具备无人机轮廓与地面投影锚点；防空追踪导弹、迫击炮抛物线与落点 AoE 冲击圈需要直观可读的弹道表现。
3. **局内内容库与战区梯度扩充**：在基础包中扩充完整的防空/空军/重甲/控制/雷达设施，并将升级版防空与重甲敌军组合率先投入 `canyon_02`，同时保持新手战区 `proto_01` 的既有玩法基线与 E2E 交互兼容。

## 决策

### 1. 数据驱动空中移动层（`terrain` / `pathing` / `movement` / `construction`）

- **`movementClassSchema` 声明式能力字段（`features/terrain/content.ts`、`content/load.ts`）**：
  - 新增可选布尔/枚举字段（默认全为地面行为）：`ignoresBlockers?: boolean`、`ignoresHeight?: boolean`、`ignoresSurfaceSlow?: boolean`、`layer?: 'ground' | 'air'`。
  - 模拟层只查询能力标记，严禁任何移动类 ID 字符串分支。
- **`TerrainApi`、流场失效、分离隔离与工地占位过滤**：
  - `createTerrainModule` / `createTerrainApi` 接收可选 `MovementClassCapabilities[]`，暴露 `ignoresBlockers(cls)`、`ignoresHeight(cls)`、`separationLayer(cls)`，并在 `speedBpAt(x, y, cls)` 遇 `ignoresSurfaceSlow` 时返回 `10000`。
  - `staticEdgePassable` 对 `ignoresHeight` 跳过坡道/高差校验；`edgePassable` 与 `passable` 对 `ignoresBlockers` 跳过建筑动态阻挡层；`pathing` 的 `grid-cache.ts` 与 `invalidateCells` 对 `ignoresBlockers` 类跳过缓存清空与流场回收，建筑建造不再打断空中单位导航。
  - `movement` 的 `separate.ts` 在 `resolvePair` 中对 `separationLayer` 不同的实体立即跳过，实现空地无碰撞错层重叠、空中与空中正常分离；`steer.ts` 将 `unit.cls` 传入 `terrain.speedBpAt`。
  - `construction` 的 `moversInside` 跳过 `ignoresBlockers` 单位，空中单位悬停飞越不会阻挡地面建造或蓝图开工。
- **基础包接入**：`movement-classes.ts` 新增 `frontline_td:air`（四项空中标记全开），`surfaces.ts` 全部 6 种地表（含深水与岩石）开放 `'frontline_td:air': 10`。

### 2. 空中轮廓、悬停投影与多弹道渲染（`units/render` / `combat/render`）

- **无人机实例与悬停锚点（`units/render/`）**：
  - 新增 `drone-geometry.ts` 程序化双旋翼无人机几何体，复用 `aSlot` 与主题材质，由 `UnitsLayer.tsx` 按 `u.domain === 'air'` 自动分流至独立 `InstancedMesh`。
  - 3D 视图下空中单位悬停高度为 `AIR_HOVER_Y = 2.6`（随 2D 战术切换平滑压平），地面绘制半透明投影圆盘提示真实占地格；`UnitHpBars.tsx` 与能量格指示点同步抬升。
- **三类投送视觉表现（`combat/render/beams.ts`、`BeamsLayer.tsx`）**：
  - `ShotPayload` 可选携带 `srcAir` / `dstAir`（仅空中端点下发）；`instant` 保持即时消隐射线，`homing` 呈现青色高速追踪尾迹，`ballistic` 绘制金色高弧抛物线并在着弹后展示 `220ms` 扩散 AoE 冲击圈。

### 3. 基础战术单位/建筑扩充与战区分布（`content/frontline_td/`）

- **单位**：新增玩家单位 `interceptor_drone`（空战/对地截击无人机）、`vanguard_mech`（高护甲破甲重装机甲）；新增敌军单位 `wasp`（空中毒蜂）、`beetle`（高护甲重甲甲虫）。
- **建筑与新轮廓/徽章**：新增 `tactical_radar`（物流栏高价雷达站，运营授予全阵营视野 `+15%` 与地面射程 `+10%`）、`cryo_tower`（空地低温减速塔）、`aa_battery`（对空追踪导弹防空阵地）、`mortar_battery`（远程带盲区抛物线溅射重迫击炮）、`drone_hangar`（无人机库）、`heavy_bay`（重装机甲厂）与敌方空陆核心 `spire_hive`；原有 `turret` 明确限定 `targetDomains: 'ground'`。配套新增 5 套通过全量法线/边界测试的程序化建筑剪影与屋顶徽章，并在 `zh-CN.json` / `en.json` 全量翻译（保证 `Digit1` 仍为 `车站`、`炮塔` 关键词唯一对应 `turret`）。
- **战区分级**：`proto_01` 维持地面新手引导基准（classic `hive`），`canyon_02` 升级为 `spire_hive` 与开局空地重甲混编。

## 后果

- 空中移动、高空悬停/阴影锚点、AA 追踪弹道、迫击炮 AoE 冲击波与雷达阵营光环全部以零硬编码方式接入现役模拟与渲染管线。
- 因基础包注册 `frontline_td:air` 使 `frontline_td:ground` 索引按字典序从 `0` 顺延为 `1`（[ADR 0022](0022-match-setup-content-ids-packs.md)）并扩展了单位/建筑表，下列黄金哈希按确定性验证（双跑 + 读档一致）更新：
  - `frontend/src/features/movement/sim/determinism.test.ts`：`GOLDEN_HASH` 更新为 `2665b31dcd8d97da`。
  - `frontend/eval/match-smoke.scenario.test.ts`：`GOLDEN_HASH` 更新为 `b332c75ab4a127e1`。
- 同时修复了一批使用真实 `BASE_PACK_CONTENT` 但仅构造 1 元地表 `costs: [10]` 或硬编码 `createPathingModule(..., 1)` 的测试夹具，使其对多移动类扩展保持弹性。
