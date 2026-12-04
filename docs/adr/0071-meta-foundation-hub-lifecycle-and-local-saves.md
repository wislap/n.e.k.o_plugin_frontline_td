# 0071. 局外指挥中心底座、应用双态生命周期与本地分槽存档

- 状态：已采纳
- 实现：已实现
- 日期：2026-12-03
- 决策者：wislap
- 批次：局外指挥中心与存档底座
- 领域：架构
- 部分取代：0022（`MatchSetup.factions[].carryIn` 解锁与修饰符由 `src/meta/compiler.ts` 根据玩家档案、教条、战役指令与边境加成动态装配）
- 部分取代：0035（`src/content/compose-setup.ts` 新增基于 `ScenarioDef` 的 `composeBaseScenarioSetup`，`defaultSetup` 退化为从 `frontline_td:sector_proto_01` 派生；新增模式无关的 `MatchSummaryChannel` 通道）
- 部分取代：0070（`host/storage.ts` 升级为异步 `SaveStorage` 端口与 `frontline_td.v2.*` 分槽存档及滚动备份模型；`useOverlayStore` 托管指挥中心叠加层；设置工作台支持从指挥中心独立打开，暂停枢纽支持退回指挥中心）

## 背景

在 [ADR 0067](0067-global-stat-curves-modifier-and-unlock-domains.md) 与 [ADR 0070](0070-system-pause-menu-overlay-stack-and-preferences.md) 之后，对局内的数值修正管线、开局注入契约（`carryIn`）、系统设置与偏好隔离已经就绪，但前端仍停留在"启动即直入固定单局 `proto_01`"的原型形态，缺乏战区选关、跨局进度、战后结算与多存档管理闭环：

1. **单图直入缺少选关与局外装配**：此前 `main.tsx` 启动即调用 `defaultSetup()` 进入唯一地图 `proto_01`，`MatchSetup` 尚未与可持久化的玩家档案、排他组教条（Doctrine）、战役内临时指令（Directive）及相邻扇区边境加成（Border Bonus）打通。
2. **模式耦合阻碍统一结算**：`AssaultChannel` 是攻占模式私有状态，局外层无法在不感知玩法内部细节的前提下获取双方存活、建造、道路铺设与胜负摘要，同时必须避免对局未结束时通过统计通道泄漏战争迷雾下的敌方兵力。
3. **WebGL 资源与 Worker 生命周期缺乏空闲态**：未进入对局时不能白跑模拟 Worker 或常驻三维画布；从对局退回指挥中心（Hub）时必须彻底停止模拟、用会话令牌隔离残留消息，并卸载 `<GameCanvas>` 释放全部 GPU 资源。
4. **本地持久化需要防损与多槽位备份模型**：此前 `PreferencesStorage` 仅覆盖单一偏好键 `frontline_td.prefs.v1`，缺乏多存档槽隔离、未来版本只读保护、损坏隔离与自动滚动备份，也尚未为未来接入宿主插件目录与 zip 归档预留统一端口。

## 决策

### 1. 纯模拟库与主线程 `MetaCatalog` 分离（`src/content/`）

- **纯模拟 `ContentDb` 与主线程 `MetaCatalog` 双库隔离**：`ContentDb`（`loadContent()`）与 `basePackManifest().contentHash` 严格只包含纯模拟数据（地表、移动类别、单位、地图、货物、建筑、物流），不向 `sim-worker` 打包或传递任何局外数据。主线程通过 `loadMetaCatalog(simDb)`（`src/content/meta-catalog.ts` + `src/content/meta-schema.ts`）加载并校验 `ScenarioDef`、`DoctrineGroupDef`、`ModifierPackDef`（`doctrine` / `directive` / `border_bonus`）、`CampaignProjectDef`（有向扇区邻接边 `ProjectSectorEdge`、`isStart` 起始节点、可达性与 `project.mails` 模板映射）和 `AuditMailDef`，校验全部 `stat`（`getStatDef`）、`requiresUnlock`、`cargo`、`anchor_structure` 与场景地形/坡道/占位合法性。
- **第二张战区地图与基线战役（`src/content/frontline_td/`）**：新增 `96×64` 双通道峡谷地图 `frontline_td:canyon_02`（含西南高地、双斜坡、`border_south_supply` 边境锚点等），配套 `sector_proto_01` 与 `sector_canyon_02`（均为 `isStart: true` 且有向边双向连通，支持无存档前提下直接互切验证）、工程项目 `frontline_td:project_red_ridge`、两组显式 `doctrineGroups`（4 项教条，非线性属性按 `evaluateStat` 曲线标定 `rate_bp` / `VisionRange` `add: 1`）、6 项战役指令、2 项边境加成与 5 封审计邮件（含平局 `mail_sector_draw`）。
- **共享开局基座（`src/content/compose-setup.ts` + `src/modes/assault/setup.ts`）**：提取 `composeBaseScenarioSetup(simDb, scenario, seed)`，让 `defaultSetup(seed)` 与 `composeMatchSetup` 共用同一装配基座。

