# 0076. 工程研发所、指挥学院双货币体系与星球合同 KPI 系统

- 状态：已归档（见 docs/specs/meta-and-saves.md）
- 实现：已实现
- 日期：2026-12-04
- 决策者：wislap
- 批次：Milestone C 局外双货币成长与合同 KPI
- 领域：内容
- 部分取代：0071（在既定 v1 档案与指挥中心架构上扩充 `research`/`practice` 双货币解锁、单/多星区合同及 KPI 结算）
- 部分取代：0075（为 6 座新增战术建筑附加 `requiresUnlock` 研发所解锁门禁）

## 背景

在 [ADR 0071](0071-meta-foundation-hub-lifecycle-and-local-saves.md) 建立指挥中心（Hub）、教条系统、三选一指令与分槽本地存档后，以及 [ADR 0075](0075-air-movement-layer-visuals-and-tactical-content-pack.md) 扩充了防空阵地、无人机机库、低温抑制塔、迫击炮阵地、战术雷达站与重装整备坞后，星际拓荒公司题材需要一条清晰的局外长期驱动闭环：

1. **双货币正交分工**：玩家除信用点（`credits`）外，需要通过合同与 KPI 获取 **科研点（`research`）** 用于 **工程研发所（Engineering Foundry）** 永久解锁战术建筑蓝图与单位线，以及 **实践点（`practice`）** 用于 **指挥学院（Command Academy）** 解锁高阶学说并保留同组零沉没成本自由切换。
2. **星球合同与核心 KPI**：早期单星区快速勘探/防空试炼合同与多星区走廊工程并存，每份合同可声明迷雾安全的考核 KPI（最长耗时、断电停火累计、物流被拦截周期、峰值兵力、据点占领），由纯领域层结算并在战后结算与邮件审计中发奖。
3. **v1 存档零破坏兼容与 800×600 视口约束**：既有 `PlayerProfileV1`（`schemaVersion: 1`）玩家存档不得触发损坏或高版本只读拦截；指挥中心主布局在 800×600 下不得因新增设施与双货币而把「部署出击」挤出首屏或挤占 TopBar。

## 决策

### 1. 档案双货币与 v1 向后兼容（`src/meta/profile.ts`）

- 保留 `schemaVersion: 1` 不升版本；`profile.ts` 导出 `RESEARCH_CURRENCY_KEY = 'research'` 与 `PRACTICE_CURRENCY_KEY = 'practice'`。
- `createDefaultProfile()` 与 `sanitizeCurrencies()` 自动把缺失的 `research` 与 `practice` 初始化为 `0`，旧版 v1 存档可无缝升级加载。
- `sanitizeProfile()` 在清洗 `equippedDoctrines` 时同步校验 `metaUnlocks`，凡 `unlockCostPractice > 0` 但尚未写入 `metaUnlocks` 的学院学说会被安全剥离并标记 `sanitizedDroppedIds` 以触发迁移前备份。

### 2. 工程研发所与指挥学院纯领域解锁（`src/content/` + `src/meta/progression.ts`）

- **结构解锁门禁（`content/frontline_td/structures.ts`）**：仅对 Milestone B 新增的 6 项高阶设施（`aa_battery`、`drone_hangar`、`cryo_tower`、`mortar_battery`、`tactical_radar`、`heavy_bay`）设置 `requiresUnlock`，保留基础 7 项建造成分默认解锁以维持开局节奏与建造型快捷键行为。
- **科技树定义与校验（`content/meta-schema.ts`、`content/meta-catalog.ts`、`content/frontline_td/foundry-and-contracts.ts`）**：新增 `FoundryNodeDef`（分 `air_defense` / `fire_support` / `heavy_recon` 三分支），启动加载时强校验 `unlockId` 绑定存在性、前置依赖无环（DAG）与关联建筑一致。
- **纯解锁动作（`meta/progression.ts`）**：
  - `unlockFoundryNode(profile, metaCatalog, nodeId)` 校验前置 `unlockId` 均已在 `simUnlocks` 且 `research >= costResearch`，扣减 `research` 并写入有序 `simUnlocks`（经 `composeMatchSetup` 透传至 `carryIn.unlocks`）。
  - `unlockAcademyDoctrine(profile, metaCatalog, doctrineId)` 校验 `practice >= unlockCostPractice`，扣减 `practice` 并写入 `metaUnlocks`；`equipDoctrine()` 禁止装配未解锁学说，解锁后可与同组基础学说零成本切换。新增第三学说组 `frontline_td:group.aerospace` 与 4 项学院进阶学说。

