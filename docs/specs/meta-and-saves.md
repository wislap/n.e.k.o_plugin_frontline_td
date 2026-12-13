# 局外成长、星球合同与多槽存档现行规约（Living Spec）

> 本文为 **现行规约（Living Spec）**：随代码与规则变化就地覆盖更新，不保留历史补丁堆叠。
> 吸收归档 ADR：[0071](../adr/0071-meta-foundation-hub-lifecycle-and-local-saves.md)、[0076](../adr/0076-foundry-academy-dual-currency-and-contract-kpis.md)、[0077](../adr/0077-star-belt-planet-maps-neutral-ruins-and-contracts-board.md)、[0078](../adr/0078-multi-sector-balance-eval-and-kpi-calibration.md)；数值修正管线基础见 [ADR 0067](../adr/0067-global-stat-curves-modifier-and-unlock-domains.md)。

## 1. 纯净局外域与模拟内容隔离

- **双入口严格隔离（`dependency-cruiser` 强制）**：
  - `src/content/index.ts`（`loadContent()`）仅包含纯模拟数据，供给 `sim-worker`（`app/resolve-setup.ts` 模块级惰性缓存，避免每次开局/重开重复反序列化）；
  - `src/content/meta.ts`（`loadMetaCatalog()` / `composeBaseScenarioSetup()`）仅供主线程与 `eval/` 消费，严禁被 `sim-worker`、`resolve-setup` 或 `sim-registry` 传递引用；
  - `src/meta/` 纳入纯度区（无 npm/DOM/存储依赖），仅可被 `app/`、`meta/` 自身与 `eval/` 引用；`src/host/` 之外禁止直接访问 `localStorage` / `sessionStorage` / `indexedDB`（ESLint 守门）；
  - `src/core/placement-footprint.ts` 为加载校验与开局编译共用地形/坡道/占位合法性原语。

## 2. 研发所、指挥学院双货币与战区合同

- **双货币与档案兼容（`PlayerProfileV1`、`schemaVersion: 1`）**：
  - 信用点之外分为 **科研点（`research`）** 与 **实践点（`practice`）**；
  - **工程研发所（Foundry）**：按前置 DAG 拓扑排序展示与解锁高阶建筑/单位蓝图（写入 `simUnlocks`，经 `carryIn.unlocks` 注入开局）；
  - **指挥学院（Academy）**：以 `practice` 解锁高阶学说（写入 `metaUnlocks`），同排他组内支持零沉没成本自由切换（装备统计统一携带 `metaUnlocks` 校验）。
- **四张内置战区、两类合同与 War Table 情报**：
  - `proto_01`、`canyon_02`、`citadel_03`（三级高地 + 深水护城壕 + 2 处开局中立遗迹）、`archipelago_04`（五岛跨海 + 2 处岛礁中立遗迹）；
  - 合同（`CampaignProjectDef`）统一支持单星区与有向多星区战役（保留 `project_red_ridge` 为 `isDefault: true` 首选默认合同），包含边界支援加成与审计邮件模板；无活跃合同（`activeProject === null`）时 `WarTableFocusHud` 禁止切入战术板；
  - `app/war-table-intel.ts` 直接从 `ContentDb` 推导空军/重甲威胁与原始 `ContentId` 命名空间（零硬编码单位名/命名空间，0 矿地图精确报 `oreCount: 0`），并按原语键与 `hubModel`/`hub.profile` 解耦，读邮件或调学说不触发地图网格重扫。
- **迷雾安全 KPI 与重玩结算**：
  - `MatchSummaryChannel` 仅在终局下发并刻意隐藏 `killsByTag` 防止迷雾泄密；`evaluateContractKpis()` 评估 `max_duration_ticks`、`max_power_out_ticks`、`max_intercepted_cycles`、`min_peak_units`、`min_captures` 五类指标；
  - 已攻克扇区重玩可查看 KPI 达标情况但不重复发放奖励，且重玩已攻克或未解锁扇区败/平不再误发 `sectorFailed`/`sectorDraw` 审计邮件；多星区无头平衡对拍（`eval/balance/matches.ts`）直接复用 `composeMatchSetup` 与 `evaluateContractKpis`。

## 3. 异步多槽存档、防撕裂与只读隔离

- **`SaveStorage` 端口（`host/storage.ts` + `host/storage-backups.ts`）**：定义统一异步分槽接口与滚动备份（`frontline_td.v2.*`，`?capture=` 走 `createNoopSaveStorage`），写盘由 `createHubSaveController` 串行队列配合单调槽位纪元防竞态、防撕裂回滚；VRM 角色偏好 `avatarPref` 同步经 `SaveStorage` 持久化（遵守 `?capture=` 隔离），自定义 VRM 二进制经 `host/vrm-storage.ts` FIFO 队列写 IndexedDB。
- **安全与只读隔离**：
  - `sanitizeProfile()` 拒绝 `schemaVersion > 1` 未来版本并锁定为只读保护模式；
  - 只读保护阻止普通持久化覆盖原档，保留玩家主动恢复兼容备份的入口。[存档控制器](../../frontend/src/app/hub-save-controller.ts) 在恢复当前槽位时取消待写任务并推进槽位纪元，恢复后重新判定只读状态。
  - [存储端口](../../frontend/src/host/storage.ts) 的 `restoreBackup` 对存在、未损坏且有元数据的原档先创建 `pre_restore` 备份。备份失败时中止，写盘失败时走回滚路径。
  - 损坏槽位（`corrupted: true`）保留在列表供恢复备份或删除，锁定部署与档案修改；
  - 清洗丢弃旧 ID 写盘前先生成 `pre_migrate` 备份，战后生成 `match_end` 备份，竣工或放弃工程前生成 `campaign_end` 备份；偏好设置（语言、画质、改键）统一经同一异步端口持久化并在 `pagehide` 刷新（合并写入期入队的新写入自动续泵）。
- **永久纯前端本地存储边界（已定架构决策）**：`SaveStorage` 本地分槽存档与 `host/vrm-storage.ts` 自定义 VRM IndexedDB 永久保持纯浏览器侧本地持久化，不回接 N.E.K.O 宿主本体或服务端存储目录。