### 2. 终局结算通道、会话令牌与 Worker 空闲态（`src/protocol/`、`src/runtime/`、`src/client/`）

- **终局下发、迷雾安全的通用结算通道（`src/protocol/match-summary.ts`）**：`MatchSummaryChannel`（`'frontline_td:match.summary'`）仅在终局（`ended === true`）由 `worker-handler` 随快照下发（未结束时省略以防零泄漏），发布 `ended`、`winner`、`tick` 与各阵营统计（存活单位/建筑、波次、占领/建造/道路竣工数、最低核心血量、库存与按 `SubjectTags` 聚合的 `lossesByTag`；刻意不携带 `killsByTag` 以防迷雾外敌情统计泄漏）；攻占模式通过 `createVictoryModule` + `readVictoryOutcome`（`WeakMap` 实例隔离）与 `createAssaultSummaryModule` 在 `capture_fog` 阶段写入并支持读档恢复。
- **Worker `sessionId` 与 `idle` 态（`src/runtime/`、`src/client/sim-client.ts`）**：`MainToWorker` / `WorkerToMain` 携带单调递增 `sessionId` 令牌，丢弃过时 Worker 回传与过期 `stop` 指令，启动异常附带 `launchFailed: true`；`SimClient` 支持 `start` → `running` → `stop` → `idle`，配合 `resetClientState()` 与 `pauseBridge.onRestart()` 消除重开/退出暂停锁竞态。

### 3. 纯净局外域与单向依赖边界（`src/meta/`）

- **纯度区与依赖/存储门禁（`dependency-cruiser.config.ts`、`tooling/eslint-rules.ts`）**：`src/meta/` 纳入纯度区；`meta-deps`、`content-deps`、`protocol-deps`、`not-to-meta` 与 `sim-worker-not-to-meta` 强制维持单向边界，确保 `sim-worker` 零引用 `src/meta/` 与 `meta-catalog`/`compose-setup`；ESLint `networkGlobalsBlock` 禁止在 `src/host/` 以外的浏览器模块直接访问 `localStorage` / `sessionStorage`。
- **核心能力**：
  - `profile.ts`：`PlayerProfileV1`（`schemaVersion: 1`）分离永久解锁 `simUnlocks`（仅校验 `requiresUnlock`）与 `metaUnlocks`，`equippedDoctrines: readonly ContentId[]`、`mailInbox: readonly MailInstanceV1[]`（最多 30 条、含 `instanceId` 与 `params`）及 `sectorHistory`（上限 16 条）；`sanitizeProfile(raw, simDb, metaCatalog)` 严格校验整数 `schemaVersion`（拒绝 `> 1` 的未来版本并返回 `incompatibleFutureVersion`，非法值标为 `corrupted: true`），并上报 `sanitizedDroppedIds`。
  - `rules.ts`：`validateEquippedDoctrines`、`resolveDoctrineGroups`（直读 `metaCatalog.doctrineGroups` 的显式 `titleKey`）、基于有向 `ProjectSectorEdge` 的 `resolveAvailableSectors` / `resolveBorderBonusesForSector`，以及基于 `meta.directives` 确定性 RNG 流的 `drawDirectiveChoices`。
  - `compiler.ts`：`composeMatchSetup(simDb, metaCatalog, scenario, profile, { seed })` 委托 `composeBaseScenarioSetup`，在注入 `anchor_structure` 前对照地形可通行性、坡道、同高、矿点与占位矩形校验，并仅对已有或正增量货物执行 `stock_delta`。
  - `campaign.ts`：纯状态机 `startCampaign`、`equipDoctrine`、`settleMatch`（校验 `summary.ended` 与解锁边界、支持同盟胜负、0 信用点复刷不发奖金邮件、按 `project.mails` 派发多实例邮件、保留未决 `pendingOffer` 并在竣工时清空）、`chooseDirective`、`markMailRead(profile, instanceId)`、`abandonCampaign`。

### 4. 本地多槽存档、只读防损与偏好统一（`src/host/storage.ts`、`src/client/preferences.ts`）

- **异步 `SaveStorage` 端口**：在 `src/host/storage.ts` 定义统一异步接口 `SaveStorage`（`bootstrap` / `writePrefs` / `listSaves` / `readSave` / `writeSave` / `renameSave` / `setActiveSave` / `deleteSave` / `listBackups` / `createBackup` / `restoreBackup`）与受控 `saveId` 校验（`^[a-z0-9][a-z0-9_-]{0,31}$`），引入 `StorageBackendKind`（`'local' | 'ephemeral' | 'noop'`）、`SaveMetaWriteInput`（由存储层托管 `revision`、`createdAt`、`updatedAt`）与 `SaveWriteResult`（显式区分 `'conflict' | 'quota' | 'downgrade' | 'unavailable'`）。
- **防撕裂写入与损坏隔离**：`createLocalSaveStorage` 将偏好静默迁移至 `frontline_td.v2.prefs`，以 `frontline_td.v2.active_save` 持久化当前槽位，先写 `profile` 再写 `meta`/索引并在失败时回滚；`bootstrap()` 识别并上报 `corruptedSaveIds` / `activeCorrupted` / `activeBackups`（避免启动时把损坏的 `slot_1` 当成空槽覆盖，也不对未激活槽位预拉备份）；`applyBootstrapPreferences` 写入采用 200ms 防抖单飞化，并在 `pagehide` 触发 `flushPreferencesWrite()`。
- **严格只读隔离与备份策略**：遇到 `future_version` 或 `corrupted` 槽位时，指挥中心锁定为只读保护模式，禁止部署与一切档案变更，仅允许新建、切换、恢复备份、删除及（仅有效 v1 槽位的）重命名；清洗丢弃过旧 ID 后首次写盘先创建 `pre_migrate` 备份；工程竣工或放弃工程前生成 `campaign_end` 备份；`?capture=` 模式经 `createNoopSaveStorage` 完全跳过存储读写。

