# 0077. 星环星带新星球双战区、中立遗迹部署与合同大厅浮窗

- 状态：已归档（见 docs/specs/meta-and-saves.md）
- 实现：已实现
- 日期：2026-12-04
- 决策者：wislap
- 批次：Milestone D 新星球战区、中立遗迹与合同大厅
- 领域：内容
- 部分取代：0076（在双货币合同框架上扩充多扇区战役序列与独立合同大厅筛选界面）

## 背景

在 [ADR 0076](0076-foundry-academy-dual-currency-and-contract-kpis.md) 上线工程研发所、指挥学院与双货币合同 KPI 结算后，实际战区与星球合同内容仍受限于两项瓶颈：

1. **新战区与既有新原语未成体系联演**：[ADR 0074](0074-combat-elevation-domain-grants-and-kpi-telemetry.md)（高地 `height=2` 射程/视野与 `factionGrant`）、[ADR 0075](0075-air-movement-layer-visuals-and-tactical-content-pack.md)（空中绕海越崖机动）以及 [ADR 0069](0069-construction-lifecycle-pause-plan-rebuild-and-capture.md)（可占领 `neutralRuins`）虽在引擎就位，但 `proto_01` 与 `canyon_02` 均无 `neutralRuins`、亦缺乏二级高地要塞与深海群岛跨海补给地形。
2. **多合同管理挤占主屏布局**：随着合同增至单/多星区 5 份且每份附带 KPI 与奖励明细，内联按钮条难以完整展示合同内容，也容易挤压 `800×600` Hub 布局。

## 决策

### 1. 两张内置新战区地图与剧本（`content/frontline_td/maps/`、`scenarios.ts`）

- **`frontline_td:citadel_03`（堡垒高脊 · 03，96×64）**：
  - 构造三级高度地形（`height 0` 平原、`height 1` 台地与护台、`height 2` 中央堡垒山巅），配合 `r`（`0↔1`）与 `R`（`1↔2`）斜坡以及深水护城壕（`~`）约束地面重兵路径、放大空军跨水突防价值。
  - 在 `sector_citadel_03` 中启用 2 处开局中立遗迹（`ruin_west_overlook`、`ruin_south_depot`），使开局侦察抢占直接产出物流锚点与 KPI 计数。
- **`frontline_td:archipelago_04`（碎屿群岛 · 04，96×64）**：
  - 以深水海域分隔 5 座战术岛屿，由窄堤桥与浅水涉渡串联；空中虫群跨海自由机动，地面部队围绕桥头据点与 2 处岛礁中立遗迹（`ruin_north_atoll`、`ruin_south_atoll`）展开拉锯。
- **`proto_01` 与 `canyon_02` 保持原貌**：保障原有平衡、回归基线与 E2E 用例完全稳定。

### 2. 第二条跨星区合同「星环星带」与顺序解锁链路（`foundry-and-contracts.ts`）

- 新增单星区高阶合同 `frontline_td:project_sector_citadel`，以及 3 扇区序贯战役合同 **`frontline_td:project_star_belt`**：`sector_canyon_02`（`isStart: true`）→ `sector_citadel_03`（边界支援 `bonus_canyon_to_citadel`）→ `sector_archipelago_04`（边界支援 `bonus_citadel_to_archipelago`），并配备遗迹联网、主网稳态与堤桥防断链 3 项核心 KPI。
- 保留 `frontline_td:project_red_ridge` 为 `isDefault: true` 默认合同并处于注册表排序首位，确保全新存档体验与现有测试不漂移。

### 3. 星球合同大厅浮窗（`ContractsModal`、`overlay-store.ts`、`HubScreen.tsx`）

- 扩展 `HubOverlayId` 新增 `'hub-contracts'`，以独立浮窗 [ContractsModal.tsx](../../frontend/src/ui/hub/ContractsModal.tsx) 替代 Hub 主卡内联合同碎片按钮。
- 浮窗完整展示每份合同的星区链路、基础三币奖励、KPI 清单及达标赏金；在已有未竣工合同时转签提供防误触二次确认，并在 [AppRoot.tsx](../../frontend/src/app/AppRoot.tsx) 落盘前以 `'campaign_end'` 触发自动滚动备份。

## 后果

- 正面：游戏现已拥有 4 张地形机制各异的战区地图、2 条可串联跨星区推进的星球主线（含单线递进解锁与边界支援）、4 处实战级中立遗迹以及结构清晰的「合同大厅 / 研发所 / 学院」三大局外浮窗系统。
- 代价与约束：本地 `SaveStorage`（`frontline_td.v2.*`）仍沿用浏览器的 `localStorage` 适配层，与 NEKO Python 宿主的持久化目录联动留在后续独立里程碑接入。

## 证据

- 新地图与剧本：`frontend/src/content/frontline_td/maps/citadel_03.ts`、`frontend/src/content/frontline_td/maps/archipelago_04.ts`、`frontend/src/content/packs.ts`、`frontend/src/content/frontline_td/scenarios.ts`、`frontend/src/content/frontline_td/foundry-and-contracts.ts`
- 合同大厅与 Hub：`frontend/src/client/overlay-store.ts`、`frontend/src/ui/hub/ContractsModal.tsx`、`frontend/src/ui/hub/ContractsModal.module.css`、`frontend/src/ui/hub/HubScreen.tsx`、`frontend/src/app/hub-view-model.ts`、`frontend/src/app/AppRoot.tsx`
- 验证：`frontend/src/content/load.test.ts`、`frontend/src/content/meta-catalog.test.ts`、`frontend/src/app/new-planet-sectors.scenario.test.ts`、`frontend/src/ui/hub/HubScreen.test.tsx`、`frontend/e2e/hub.spec.ts`