### 3. 单/多星区星球合同与迷雾安全 KPI 结算（`src/meta/campaign.ts`）

- 扩充 `CampaignProjectDef`：`tier`（`'single_sector' | 'multi_sector'`）、`isDefault`、`sectorRewardResearch/Practice`、`completionRewardResearch/Practice` 及 `kpis: readonly ContractKpiDef[]`。保留 `project_red_ridge` 作为 `isDefault: true` 默认合同，新增单星区合同 `project_sector_recon`（`proto_01` 遗迹与投送考核）与 `project_sector_skywall`（`canyon_02` 电网与护航考核）。
- `evaluateContractKpis()` 严格读取 [ADR 0074](0074-combat-elevation-domain-grants-and-kpi-telemetry.md) 提供的迷雾安全 `MatchSummaryChannel` 遥测字段（`tick`、`powerOutEntityTicks`、`interceptedCycles`、`peakUnitsAlive`、`capturesCompleted`），支持 `max_duration_ticks`、`max_power_out_ticks`、`max_intercepted_cycles`、`min_peak_units`、`min_captures` 五类指标。
- `settleMatch()` 在首次攻克已解锁扇区且取得胜利时发放基础奖励 + 已达成 KPI 奖励（同时入账 `credits` / `research` / `practice`）；重玩已攻克扇区返回 KPI 达标情况但不重复发放奖励，杜绝刷分漏洞。

### 4. Hub 浮窗化设施与结算 KPI 展示（`src/client/overlay-store.ts`、`src/ui/hub/`、`src/ui/EndScreen.tsx`）

- 遵循 [ADR 0070](0070-system-pause-menu-overlay-stack-and-preferences.md) 统一浮窗栈：新增 `'hub-foundry'` 与 `'hub-academy'`，分别渲染 `FoundryModal` 与 `AcademyModal`（支持焦点陷阱与 `Esc` 逐层关闭）。
- Hub 主界面仅在左侧工程卡内追加紧凑双货币徽章、「工程研发所 / 指挥学院」入口按钮及竣工/空档期的单双星区合同选择器，TopBar 按钮集合与右侧「部署出击」首屏可达性在 800×600 下保持不变。
- `EndScreen` 新增科研点、实践点入账展示与 `end-kpi-list` 逐条达标清单。

## 后果

- 正面：研发所蓝图解锁（`simUnlocks`）与学院学说解锁（`metaUnlocks`）职责彻底分离且完全由数据表与纯函数驱动；单星区合同与多星区工程共用同一 `CampaignProjectDef` 与结算管线，无需两套状态机。
- 代价与约束：任何扩展 `CampaignProjectDef` 的默认入口必须保留 `isDefault: true` 与排序首位的 `project_red_ridge`；后续新增 KPI 指标需先在 `MatchSummaryChannel` 中保证对局内信息迷雾无泄漏后再暴露给 `ContractKpiMetric`。

## 证据

- 模式与校验：`frontend/src/content/meta-schema.ts`、`frontend/src/content/meta-catalog.ts`、`frontend/src/content/frontline_td/foundry-and-contracts.ts`、`frontend/src/content/meta-catalog.test.ts`
- 纯领域逻辑与结算：`frontend/src/meta/profile.ts`、`frontend/src/meta/progression.ts`、`frontend/src/meta/rules.ts`、`frontend/src/meta/campaign.ts`、`frontend/src/meta/compiler.ts`、`frontend/src/meta/meta.test.ts`
- 界面与 E2E：`frontend/src/ui/hub/FoundryModal.tsx`、`frontend/src/ui/hub/AcademyModal.tsx`、`frontend/src/ui/hub/HubScreen.tsx`、`frontend/src/ui/EndScreen.tsx`、`frontend/src/ui/hub/HubScreen.test.tsx`、`frontend/src/ui/EndScreen.test.tsx`、`frontend/src/app/AppRoot.test.ts`、`frontend/e2e/hub.spec.ts`
