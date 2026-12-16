<!-- 自动生成，勿手改：npm run gen:index -->

# ADR 索引

## 当前有效（按领域）

### 工程
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0001](../adr/0001-adr-process-and-docs.md) | ADR 流程与文档体系 | 已采纳；部分被 0041 取代（ADR 头部字段：新增可选的"部分取代"行）、部分被 0044 取代（ADR 头部字段：新增必填"实现"行，与"状态""部分取代"同属可更新的元数据）、部分被 0046 取代（ADR 领域取值"补给"改名为"物流"）、部分被 0064 取代（`docs/design/game_design.md` 冻结为无直接约束力的早期概念讨论归档，不再作为现行玩法规范；同时正式移除未启用的 `docs/guides/` 白名单）、部分被 0083 取代（新增 `docs/specs/*.md` 现行规约白名单与 `已归档` 状态；收紧 ADR 准入门槛，不再为评审修复、勘误、调参或常规迭代新建 ADR） | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0002](../adr/0002-plugin-form-static-panel.md) | 插件形态：static 面板 + Python 薄壳 | 已采纳；部分被 0032 取代（启动时主动请求显示模式） | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0003](../adr/0003-tech-stack.md) | 技术栈 | 已采纳；部分被 0063 取代、部分被 0080 取代、部分被 0082 取代 | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0017](../adr/0017-anti-decay-mechanisms.md) | 防腐化机制 | 已采纳；部分被 0041 取代（棘轮的超长文件阈值、公共接口清单的形式）、部分被 0042 取代（CI 管道固定顺序：改为 verify:static → test → verify:build 三段、三个并行 job）、部分被 0065 取代、部分被 0083 取代（移除 600 行黄线预警，保留 800 行单一红线并升级为防机械切片诊断提示与显式具名豁免） | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0018](../adr/0018-licenses.md) | 许可证与依赖许可证 | 已采纳；部分被 0063 取代、部分被 0080 取代、部分被 0082 取代 | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0024](../adr/0024-evaluation-framework.md) | 评估框架：性能基线与数值平衡 | 已采纳；部分被 0078 取代 | 部分（eval 尚无独立数值平衡计算工具） | wislap | M1 前置 | 2026-11-15 |
| [0032](../adr/0032-host-display-autopause.md) | 宿主显示模式与自动暂停 | 已采纳 | 已实现 | wislap | M3 跨模块参考实现 | 2026-11-17 |
| [0033](../adr/0033-design-checklist-referenced-items.md) | 《设计决策清单 v2》被引用条目 | 已采纳 | 已实现 | wislap | M3 跨模块参考实现 | 2026-11-17 |
| [0037](../adr/0037-eval-bots-balance-runner.md) | 策略机器人与对拍 | 已采纳；部分被 0042 取代（确定性测试重命名为 eval/determinism.scenario.test.ts 并共享对局运行）、部分被 0078 取代 | 已实现 | wislap | M4 MVP 收尾 | 2026-11-17 |
| [0040](../adr/0040-entity-id-reuse-component-reads.md) | 实体 ID 复用与组件数组读取 | 已采纳 | 已实现 | wislap | M5 | 2026-11-18 |
| [0041](../adr/0041-governance-and-indexes-v2.md) | 门禁与索引 v2 | 已采纳；部分被 0042 取代（CI 单一顺序 job 描述改为并行 job；整局冒烟重命名为 eval/match-smoke.scenario.test.ts）、部分被 0065 取代、部分被 0083 取代（废除 600 行黄线警告带与里程碑停机评审仪式；保留 800 行红线并补充 Rust 式具名豁免与诊断引导） | 已实现 | wislap | 治理 | 2026-11-18 |
| [0042](../adr/0042-verification-segmentation-parallel-ci.md) | 验证分段与 CI 并行 | 已采纳；部分被 0063 取代 | 已实现 | wislap | 治理 | 2026-11-18 |
| [0044](../adr/0044-adr-implementation-field.md) | ADR 实现状态字段 | 已采纳 | 已实现 | wislap | 治理 | 2026-11-18 |
| [0046](../adr/0046-doc-consistency-conventions.md) | 文档一致性约定 | 已采纳 | 已实现 | wislap | 治理 | 2026-11-20 |
| [0061](../adr/0061-doc-abstraction-and-tuning-records.md) | 文档抽象层级与调参记录约定 | 已采纳；部分被 0083 取代（移除 `architecture.md §1.4` 形式化人工验收签字表；`AGENTS.md` 增设单行 220 字符防压缩检查） | 已实现 | wislap | 治理 | 2026-11-22 |
| [0062](../adr/0062-client-contribution-registry.md) | 客户端贡献点注册：场景层、HUD 面板、检视器与小地图由功能声明、app 装配 | 已采纳；部分被 0063 取代、部分被 0085 取代（客户端贡献点扩展 AudioContributionDef 与统一战争迷雾空间门控） | 已实现 | wislap | 前端重构 P3 | 2026-11-24 |
| [0064](../adr/0064-downgrade-game-design-doc-to-historical-draft.md) | 将 `game_design.md` 降级为无约束力的早期概念讨论归档 | 已采纳 | 已实现 | wislap | 文档治理收口 | 2026-11-28 |
| [0083](../adr/0083-living-specs-adr-archival-and-ratchet-guidance.md) | 现行规约层、历史 ADR 归档、去形式主义与 Rust 式门禁引导 | 已采纳 | 已实现 | wislap | 治理减负与活规约体系 | 2026-12-07 |