### 5. `AppRoot` 双态生命周期与指挥中心界面（`src/app/`、`src/ui/hub/`、`src/client/`）

- **`AppRoot` 状态机（`src/app/AppRoot.tsx` + `src/app/hub-view-model.ts`）**：统一使用单一函数式更新器管理槽位状态，避免异步 `syncSlot` 与档案变更互相覆盖；`createHubSaveController` 在串行队列任务内二次校验 `activeSaveId` 与只读状态、合并高频写盘、追踪 `expectedRevision` 并将存储错误透传至界面。
  - 在 `hub` 态：`SimClient` 处于停止态、`<App>` 与 `<GameCanvas>` 完全卸载释放显存；`useOverlayStore` 新增 `hub-save-manager`、`hub-mail`（`dismissible: true`）与 `hub-directive-offer`（`dismissible: false`，强制三选一且 `Esc` 不可关闭），配合 `HubScreen` 背景 `inert`、`Tab` 焦点陷阱与 `SaveManagerModal` 行内编辑 `Esc`/IME 拦截；设置工作台以 `{ standalone: true }` 打开并在返回时直接回到 Hub；`main.tsx` 全局键鼠在 `screen !== 'match'` 时屏蔽战场操作，并在首帧 `stats === null` 期间切后台同样执行 `visibilitychange` 自动暂停。
  - 点击部署（`deploySector`）：校验非只读后通过 `composeMatchSetup` 编译开局、按「先 `resetClientState()` 后 `pauseBridge.onRestart()`」重置客户端状态并居中镜头，随后切换至 `match` 态启动 `SimClient`。
  - 对局结算与退出：每局在 `MatchSummaryChannel` 首次到达 `ended === true` 时触发一次 `settleMatch` 并写入 `match_end`（或竣工 `campaign_end`）备份；若生成待选指令，`EndScreen` 隐藏「再来一局」并引导「返回大厅领取红头文件」；退回指挥中心时 `exitToHub()` 停止 Worker、清空 `activeScenarioId` 并卸载画布。
- **纯视图投影与零耦合 UI**：`src/client/map-preview.ts` 仅按已征服邻接战区传入的 `activeAnchors` 绘制解锁后的边境锚点（隐藏 `enemy_rally` 与未激活锚点）；`src/ui/hub/` 通过 `HubScreenProps` 与专用 `--hub-*` 语义样式令牌保持零 `src/meta/` / `features/*` 耦合。

## 放弃的方案

1. **在 `localStorage` 中沿用单键整包 JSON 覆盖写入**：缺少 `saveId` 校验、防撕裂回滚、版本/损坏只读隔离与滚动备份，损坏或跨版本误写会直接毁坏整份进度，且难以无缝对接未来的宿主目录/zip 存储。
2. **退出到指挥中心时保留挂起的 `<GameCanvas>` 隐藏实例**：持续占用 WebGL 上下文、阴影贴图与帧缓冲显存，且易与后续切换战区地图（`proto_01` ↔ `canyon_02`）的几何/纹理缓存产生残留耦合；卸载重挂配合 `SimClient.stop()` + `sessionId` 更干净确定。
3. **让 `src/ui/hub/` 直接导入 `src/meta/` 与 `ContentDb` 状态方法**：会破坏 `ui/` 壳层纯展示边界；通过 `hub-view-model.ts` 投影纯视图模型并经 `AppRoot` 回调驱动，可保持严格的单向依赖与纯 Node 静态测试。

## 后果

- **正面**：打通了从指挥中心选关、教条/指令构筑、战区部署、战后结算与多存档只读防损/备份恢复到退回指挥中心释放显存的完整局外-局内闭环；为后续接入更多战区、模组修正包以及 NEKO 宿主文件系统存储建立了清晰边界。
- **约束与成本**：所有浏览器 E2E 测试（`?capture=` 除外）默认从指挥中心经 `[data-testid="hub-sector-*"]` 与 `[data-testid="hub-deploy-btn"]` 部署进入对局；未来替换本地存储为宿主目录/zip 持久化时，只需新增 `SaveStorage` 实现并在 `main.tsx` 注入。
