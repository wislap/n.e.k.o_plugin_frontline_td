# 局外成长、星球合同与多槽存档现行规约（Living Spec）

> 本文为 **现行规约（Living Spec）**：随代码与规则变化就地覆盖更新，不保留历史补丁堆叠。
> 吸收归档 ADR：[0071](../adr/0071-meta-foundation-hub-lifecycle-and-local-saves.md)、[0076](../adr/0076-foundry-academy-dual-currency-and-contract-kpis.md)、[0077](../adr/0077-star-belt-planet-maps-neutral-ruins-and-contracts-board.md)、[0078](../adr/0078-multi-sector-balance-eval-and-kpi-calibration.md)；数值修正管线基础见 [ADR 0067](../adr/0067-global-stat-curves-modifier-and-unlock-domains.md)。

## 1. 纯净局外域与模拟内容隔离

- **双入口严格隔离（`dependency-cruiser` 强制）**：
  - `src/content/index.ts`（`loadContent()`）仅包含纯模拟数据，供给 `sim-worker`；
  - `src/content/meta.ts`（`loadMetaCatalog()` / `composeBaseScenarioSetup()`）仅供主线程与 `eval/` 消费，严禁被 `sim-worker`、`resolve-setup` 或 `sim-registry` 传递引用；
  - `src/meta/` 纳入纯度区（无 npm/DOM/存储依赖），仅可被 `app/`、`meta/` 自身与 `eval/` 引用；`src/host/` 之外禁止直接访问 `localStorage` / `sessionStorage`；
  - `src/core/placement-footprint.ts` 为加载校验与开局编译共用地形/坡道/占位合法性原语。

## 2. 研发所、指挥学院双货币与战区合同

- **双货币与档案兼容（`PlayerProfileV1`、`schemaVersion: 1`）**：
  - 信用点之外分为 **科研点（`research`）** 与 **实践点（`practice`）**；
  - **工程研发所（Foundry）**：按前置 DAG 拓扑排序展示与解锁高阶建筑/单位蓝图（写入 `simUnlocks`，经 `carryIn.unlocks` 注入开局）；
  - **指挥学院（Academy）**：以 `practice` 解锁高阶学说（写入 `metaUnlocks`），同排他组内支持零沉没成本自由切换。
- **四张内置战区与两类合同**：
  - `proto_01`、`canyon_02`、`citadel_03`（三级高地 + 深水护城壕 + 2 处开局中立遗迹）、`archipelago_04`（五岛跨海 + 2 处岛礁中立遗迹）；
  - 合同（`CampaignProjectDef`）统一支持单星区与有向多星区战役（保留 `project_red_ridge` 为 `isDefault: true` 首选默认合同），包含边界支援加成与审计邮件模板。
- **迷雾安全 KPI 结算**：
  - `MatchSummaryChannel` 仅在终局下发并刻意隐藏 `killsByTag` 防止迷雾泄密；`evaluateContractKpis()` 评估 `max_duration_ticks`、`max_power_out_ticks`、`max_intercepted_cycles`、`min_peak_units`、`min_captures` 五类指标；
  - 已攻克扇区重玩可查看 KPI 达标情况但不重复发放奖励；多星区无头平衡对拍（`eval/balance/matches.ts`）直接复用 `composeMatchSetup` 与 `evaluateContractKpis`。

## 3. 异步多槽存档、防撕裂与只读隔离

- **`SaveStorage` 端口（`host/storage.ts` + `host/storage-backups.ts`）**：定义统一异步分槽接口与滚动备份（`frontline_td.v2.*`，`?capture=` 走 `createNoopSaveStorage`），写盘由 `createHubSaveController` 串行队列配合单调槽位纪元防竞态、防撕裂回滚。
- **安全与只读隔离**：
  - `sanitizeProfile()` 拒绝 `schemaVersion > 1` 未来版本并锁定为只读保护模式；
  - 损坏槽位（`corrupted: true`）保留在列表供恢复备份或删除，锁定部署与档案修改；
  - 清洗丢弃旧 ID 写盘前先生成 `pre_migrate` 备份，战后生成 `match_end` 备份，竣工或放弃工程前生成 `campaign_end` 备份；偏好设置（语言、画质、改键）统一经同一异步端口持久化并在 `pagehide` 刷新。
- **宿主侧持久化待接入**：当前本地存储与自定义 VRM IndexedDB 仍附着于 iframe 源，后续接入 NEKO 宿主插件数据目录/zip 时只需替换 `SaveStorage` 适配器。