### 架构
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0004](../adr/0004-headless-sim-worker-protocol.md) | 无头模拟核心、Worker 与命令 / 快照 / 事件协议 | 已采纳 | 部分（事件流仅 3 项建造/拒单事件按 issuer 过滤与 1 项 logistics.burst_consumed 按 predicate 过滤，其余 9 项战斗/单位/移动/攻占事件仍以 all 下发；除终局前省略的 MatchSummaryChannel 与按 epoch 差量投递的阵营修饰/解锁通道外，物流/攻占/小队摘要通道仍每步重发；全局道路网格层 logistics.road 未按迷雾裁剪，原全局阻挡层已改为私有模块状态不再随快照下发） | wislap | M0 架构基线 | 2026-11-14 |
| [0007](../adr/0007-feature-first-layout-dependency-rules.md) | 功能优先目录与依赖规则 | 已采纳；部分被 0062 取代（新增 shell-not-to-features 禁止客户端壳层引用 features/*）、部分被 0063 取代、部分被 0071 取代、部分被 0078 取代、部分被 0082 取代、部分被 0085 取代（新增 src/audio 纯叶子合成引擎包，以及 depcruise 零外部依赖、公共入口与 audio-consumers 入向消费边界规则） | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0008](../adr/0008-module-collaboration.md) | 模块协作模式 | 已采纳；部分被 0074 取代（伤害管线接入定额护甲与破甲下限、受击状态修饰符与能源消耗意图） | 部分（护盾阶段与声明式阶段插入未做，格子占用走同步 setBlocked 而非意图结算；伤害管线已接入修饰值、定额护甲/破甲下限、抗性曲线、受击状态与能源消耗意图，见 ADR 0074/0081） | wislap | M0 架构基线 | 2026-11-14 |
| [0009](../adr/0009-partial-ecs-boundary.md) | 部分 ECS 的边界 | 已采纳 | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0014](../adr/0014-data-driven-boundaries.md) | 数据驱动的边界 | 已采纳；部分被 0067 取代（开放 `ContentId` 原型能力标签与 `requiresUnlock`，以内核单写者 `FactionUnlocks` 域原语替代外部回调/待定解锁口，在不越界脚本化的前提下支撑科技/词条/事件定向作用域）、部分被 0074 取代（新增运营建筑 `factionGrant` 声明式阵营解锁与修饰符授予，由 `construction` 单一写者聚合进 kernel 阵营域） | 部分（占领模块写入局内解锁与小队读取尚未接入；开放能力标签、requiresUnlock、carryIn.unlocks、运营建筑 factionGrant 声明式授予及建造/生产/UI 消费已实现，见 ADR 0074） | wislap | M0 架构基线 | 2026-11-14 |
| [0019](../adr/0019-factions-and-pluggable-modes.md) | 阵营模型与玩法可插拔 | 已采纳；部分被 0038 取代（归属变更方式：占领后新建实体，不改写 Faction） | 已实现 | wislap | M1 前置 | 2026-11-15 |
| [0023](../adr/0023-grid-layers-groups-commands-rng-runtime-limits.md) | 网格图层、编组、命令 schema、RNG 登记与运行时限制 | 已采纳；部分被 0034 取代、部分被 0067 取代（内核新增 `SubjectTags` 驻留契约组件、`claimModifierDomain`/`claimUnlockDomain` 单写者域与快照通道）、部分被 0071 取代、部分被 0080 取代 | 部分（经济收入来源注册接口；MatchSetup 开局修正值与解锁、局外进度底座与本地分槽存档已分别于 ADR 0067、0071 实现） | wislap | M1 前置 | 2026-11-15 |
| [0047](../adr/0047-component-ownership-manifest.md) | 组件归属声明与契约清单 | 已采纳；部分被 0067 取代（内核契约组件清单新增 `SubjectTags`，由内核定义归属、实体 spawn 时附带并禁止功能模块 `claimWriter` 改写） | 已实现 | wislap | 治理 | 2026-11-20 |
| [0067](../adr/0067-global-stat-curves-modifier-and-unlock-domains.md) | 全局数值管线、非线性响应曲线、开放标签与阵营修饰/解锁域 | 已采纳；部分被 0069 取代（主动暂停期建造/激活/休眠/取消操作改在客户端 `usePausePlanStore` 缓冲并于恢复运行时按序刷至 `tick + 2`，不再直接入 Worker 命令队列） | 已实现 | wislap | 玩法深化 | 2026-11-29 |
| [0085](../adr/0085-procedural-web-audio-pipeline-and-contributions.md) | 纯程序化 Web Audio 离线预烘焙管线与客户端音频贡献点 | 已采纳 | 已实现 | wislap | 音频底座与前端表现收口 | 2026-12-14 |

### 模拟
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0005](../adr/0005-fixed-timestep-speed-pause.md) | 固定步长 20Hz、变速与暂停 | 已采纳 | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0006](../adr/0006-determinism.md) | 确定性 | 已采纳 | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0013](../adr/0013-modifier-pipeline.md) | 修正值管线 | 已采纳；部分被 0066 取代（`FireRate` 接入修正值管线，移动与战斗均经 `ctx.stat` 结算修正）、部分被 0067 取代（升级二元线性叠加为三段式 `add -> curve(rate_bp) -> BigInt mult_bp` 通用管线与单注册 `defineStat`） | 已实现（已在 ADR 0067 升级为三段式全局数值管线，覆盖全部战斗/移动/物流/建造/生产/占领/视野/导演统计量） | wislap | M0 架构基线 | 2026-11-14 |
| [0020](../adr/0020-numeric-time-capacity-conventions.md) | 数值、时间与容量约定 | 已采纳；部分被 0067 取代（建造与生产由每 tick 整拍计数升级为 `1000/tick` milli-work 连续工效累加；占领保留对数拉锯并按 `CaptureSpeed` 缩放） | 部分（地图未提供初始实体容量提示值，固定从默认容量扩容；建筑库存速率按物流周期而非每 tick 换算） | wislap | M1 前置 | 2026-11-15 |
| [0021](../adr/0021-scheduled-effects-entity-relations.md) | 延迟效果与实体关系 | 已采纳；部分被 0043 取代、部分被 0074 取代（kernel 延迟调度队列接入首批生产消费者：`frontline_td:combat.impact` 与 `frontline_td:combat.status_expire`） | 已实现（ADR 0074 已将 frontline_td:combat.impact 与 frontline_td:combat.status_expire 接入调度队列） | wislap | M1 前置 | 2026-11-15 |
| [0026](../adr/0026-kernel-implementation-conventions.md) | 模拟内核的实现约定 | 已采纳；部分被 0043 取代、部分被 0047 取代（组件归属不再只由 claimWriter 表达：新增 ownComponent，声明 spawn 即挂但无字段写者的组件）、部分被 0067 取代（内核新增 `ctx.hasEntityModifier`、结构后置钩子 `onAfterStructural`、`bindStat` 组件归因门控与 `FactionModifiersChannel`/`FactionUnlocksChannel` 保留通道） | 已实现 | wislap | M1 模拟核心 | 2026-11-15 |
| [0035](../adr/0035-assault-mode-director-victory.md) | 攻占模式、导演与胜负 | 已采纳；部分被 0038 取代（开局据点驻军、hive_guard 锚定核心与波次目标优先级）、部分被 0039 取代（导演阵营配置为 omniscient 全知视野）、部分被 0067 取代（导演波次上限与喘息间隔接入 `DirectorWaveCap` / `DirectorBreather` 统计量管线）、部分被 0071 取代 | 已实现（怪物共用 units 注册表无独立 monster 表；hivehp 探针输出万分比而非血量毫） | wislap | M4 MVP 收尾 | 2026-11-17 |
| [0036](../adr/0036-controller-state-save-load.md) | 控制者状态与存档 | 已采纳；部分被 0081 取代（补齐 `SavedSquad` 的 `cruiseSpeed`/`resupplyTarget`/`blocked` 持久化；原 `burstLedgers` 非序列化豁免已随其迁出为无状态事件而移除） | 已实现 | wislap | M4 MVP 收尾 | 2026-11-17 |
| [0038](../adr/0038-outposts-ruins-capture-exclusion.md) | 据点、废墟、占领与禁建区 | 已采纳；部分被 0069 取代（占领系统补齐开局中立废墟、可配置重建起始血量 `rebuildStartHpBp` 与可选重建成本比例 `rebuildCostBp`）、部分被 0074 取代（空中单位不参与据点占领，`canCapture` 排除空域单位） | 已实现 | wislap | M5 | 2026-11-18 |
| [0039](../adr/0039-vision-fog-of-war.md) | 视野与战争迷雾 | 已采纳；部分被 0063 取代、部分被 0067 取代（视野半径由静态固定值扩展为经 `VisionRange` 对数曲线动态求值）、部分被 0069 取代（修正客户端绕过迷雾读取全局占地的泄露；`supply_depot` 视野半径由 8 提升至 10 对齐服务半径）、部分被 0074 取代（视野计算加入高地视野半径加成与停电设施视野封顶，详见 ADR 0081） | 已实现 | wislap | M5 | 2026-11-18 |
| [0074](../adr/0074-combat-elevation-domain-grants-and-kpi-telemetry.md) | 正交战斗原语、高地与空地空间域、运营建筑阵营授予及无雾泄 KPI 遥测 | 已采纳；部分被 0081 取代（勘误 `0074` 正文与实现偏差的 `weaponSchema`/公式/扫描细节；补录 `combat.fire` 与 `squads/engage` 战争迷雾门控、`PowerOffline` 竣工即刻同步与离线设施视野硬封顶 `2`、`grants.ts` `capture_fog` 同步与默认 `visibility: 'faction'`、以及 `0078` 超时平局遥测口径注记） | 已实现 | wislap | Milestone A 底层正交原语底座 | 2026-12-04 |
| [0075](../adr/0075-air-movement-layer-visuals-and-tactical-content-pack.md) | 数据驱动空中移动层、空军与多投送弹道渲染及基础战术内容扩充 | 已采纳；部分被 0076 取代、部分被 0084 取代 | 已实现 | wislap | Milestone B 空中移动层与局内战术扩充 | 2026-12-04 |
| [0081](../adr/0081-sim-flow-rates-power-offline-fow-combat-and-p1-errata.md) | 模拟侧经济流率、正交断电组件、迷雾战斗门控与 Phase 1 勘误 | 已采纳 | 已实现（`burstLedgers` 后已迁出为无状态 `LogisticsBurstConsumedEvent` + 客户端 `burst-rates.ts`，`refinery` 输入槽进一步下调为 `class: 'surplus'`，`pick-ray.ts` 已随 ADR 0084 改读 `tacticalBlend`） | wislap | 模拟底座收口与 Phase 1 勘误 | 2026-12-06 |

### 地形
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0010](../adr/0010-terrain-model-sector-flowfields.md) | 地形模型与分区流场 | 已采纳；部分被 0052 取代、部分被 0055 取代、部分被 0074 取代（补齐高地射程/视野规则及 `ground`/`air` 空间域划分与派生标签）、部分被 0075 取代（补齐数据驱动的空中移动类与跨建筑/悬崖/水体通航、分离层隔离与建造占位忽略） | 部分（两栖/海域独立寻路移动层与高度视线遮挡 LOS 未做；高地射程/视野半径加成与空地空间域目标过滤于 ADR 0074 实现，数据驱动空中移动层于 ADR 0075 实现；原分区流场已由 ADR 0055 迎风 Eikonal 取代） | wislap | M0 架构基线 | 2026-11-14 |

### 战斗
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0011](../adr/0011-projectile-effect-composition.md) | 弹道与效果的组合模型 | 已采纳；部分被 0074 取代（武器扩展为 `instant`/`homing`/`ballistic` 三类投送、最小射程、范围溅射、`targetDomains`、状态效果与能耗打击）、部分被 0075 取代（补齐追踪导弹与抛物线溅射弹道渲染表现） | 部分（主动地面点/区域目标选择、伤害类型、非圆范围形状与 DoT 未做；instant/homing/ballistic 投送、minRange、圆形 AoE 溅射、targetDomains、slow/armor_shred 与 energyDrain 于 ADR 0074 实现） | wislap | M0 架构基线 | 2026-11-14 |
| [0031](../adr/0031-combat-modifiers-inspect.md) | 战斗、修正值与检视约定 | 已采纳；部分被 0043 取代、部分被 0066 取代（战斗开火接入 `FireRate` 修正值管线，非导出生命线空电施加 `PowerOutModifier` 断电停火修正；检视器修正值改为有符号百分比展示）、部分被 0067 取代（修正源从仅实体扩展为实体与阵营双层，检视器按组件相关性归因（`bindStat`）并支持三段式曲线与净倍率汇总，区分 `add`/`rate_bp`/`mult_bp`） | 已实现（战斗六项统计量与能源/断电惩罚均已接入三段式管线，检视归因扩展至阵营级，见 ADR 0067） | wislap | M3 跨模块参考实现 | 2026-11-17 |

### 建造
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0012](../adr/0012-construction-as-entity.md) | 建造即实体 | 已采纳；部分被 0029 取代（下令即占格可攻击：新增蓝图状态，不占格、不可攻击，激活后才成为工地）、部分被 0069 取代（建造蓝图支持激活与休眠双向切换；普通直接放置遇单位暂挡时自动落为等待蓝图；战毁普通建筑保留休眠重建残影） | 部分（修复与升级未复用工地机制；可调优先级只有建造、生产两档） | wislap | M0 架构基线 | 2026-11-14 |
| [0029](../adr/0029-construction-implementation.md) | 建造实现：蓝图、工地、拆除残骸与道路工程 | 已采纳；部分被 0037 取代（选址快照适配器迁入 features/construction/rules/placement-view.ts）、部分被 0038 取代（带 capture 档案的建筑被毁保留无阵营 Ruin 实体）、部分被 0067 取代（`Structure.paidCostBp: 'u32'` 与 `StructuresChannel.paidCostBp` 锁定拆解上限并同步客户端预览，`PlaceCommand` 与蓝图激活增加解锁校验，建造/道路统一按 `BuildCost` 基点缩放）、部分被 0069 取代（放置引入三层视野门控、遇单位暂挡自动转为等待蓝图、支持激活与休眠双向切换，以及战毁普通建筑保留休眠重建残影） | 已实现（待开工蓝图按物流周期而非每 tick 尝试激活，客户端直线连接预览为偏松下界；`waitingReason` 已自 ADR 0069 起写入 `Blueprint` 并经 `StructuresChannel` 导出） | wislap | M3 跨模块参考实现 | 2026-11-17 |
| [0069](../adr/0069-construction-lifecycle-pause-plan-rebuild-and-capture.md) | 建造生命周期收束、三层视野放置校验、暂停规划缓冲与战毁重建 | 已采纳 | 已实现 | wislap | 玩法深化 | 2026-11-30 |

### 物流
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0025](../adr/0025-logistics-model.md) | 物流模型：运力配额、统一货物与自动路由 | 已采纳；部分被 0030 取代（连线沿道路走、倍率按长度加权；线路车辆时间由两端节点共同消耗，改为每个方向由一端节点付费）、部分被 0066 取代（生命线改为 30% 保底分诊与余量补满两遍分配；重叠服务圈支持全网主干优先与本地储备级联；空电移速改为可配置 10% 应急跛行；新增走廊拦截未满足原因码 `UNMET_INTERCEPTED`）、部分被 0081 取代（以模拟侧无状态稳态流率 `logistics/sim/flow-rates.ts` 配合 `LogisticsBurstConsumedEvent` 取代客户端差分估算 `client/stock-rate.ts`；引入正交 `PowerOffline` 标签解耦设施断电与武器停火；精炼厂矿石/能量输入槽现为 `class: 'surplus'`，低于 `'production'` 与 `'reserve'`） | 部分（修复类别与节点修复、车站造车与车队表现、单位移动耗能、线宽随流量缩放及道路升级预览排队运量未做） | wislap | M1 前置 | 2026-11-15 |
| [0030](../adr/0030-logistics-implementation.md) | 物流实现约定：付费方、道路倍率、走廊拦截与拓扑增量失效 | 已采纳；部分被 0066 取代（走廊拦截导致未满足时输出独立原因码 `UNMET_INTERCEPTED`，取代原 `no_capacity` 复用约定） | 已实现 | wislap | M3 跨模块参考实现 | 2026-11-17 |
| [0066](../adr/0066-supply-triage-cascading-coverage-and-power-blackout.md) | 补给分诊、重叠覆盖级联、断电停火与三层战场归因 | 已采纳；部分被 0067 取代（`PowerOutModifier`、`EnergyLowModifier`、`EnergyEmptyModifier` 迁入第三段独立乘区 `mult_bp`，根除断电被加法攻速稀释漏洞）、部分被 0068 取代（空电移速惩罚由 10% 应急跛行 `emptySpeedBp = -9000` 改为硬停止 `-10000`，借助 ADR 0067 第三段乘区归零杜绝速度加成复活断电单位） | 已实现 | wislap | 玩法深化 | 2026-11-28 |
| [0068](../adr/0068-energy-blackout-hard-stop-and-stranded-squad-isolation.md) | 断电移速硬停止与小队停机成员隔离 | 已采纳 | 已实现 | wislap | 玩法深化 | 2026-11-30 |

### 内容
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0015](../adr/0015-map-format-versioning.md) | 地图格式契约与版本号 | 已采纳 | 部分（内容包无 formatVersion，回放格式未做；进攻轴线与初始节点/据点放在模式开局而非地图契约） | wislap | M0 架构基线 | 2026-11-14 |
| [0022](../adr/0022-match-setup-content-ids-packs.md) | 对局启动参数、内容 ID 与内容包 | 已采纳；部分被 0067 取代（`MatchSetup.factions[].carryIn` 扩展 `modifiers` 并打通开局 `unlocks` 与修饰注入）、部分被 0071 取代 | 部分（别名表、包补丁与多包加载未做；单一 ContentId 未分品类品牌类型；i18n 未按包分命名空间；存档保存 u16 内容索引） | wislap | M1 前置 | 2026-11-15 |

### UI
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0016](../adr/0016-i18n-strategy.md) | 多语言策略 | 已采纳 | 已实现 | wislap | M0 架构基线 | 2026-11-14 |

## 已归档 / 已取代 / 已废弃

| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0027](../adr/0027-map-terrain-flowfield-movement.md) | 地图格式、地形规则、分区流场与移动的实现约定 | 已归档（见 [docs/specs/locomotion.md](../specs/locomotion.md)）；部分被 0053 取代、部分被 0055 取代、部分被 0056 取代 | 已实现 | wislap | M2 第一个参考实现 | 2026-11-16 |
| [0028](../adr/0028-rendering-camera-picking.md) | 渲染、镜头与拾取 | 已归档（见 [docs/specs/client-hud-input.md](../specs/client-hud-input.md)）；部分被 0048 取代、部分被 0060 取代、部分被 0063 取代、部分被 0082 取代 | 已实现 | wislap | M2 第一个参考实现 | 2026-11-16 |
| [0034](../adr/0034-squads.md) | 小队 | 已归档（见 [docs/specs/locomotion.md](../specs/locomotion.md)）；部分被 0054 取代、部分被 0056 取代、部分被 0057 取代、部分被 0066 取代（小队低电回撤优先选择对本移动类可通行且连通主网或持有本地能量储备的有效覆盖格）、部分被 0068 取代（小队回补电量均值、质心到达、警戒偏离与走失召回排除有效补给覆盖区外移速归零的停机成员，全员停机时回退全量成员）、部分被 0073 取代 | 已实现 | wislap | M4 MVP 收尾 | 2026-11-17 |
| [0043](../adr/0043-review-remediation.md) | 评审整改约定 | 已取代（见 0083）；部分被 0065 取代、部分被 0067 取代（废弃 `MoveSpeed` 唯一统计量与仅倍率合成的 `combineStat`，改为开放注册 `defineStat` 与三段式通用数值管线） | 已实现 | wislap | 治理 | 2026-11-18 |
| [0045](../adr/0045-second-review-conventions.md) | 第二轮评审整改约定 | 已取代（见 0083）；部分被 0065 取代、部分被 0069 取代（暂停规划期拦截 `Ctrl+Z` 撤销本地建造草稿，放宽原仅放行小队数字键的修饰键约定）、部分被 0070 取代 | 已实现 | wislap | 治理 | 2026-11-20 |
| [0048](../adr/0048-interaction-modes-and-inspector-contract.md) | 客户端交互模式、检视焦点与强类型检查器契约 | 已归档（见 [docs/specs/client-hud-input.md](../specs/client-hud-input.md)）；部分被 0049 取代、部分被 0060 取代、部分被 0062 取代（删除 client/inspect-subject.ts 与 pick 汇总，修路工具状态拆入 features/logistics/ui/road-tool-store.ts）、部分被 0063 取代、部分被 0069 取代（暂停态下建造/激活/取消指令进入客户端可撤销编辑的 `usePausePlanStore`，解除暂停时原子确定性刷出）、部分被 0070 取代、部分被 0072 取代、部分被 0073 取代、部分被 0081 取代（`BeamsLayer` 绑定模拟时钟响应 Active Pause 与倍速；消除 `demolishHover` 20Hz 2D/3D 覆写竞态与 2D 视图屋顶上方空军拾取遮挡） | 已实现 | wislap | F1 客户端交互底座 | 2026-11-20 |
| [0049](../adr/0049-hud-design-system-and-layout.md) | 近未来战术 HUD 设计系统、九宫格布局与建造分类字段 | 已归档（见 [docs/specs/client-hud-input.md](../specs/client-hud-input.md)）；部分被 0062 取代（Hud 面板改为按槽位与 order 注册装配）、部分被 0063 取代、部分被 0070 取代、部分被 0072 取代、部分被 0081 取代（`StockPanel` 叠加消费模拟侧稳态流率与客户端 `burst-rates.ts` 突发滑窗并统一对称舍入显示） | 已实现 | wislap | F2 战术 HUD 主体 | 2026-11-20 |
| [0050](../adr/0050-tactical-sandbox-rendering-and-gpu-lifecycle.md) | 电子沙盘程序化建筑渲染、战术圈层反馈与 WebGL 资源生命周期 | 已归档（见 [docs/specs/stage-and-render.md](../specs/stage-and-render.md)）；部分被 0051 取代、部分被 0063 取代、部分被 0080 取代、部分被 0082 取代 | 已实现 | wislap | F4 电子沙盘渲染与 GPU 治理 | 2026-11-20 |
| [0051](../adr/0051-scene-culling-depth-precision-and-decal-stack.md) | 全图批次视锥裁剪契约、动态深度窗口与地表贴花层级 | 已归档（见 [docs/specs/stage-and-render.md](../specs/stage-and-render.md)）；部分被 0063 取代 | 已实现 | wislap | R1 场景视锥裁剪与深度精度治理 | 2026-11-21 |
| [0052](../adr/0052-terrain-clearance-tiers-and-smooth-flow-gradients.md) | 地形净空分档与连续流场方向梯度 | 已归档（见 [docs/specs/locomotion.md](../specs/locomotion.md)）；部分被 0055 取代、部分被 0059 取代 | 已实现 | wislap | S1 地形净空与连续流场 | 2026-11-21 |
| [0053](../adr/0053-damped-asymmetric-avoidance-arrival-hysteresis-and-wall-margins.md) | 阻尼非对称避让、到达迟滞与墙体边距 | 已归档（见 [docs/specs/locomotion.md](../specs/locomotion.md)）；部分被 0056 取代、部分被 0059 取代 | 已实现 | wislap | S2 阻尼避让与到达迟滞 | 2026-11-21 |
| [0054](../adr/0054-squad-leader-anchor-role-formations-and-cruise-sync.md) | 小队虚拟领航锚点、混编职能分排与巡航控速 | 已归档（见 [docs/specs/locomotion.md](../specs/locomotion.md)）；部分被 0056 取代、部分被 0057 取代、部分被 0059 取代 | 已实现 | wislap | S3 小队编队领航与混编协同 | 2026-11-21 |
| [0055](../adr/0055-resumable-upwind-eikonal-and-component-reachability.md) | 可恢复迎风 Eikonal 求解器与连通分量可达性 | 已归档（见 [docs/specs/locomotion.md](../specs/locomotion.md)）；部分被 0058 取代 | 已实现 | wislap | P1 寻路与运动 V2 重构 | 2026-11-21 |
| [0056](../adr/0056-watershed-proof-corridor-chains-command-snap-and-rear-yielding.md) | 分水岭防分裂空间聚类与宽门走廊链、MoveCommand 近端吸附及纵向后车让行 | 已归档（见 [docs/specs/locomotion.md](../specs/locomotion.md)）；部分被 0058 取代、部分被 0059 取代 | 已实现 | wislap | P2 寻路与运动 V2 重构 | 2026-11-21 |
| [0057](../adr/0057-geodesic-distance-cruise-pacing-and-immediate-squad-orders.md) | 基于连续测地距截尾中位数的巡航控速与小队指令首拍瞬发 | 已归档（见 [docs/specs/locomotion.md](../specs/locomotion.md)）；部分被 0058 取代 | 已实现 | wislap | P3 寻路与运动 V2 重构 | 2026-11-21 |
| [0058](../adr/0058-real-map-locomotion-hardening-and-squad-cleanup.md) | 实图寻路硬化、混编净空统一与走廊及状态收口 | 已归档（见 [docs/specs/locomotion.md](../specs/locomotion.md)）；部分被 0059 取代 | 已实现 | wislap | P4 寻路与运动实图硬化与收口 | 2026-11-21 |
| [0059](../adr/0059-damped-aperture-locomotion-mixed-cohesion-and-surround-arcs.md) | 阻尼速度惯性、混编统一流域、空间孔径缩列与弧形包抄 | 已归档（见 [docs/specs/locomotion.md](../specs/locomotion.md)） | 已实现 | wislap | P5 寻路与集群运动融合重构 | 2026-11-21 |
| [0060](../adr/0060-orbital-3d-camera-ray-anchored-controls-and-volume-picking.md) | 全 3D 自由轨道沙盘镜头、射线锚定操控与三维实体拾取 | 已归档（见 [docs/specs/client-hud-input.md](../specs/client-hud-input.md)）；部分被 0062 取代（三维拾取拆分为 client/picking.ts 与 features/selection/ui/pick-ray.ts）、部分被 0063 取代 | 已实现 | wislap | R2 全 3D 自由轨道镜头与三维交互 | 2026-11-21 |
| [0063](../adr/0063-field-visual-pipeline-hud-and-camera-evolution.md) | 晴野（Field）视觉管线、8 槽位胶囊 HUD、Dolly-Zoom 镜头与客户端契约收口 | 已归档（见 [docs/specs/client-hud-input.md](../specs/client-hud-input.md)）；部分被 0070 取代、部分被 0079 取代、部分被 0082 取代、部分被 0084 取代 | 已实现 | wislap | 视觉与前端架构收口 | 2026-11-28 |
| [0065](../adr/0065-third-review-remediation-and-agent-guardrails.md) | 第三轮外部评审整改与 Agent 防误判护栏 | 已取代（见 0083）；部分被 0082 取代 | 已实现 | wislap | 治理 | 2026-11-28 |
| [0070](../adr/0070-system-pause-menu-overlay-stack-and-preferences.md) | 系统暂停菜单、模态叠加层栈、统一偏好设置与三槽位可改键 | 已归档（见 [docs/specs/client-hud-input.md](../specs/client-hud-input.md)）；部分被 0071 取代、部分被 0080 取代 | 已实现 | wislap | 前端与体验深化 | 2026-12-01 |
| [0071](../adr/0071-meta-foundation-hub-lifecycle-and-local-saves.md) | 局外指挥中心底座、应用双态生命周期与本地分槽存档 | 已归档（见 [docs/specs/meta-and-saves.md](../specs/meta-and-saves.md)）；部分被 0074 取代（`MatchSummaryChannel` 扩充无雾泄 KPI 遥测字段：`powerOutEntityTicks`、`interceptedCycles`、`peakUnitsAlive`、`capturesByTag`）、部分被 0076 取代、部分被 0078 取代、部分被 0079 取代、部分被 0080 取代 | 已实现 | wislap | 局外指挥中心与存档底座 | 2026-12-03 |
| [0072](../adr/0072-construction-hud-preview-and-draft-inspection.md) | 建造栏槽位快选、建造预览卡片与暂停草稿检视 | 已归档（见 [docs/specs/client-hud-input.md](../specs/client-hud-input.md)） | 已实现 | wislap | 局外指挥中心与存档底座 | 2026-12-03 |
| [0073](../adr/0073-command-waypoints-trajectory-and-motion-prediction.md) | 战术指令路径点、走廊预测轨迹与小队运动可视化 | 已归档（见 [docs/specs/client-hud-input.md](../specs/client-hud-input.md)） | 已实现 | wislap | 战术指挥与预览 | 2026-12-04 |
| [0076](../adr/0076-foundry-academy-dual-currency-and-contract-kpis.md) | 工程研发所、指挥学院双货币体系与星球合同 KPI 系统 | 已归档（见 [docs/specs/meta-and-saves.md](../specs/meta-and-saves.md)）；部分被 0077 取代、部分被 0080 取代 | 已实现 | wislap | Milestone C 局外双货币成长与合同 KPI | 2026-12-04 |
| [0077](../adr/0077-star-belt-planet-maps-neutral-ruins-and-contracts-board.md) | 星环星带新星球双战区、中立遗迹部署与合同大厅浮窗 | 已归档（见 [docs/specs/meta-and-saves.md](../specs/meta-and-saves.md)）；部分被 0080 取代 | 已实现 | wislap | Milestone D 新星球战区、中立遗迹与合同大厅 | 2026-12-04 |
| [0078](../adr/0078-multi-sector-balance-eval-and-kpi-calibration.md) | 多星区平衡对拍扩展与单位 / KPI 数值校准 | 已归档（见 [docs/specs/meta-and-saves.md](../specs/meta-and-saves.md)） | 已实现 | wislap | Milestone E 多星区平衡对拍与数值校准 | 2026-12-05 |
| [0079](../adr/0079-persistent-stage-deploy-portal-and-render-watchdog.md) | 三层常驻单 Canvas 舞台、全息部署传送门与渲染看门狗 | 已归档（见 [docs/specs/stage-and-render.md](../specs/stage-and-render.md)）；部分被 0082 取代 | 已实现 | wislap | 三层舞台与常驻渲染底座 | 2026-12-06 |
| [0080](../adr/0080-orbital-bridge-vrm-glb-and-war-table-hologram.md) | 低轨指挥舰桥、VRM 角色管线、程序化 GLB 与 3D 全息战术沙盘 | 已归档（见 [docs/specs/stage-and-render.md](../specs/stage-and-render.md)） | 已实现 | wislap | 轨道舰桥与 3D 指挥中心 | 2026-12-06 |
| [0082](../adr/0082-webgpu-tsl-render-pipeline-and-tooling-guardrails.md) | WebGPU/TSL 原生渲染管线、双后端生命周期与工程门禁加固 | 已归档（见 [docs/specs/stage-and-render.md](../specs/stage-and-render.md)）；部分被 0084 取代 | 已实现 | wislap | WebGPU/TSL 渲染迁移与门禁加固 | 2026-12-06 |
| [0084](../adr/0084-unified-hdr-industrial-battle-rendering-and-denoised-topdown.md) | 统一 HDR 工业战场渲染、去噪正交俯视与单调双通道战争迷雾 | 已归档（见 [docs/specs/stage-and-render.md](../specs/stage-and-render.md)） | 已实现 | wislap | 统一 HDR 工业战场视觉与去噪俯视重构 | 2026-12-08 |

## 批次时间线

### M0 架构基线（2026-11-14）
- [0001 ADR 流程与文档体系](../adr/0001-adr-process-and-docs.md)
- [0002 插件形态：static 面板 + Python 薄壳](../adr/0002-plugin-form-static-panel.md)
- [0003 技术栈](../adr/0003-tech-stack.md)
- [0004 无头模拟核心、Worker 与命令 / 快照 / 事件协议](../adr/0004-headless-sim-worker-protocol.md)
- [0005 固定步长 20Hz、变速与暂停](../adr/0005-fixed-timestep-speed-pause.md)
- [0006 确定性](../adr/0006-determinism.md)
- [0007 功能优先目录与依赖规则](../adr/0007-feature-first-layout-dependency-rules.md)
- [0008 模块协作模式](../adr/0008-module-collaboration.md)
- [0009 部分 ECS 的边界](../adr/0009-partial-ecs-boundary.md)
- [0010 地形模型与分区流场](../adr/0010-terrain-model-sector-flowfields.md)
- [0011 弹道与效果的组合模型](../adr/0011-projectile-effect-composition.md)
- [0012 建造即实体](../adr/0012-construction-as-entity.md)
- [0013 修正值管线](../adr/0013-modifier-pipeline.md)
- [0014 数据驱动的边界](../adr/0014-data-driven-boundaries.md)
- [0015 地图格式契约与版本号](../adr/0015-map-format-versioning.md)
- [0016 多语言策略](../adr/0016-i18n-strategy.md)
- [0017 防腐化机制](../adr/0017-anti-decay-mechanisms.md)
- [0018 许可证与依赖许可证](../adr/0018-licenses.md)

### M1 前置（2026-11-15）
- [0019 阵营模型与玩法可插拔](../adr/0019-factions-and-pluggable-modes.md)
- [0020 数值、时间与容量约定](../adr/0020-numeric-time-capacity-conventions.md)
- [0021 延迟效果与实体关系](../adr/0021-scheduled-effects-entity-relations.md)
- [0022 对局启动参数、内容 ID 与内容包](../adr/0022-match-setup-content-ids-packs.md)
- [0023 网格图层、编组、命令 schema、RNG 登记与运行时限制](../adr/0023-grid-layers-groups-commands-rng-runtime-limits.md)
- [0024 评估框架：性能基线与数值平衡](../adr/0024-evaluation-framework.md)
- [0025 物流模型：运力配额、统一货物与自动路由](../adr/0025-logistics-model.md)

### M1 模拟核心（2026-11-15）
- [0026 模拟内核的实现约定](../adr/0026-kernel-implementation-conventions.md)

### M2 第一个参考实现（2026-11-16）
- [0027 地图格式、地形规则、分区流场与移动的实现约定](../adr/0027-map-terrain-flowfield-movement.md)
- [0028 渲染、镜头与拾取](../adr/0028-rendering-camera-picking.md)

### M3 跨模块参考实现（2026-11-17）
- [0029 建造实现：蓝图、工地、拆除残骸与道路工程](../adr/0029-construction-implementation.md)
- [0030 物流实现约定：付费方、道路倍率、走廊拦截与拓扑增量失效](../adr/0030-logistics-implementation.md)
- [0031 战斗、修正值与检视约定](../adr/0031-combat-modifiers-inspect.md)
- [0032 宿主显示模式与自动暂停](../adr/0032-host-display-autopause.md)
- [0033 《设计决策清单 v2》被引用条目](../adr/0033-design-checklist-referenced-items.md)

### M4 MVP 收尾（2026-11-17）
- [0034 小队](../adr/0034-squads.md)
- [0035 攻占模式、导演与胜负](../adr/0035-assault-mode-director-victory.md)
- [0036 控制者状态与存档](../adr/0036-controller-state-save-load.md)
- [0037 策略机器人与对拍](../adr/0037-eval-bots-balance-runner.md)

### M5（2026-11-18）
- [0038 据点、废墟、占领与禁建区](../adr/0038-outposts-ruins-capture-exclusion.md)
- [0039 视野与战争迷雾](../adr/0039-vision-fog-of-war.md)
- [0040 实体 ID 复用与组件数组读取](../adr/0040-entity-id-reuse-component-reads.md)

### 治理（2026-11-18）
- [0041 门禁与索引 v2](../adr/0041-governance-and-indexes-v2.md)
- [0042 验证分段与 CI 并行](../adr/0042-verification-segmentation-parallel-ci.md)
- [0043 评审整改约定](../adr/0043-review-remediation.md)
- [0044 ADR 实现状态字段](../adr/0044-adr-implementation-field.md)
- [0045 第二轮评审整改约定](../adr/0045-second-review-conventions.md)
- [0046 文档一致性约定](../adr/0046-doc-consistency-conventions.md)
- [0047 组件归属声明与契约清单](../adr/0047-component-ownership-manifest.md)
- [0061 文档抽象层级与调参记录约定](../adr/0061-doc-abstraction-and-tuning-records.md)
- [0065 第三轮外部评审整改与 Agent 防误判护栏](../adr/0065-third-review-remediation-and-agent-guardrails.md)

### F1 客户端交互底座（2026-11-20）
- [0048 客户端交互模式、检视焦点与强类型检查器契约](../adr/0048-interaction-modes-and-inspector-contract.md)

### F2 战术 HUD 主体（2026-11-20）
- [0049 近未来战术 HUD 设计系统、九宫格布局与建造分类字段](../adr/0049-hud-design-system-and-layout.md)

### F4 电子沙盘渲染与 GPU 治理（2026-11-20）
- [0050 电子沙盘程序化建筑渲染、战术圈层反馈与 WebGL 资源生命周期](../adr/0050-tactical-sandbox-rendering-and-gpu-lifecycle.md)

### R1 场景视锥裁剪与深度精度治理（2026-11-21）
- [0051 全图批次视锥裁剪契约、动态深度窗口与地表贴花层级](../adr/0051-scene-culling-depth-precision-and-decal-stack.md)

### S1 地形净空与连续流场（2026-11-21）
- [0052 地形净空分档与连续流场方向梯度](../adr/0052-terrain-clearance-tiers-and-smooth-flow-gradients.md)

### S2 阻尼避让与到达迟滞（2026-11-21）
- [0053 阻尼非对称避让、到达迟滞与墙体边距](../adr/0053-damped-asymmetric-avoidance-arrival-hysteresis-and-wall-margins.md)

### S3 小队编队领航与混编协同（2026-11-21）
- [0054 小队虚拟领航锚点、混编职能分排与巡航控速](../adr/0054-squad-leader-anchor-role-formations-and-cruise-sync.md)

### P1 寻路与运动 V2 重构（2026-11-21）
- [0055 可恢复迎风 Eikonal 求解器与连通分量可达性](../adr/0055-resumable-upwind-eikonal-and-component-reachability.md)

### P2 寻路与运动 V2 重构（2026-11-21）
- [0056 分水岭防分裂空间聚类与宽门走廊链、MoveCommand 近端吸附及纵向后车让行](../adr/0056-watershed-proof-corridor-chains-command-snap-and-rear-yielding.md)

### P3 寻路与运动 V2 重构（2026-11-21）
- [0057 基于连续测地距截尾中位数的巡航控速与小队指令首拍瞬发](../adr/0057-geodesic-distance-cruise-pacing-and-immediate-squad-orders.md)

### P4 寻路与运动实图硬化与收口（2026-11-21）
- [0058 实图寻路硬化、混编净空统一与走廊及状态收口](../adr/0058-real-map-locomotion-hardening-and-squad-cleanup.md)

### P5 寻路与集群运动融合重构（2026-11-21）
- [0059 阻尼速度惯性、混编统一流域、空间孔径缩列与弧形包抄](../adr/0059-damped-aperture-locomotion-mixed-cohesion-and-surround-arcs.md)

### R2 全 3D 自由轨道镜头与三维交互（2026-11-21）
- [0060 全 3D 自由轨道沙盘镜头、射线锚定操控与三维实体拾取](../adr/0060-orbital-3d-camera-ray-anchored-controls-and-volume-picking.md)

### 前端重构 P3（2026-11-24）
- [0062 客户端贡献点注册：场景层、HUD 面板、检视器与小地图由功能声明、app 装配](../adr/0062-client-contribution-registry.md)

### 视觉与前端架构收口（2026-11-28）
- [0063 晴野（Field）视觉管线、8 槽位胶囊 HUD、Dolly-Zoom 镜头与客户端契约收口](../adr/0063-field-visual-pipeline-hud-and-camera-evolution.md)

### 文档治理收口（2026-11-28）
- [0064 将 `game_design.md` 降级为无约束力的早期概念讨论归档](../adr/0064-downgrade-game-design-doc-to-historical-draft.md)

### 玩法深化（2026-11-28）
- [0066 补给分诊、重叠覆盖级联、断电停火与三层战场归因](../adr/0066-supply-triage-cascading-coverage-and-power-blackout.md)
- [0067 全局数值管线、非线性响应曲线、开放标签与阵营修饰/解锁域](../adr/0067-global-stat-curves-modifier-and-unlock-domains.md)
- [0068 断电移速硬停止与小队停机成员隔离](../adr/0068-energy-blackout-hard-stop-and-stranded-squad-isolation.md)
- [0069 建造生命周期收束、三层视野放置校验、暂停规划缓冲与战毁重建](../adr/0069-construction-lifecycle-pause-plan-rebuild-and-capture.md)

### 前端与体验深化（2026-12-01）
- [0070 系统暂停菜单、模态叠加层栈、统一偏好设置与三槽位可改键](../adr/0070-system-pause-menu-overlay-stack-and-preferences.md)

### 局外指挥中心与存档底座（2026-12-03）
- [0071 局外指挥中心底座、应用双态生命周期与本地分槽存档](../adr/0071-meta-foundation-hub-lifecycle-and-local-saves.md)
- [0072 建造栏槽位快选、建造预览卡片与暂停草稿检视](../adr/0072-construction-hud-preview-and-draft-inspection.md)

### 战术指挥与预览（2026-12-04）
- [0073 战术指令路径点、走廊预测轨迹与小队运动可视化](../adr/0073-command-waypoints-trajectory-and-motion-prediction.md)

### Milestone A 底层正交原语底座（2026-12-04）
- [0074 正交战斗原语、高地与空地空间域、运营建筑阵营授予及无雾泄 KPI 遥测](../adr/0074-combat-elevation-domain-grants-and-kpi-telemetry.md)

### Milestone B 空中移动层与局内战术扩充（2026-12-04）
- [0075 数据驱动空中移动层、空军与多投送弹道渲染及基础战术内容扩充](../adr/0075-air-movement-layer-visuals-and-tactical-content-pack.md)

### Milestone C 局外双货币成长与合同 KPI（2026-12-04）
- [0076 工程研发所、指挥学院双货币体系与星球合同 KPI 系统](../adr/0076-foundry-academy-dual-currency-and-contract-kpis.md)

### Milestone D 新星球战区、中立遗迹与合同大厅（2026-12-04）
- [0077 星环星带新星球双战区、中立遗迹部署与合同大厅浮窗](../adr/0077-star-belt-planet-maps-neutral-ruins-and-contracts-board.md)

### Milestone E 多星区平衡对拍与数值校准（2026-12-05）
- [0078 多星区平衡对拍扩展与单位 / KPI 数值校准](../adr/0078-multi-sector-balance-eval-and-kpi-calibration.md)

### 三层舞台与常驻渲染底座（2026-12-06）
- [0079 三层常驻单 Canvas 舞台、全息部署传送门与渲染看门狗](../adr/0079-persistent-stage-deploy-portal-and-render-watchdog.md)

### 轨道舰桥与 3D 指挥中心（2026-12-06）
- [0080 低轨指挥舰桥、VRM 角色管线、程序化 GLB 与 3D 全息战术沙盘](../adr/0080-orbital-bridge-vrm-glb-and-war-table-hologram.md)

### 模拟底座收口与 Phase 1 勘误（2026-12-06）
- [0081 模拟侧经济流率、正交断电组件、迷雾战斗门控与 Phase 1 勘误](../adr/0081-sim-flow-rates-power-offline-fow-combat-and-p1-errata.md)

### WebGPU/TSL 渲染迁移与门禁加固（2026-12-06）
- [0082 WebGPU/TSL 原生渲染管线、双后端生命周期与工程门禁加固](../adr/0082-webgpu-tsl-render-pipeline-and-tooling-guardrails.md)

### 治理减负与活规约体系（2026-12-07）
- [0083 现行规约层、历史 ADR 归档、去形式主义与 Rust 式门禁引导](../adr/0083-living-specs-adr-archival-and-ratchet-guidance.md)

### 统一 HDR 工业战场视觉与去噪俯视重构（2026-12-08）
- [0084 统一 HDR 工业战场渲染、去噪正交俯视与单调双通道战争迷雾](../adr/0084-unified-hdr-industrial-battle-rendering-and-denoised-topdown.md)

### 音频底座与前端表现收口（2026-12-14）
- [0085 纯程序化 Web Audio 离线预烘焙管线与客户端音频贡献点](../adr/0085-procedural-web-audio-pipeline-and-contributions.md)
