# 0067. 全局数值管线、非线性响应曲线、开放标签与阵营修饰/解锁域

- 状态：已采纳
- 实现：已实现
- 日期：2026-11-29
- 决策者：wislap
- 批次：玩法深化
- 领域：架构
- 部分取代：0013（升级二元线性叠加为三段式 `add -> curve(rate_bp) -> BigInt mult_bp` 通用管线与单注册 `defineStat`）
- 部分取代：0014（开放 `ContentId` 原型能力标签与 `requiresUnlock`，在不越界脚本化的前提下支撑科技/词条/事件定向作用域）
- 部分取代：0020（建造、生产与占领由每 tick 整拍计数升级为 `1000/tick` milli-work 连续工效累加）
- 部分取代：0022（`MatchSetup.factions[].carryIn` 扩展 `modifiers` 并打通开局 `unlocks` 与修饰注入）
- 部分取代：0023（内核新增 `SubjectTags` 驻留契约组件、`claimModifierDomain`/`claimUnlockDomain` 单写者域与快照通道）
- 部分取代：0026（内核新增 `ctx.hasEntityModifier`、实体/阵营联合查询与 `FactionModifiersChannel`/`FactionUnlocksChannel` 保留通道）
- 部分取代：0029（`Structure.paidCostBp: 'u32'` 锁定拆解上限，`PlaceCommand` 增加解锁校验，建造/道路统一按 `BuildCost` `base = 10000` 缩放）
- 部分取代：0031（检视器归因扩展至实体级与阵营级合并视图，并区分 `add`/`rate_bp`/`mult_bp`）
- 部分取代：0047（内核契约组件清单新增 `SubjectTags`，由内核定义归属并由建造/单位模块写入）
- 部分取代：0066（`PowerOutModifier`、`EnergyLowModifier`、`EnergyEmptyModifier` 迁入第三段独立乘区 `mult_bp`，根除断电被加法攻速稀释漏洞）

## 背景

既有修正值管线（[ADR 0013](0013-modifier-pipeline.md)、[ADR 0031](0031-combat-modifiers-inspect.md)）仅覆盖实体级组件修饰与线性 `add + mul_bp` 二元叠加，在支撑科技树、Rogue 词条、全局事件、开局携带（`carryIn`）与多子系统数值联动时暴露出五类结构性缺口：

1. **线性 `mul_bp` 易失控且独立乘区被稀释**：同一加法百分比池同时承担增益叠乘与硬性惩罚。例如 [ADR 0066](0066-supply-triage-cascading-coverage-and-power-blackout.md) 中的断电停火 `PowerOutModifier`（`-10000 bp`）若与外部 `+300%` 攻速加成线性求和，合成为 `300%` 仍可开火；而移速、冷却、减伤等叠乘缺乏边际递减曲线，极易触及 `0` 或无上限膨胀。
2. **缺少阵营级与定向作用域修饰通道**：仅有挂在实体上的 `ModifierRef` 组件，无法以阵营为粒度按能力标签对某类单位或建筑（如全炮塔、全地面单位、特定原型）施加修饰，也缺少开局 `MatchSetup.factions[].carryIn` 的统一修饰与解锁注入入口（[ADR 0022](0022-match-setup-content-ids-packs.md)）。
3. **缺少实体能力的开放静态标签**：既有的 `requiresUnlock` 与内容能力分类停留在声明期设想（[ADR 0014](0014-data-driven-boundaries.md)），模拟内核没有驻留原型标签的契约组件，导致定向加成要么硬编码种类判断、要么在每个系统自建过滤表。
4. **规则与客户端同构评估缺位**：客户端建造预览、UI 面板与外部控制者需要与模拟层完全一致地求值阵营修饰与内容解锁状态，否则会出现预览造价/速率/解锁态与 Worker 裁决分叉。
5. **受控子系统的数值边界尚未成文锁定**：血量/载重上限在运行时受修饰变化后的延迟同步、建造/生产/占领的离散 tick 截断、折扣修饰下的拆解退款套利、拓扑半径静态锚定，以及主动暂停态下提交命令的锁步队列语义，均需作为全局数值管线落地的刚性不变量一并确立。

## 决策

### 1. 三段式通用数值管线与单一真源 `defineStat`

- **唯一真源与重名即错**：每个统计量 `StatDef` 由所属功能在其 `protocol.ts` 中通过 `defineStat(id, spec?)` 唯一注册；`STAT_REGISTRY` 禁止重复注册同一 `ContentId`（重复调用直接抛出异常），以此保证 `core`、模拟系统与客户端 UI 读取同一份 `curve`、`min`/`max` 边界与 `quantize`（`'none' | 'floor' | 'round' | 'ceil'`）定义。
- **三段式叠加顺序**：废弃既有单一 `mul_bp` 操作，将 `ModifierOp` 定义为 `'add' | 'rate_bp' | 'mult_bp'`。`evaluateStat(stat, base, add, rateBp, multBpList)` 对任意实体或阵营查询严格执行四步求值：
  1. **基础加值段**：`basePlusAdd = base + sum(add)`；
  2. **曲线响应段**：汇总所有 `rate_bp`（实体与匹配阵营域之和），送入该 `StatDef` 唯一绑定的 `CurveSpec` 求解（`evaluateCurveMulBp` 或 `evaluateCurveOffset`）；
  3. **独立乘区段**：对 `multBpList` 中的每一项执行精确可交换的 `BigInt` 连乘 `∏(10000n + BigInt(m)) / 10000n^k`。若存在任一项满足 `10000 + m <= 0`（即 `m <= -10000`），结果直接归零；`BigInt` 连乘保证无论数组排列顺序如何，跨平台与跨次运行均严格一致；
  4. **夹紧与量化段**：按 `[stat.min, stat.max]` 夹紧并执行 `stat.quantize`（同时规范化 `-0` 为 `0`）。
- **能源与断电惩罚迁入独立乘区**：[ADR 0066](0066-supply-triage-cascading-coverage-and-power-blackout.md) 中的 `PowerOutModifier`、`EnergyLowModifier`、`EnergyEmptyModifier` 全部由线性百分比迁入第三段独立乘区 `'mult_bp'`。`PowerOutModifier = -10000` 在独立乘区直接令射速归零，彻底根除被高额 `rate_bp` 攻速加成稀释的漏洞。

### 2. 确定性定点非线性响应曲线（无超越函数与幂运算）

- **纯整数定点超越函数近似**：在 `core/int.ts` 保留 `lnMilli` 并新增 `expMicro(xMicro)`，通过 `LN2_MICRO = 693147` 区间规约（`xMicro = k * LN2_MICRO + r`）、8 项定点 Horner 泰勒多项式与整数倍乘/除缩放实现 `round(1e6 * e^(xMicro / 1e6))`。`core/`、`kernel/` 与模拟纯度区严禁调用 `Math.exp`、`Math.log`、`Math.tanh` 与 `**`（[ADR 0006](0006-determinism.md)）。
- **曲线族与双模式**：`CurveSpec` 支持 `'linear'`、`'hyperbolic'`、`'log'`、`'sigmoid'`、`'tanh'` 五种曲线族，并提供两种组合模式 `CurveMode`：
  - **`'mul'` 模式（适用于 `Base > 0` 的倍率型属性，如射速、伤害、移速、血量上限、载重）**：`rateBp >= 0` 时返回 `10000 + gainBp(curve, rateBp)`；对非线性曲线（`hyperbolic | log | sigmoid | tanh`），`rateBp < 0` 时采用**倒数对称** `floorDiv(100_000_000, 10000 + gainBp(curve, -rateBp))`，取值恒落于 `(0, 10000]`、无除零奇点（pole-free）且全区间严格单调；`'linear'` 维持 `Math.max(0, 10000 + floorDiv(rateBp * scaleBp, 10000))`。
  - **`'offset'` 模式（适用于 `Base = 0` 的偏移型属性，如暴击率、伤害减免等）**：直接向 `basePlusAdd` 叠加对称有符号偏移 `±gainBp(curve, |rateBp|)`（`rateBp = 0` 时返回 `0`）。

### 3. 开放 `ContentId` 原型标签、`SubjectTags` 驻留与 `O(1)` 桶缓存

- **开放 `ContentId` 标签与 `requiresUnlock`**：单位与建筑内容 schema 开放可选 `tags: ContentId[]` 与 `requiresUnlock: ContentId`。`content/load.ts` 与 `content/resolve-structures.ts` 在构建/加载阶段自动派生规范化能力标签并合并作者显式标签（去重后升序排序）：
  - 单位自动派生：`unit.id`、`frontline_td:kind.unit`、`frontline_td:move.<移动类>`，以及条件角色标签 `frontline_td:role.combat`（含武器）、`frontline_td:role.interceptor`（含拦截器）；
  - 建筑自动派生：`structure.id`、`frontline_td:kind.structure`、`frontline_td:cat.<建造分类>`，以及条件角色标签 `frontline_td:role.combat`、`frontline_td:role.turret`、`frontline_td:role.logistics`、`frontline_td:role.producer`、`frontline_td:role.wall`、`frontline_td:role.core`。
- **不越界脚本化（[ADR 0014](0014-data-driven-boundaries.md)）**：`tags` 与 `requiresUnlock` 仅作为静态 `ContentId` 全包含过滤条件（`matchesSubjectTags`）与开局/局内解锁键，不在数据层引入布尔表达式、DSL 或脚本求值；模拟系统仍禁止直接判断具体原型 ID，科技、词条与事件通过能力标签对能力子集生效。
- **内核 `SubjectTags` 契约组件与 `O(1)` 桶缓存**：
  - 内核定义契约组件 `SubjectTags = defineComponent('frontline_td:subject_tags', { id: 'u16' })`（按 [ADR 0047](0047-component-ownership-manifest.md) 登记于 `KERNEL_COMPONENTS` 与清单），由 `ctx.internTags(tags)` 将排序去重后的标签集驻留为唯一 `u16` 整数（`0` 代表空集）。
  - 内核维护 `statBucketCache`（数值键为 `(stat.index * 65536 + tagSetId) * 65536 + faction` -> `{ add, rateBp, multBp }`），使热路径 `ctx.stat(stat, id, base)` 按 `O(1)` 查表汇总阵营域贡献并叠加实体级 `ModifierRef` 组件；缓存仅在修饰域写入触发 `modifierEpoch` 递增时整表清空。

### 4. 单写者修饰/解锁域、`MatchSetup` 注入与同构快照通道

- **单写者域原语与清单可审计**：内核在 `ModuleBuilder` 开放对称原语 `claimModifierDomain(id)`（返回 `ModifierDomainWriter`）与 `claimUnlockDomain(id)`（返回 `UnlockDomainWriter`），校验 `ContentId` 并强制每个域 ID 全局仅能有一个写者；`Simulation.describeManifest()` 与 `tooling/gen-index.ts` 在 `docs/generated/contracts.md` 中同步输出各模块的「修饰域」与「解锁域」。
- **内置 `carry_in` 域与 `MatchSetup` 扩展**：内核保留内置域 `'frontline_td:kernel.carry_in'`。`MatchSetup.factions[].carryIn` 在既有 `unlocks` 基础上扩展可选 `modifiers`（包含 `stat`、`op`、`value`、`source`、`tags`、`visibility`），由 `resolveSetup` 校验所有 `stat` 已注册后在模拟初始化时注入 `carry_in` 解锁域与修饰域（[ADR 0022](0022-match-setup-content-ids-packs.md)）。
- **合并归因与检视器升级**：`ctx.modifiersOf(id)` 与 `Simulation.inspect` 将原本仅含实体组件的归因清单扩展为实体级（`scope: 'entity'`）与命中当前实体的阵营域（`scope: 'faction'`）合并视图，按规范序输出并显式携带 `op: 'add' | 'rate_bp' | 'mult_bp'`（部分取代 [ADR 0031](0031-combat-modifiers-inspect.md)）。
- **自动 epoch 缓存快照通道与迷雾隔离**：内核保留内置只读通道 `FactionModifiersChannel`（`frontline_td:kernel.faction_modifiers`）与 `FactionUnlocksChannel`（`frontline_td:kernel.faction_unlocks`），禁止功能模块自行声明占用。`snapshotFor(observer)` 按 `(observer, modifierEpoch)` 与 `(observer, unlockEpoch)` 缓存下发：观察者可见本阵营全部修饰以及他方 `visibility: 'all'` 修饰（`vision: 'omniscient'` 观察者可见全部），并接收本阵营已解锁 `ContentId` 列表。客户端 UI（`snapshotFactionStat`、`isContentUnlocked`）与外部控制者直接消费通道与 `core/stats.ts` 同一套纯评估函数，保证界面预览、控制者决策与内核结算同构一致。
- **完整序列化**：`serializeState` / `restoreState` 按确定性排序序列化并恢复 `tagSets`、`modifierEpoch`、`unlockEpoch`、`modifierDomains` 与 `unlockDomains`，保证读档后的状态哈希与 `statBucketCache` 行为一致。

### 5. 受控子系统不变量

- **`syncedEpoch` 与 `ctx.hasEntityModifier` 门控的无状态上限同步**：
  - `Health`（`syncedEpoch: 'u32'`）与 `CargoStore`（`syncedEpoch: 'u32'`）将上次同步的 `modifierEpoch() + 1` 直接保存在 ECS 组件字段中，**禁止**在模块闭包中缓存 `lastSyncedEpoch` 或句柄集合；实体携带对应属性的实体级修饰（`ctx.hasEntityModifier(stat, eid)` 为真）时绕过 epoch 缓存并置 `syncedEpoch = 0`，确保实体修饰增删与读档恢复完全确定性一致。
  - `MaxHealth` 动态变化时按当前血量比例缩放（`oldHp <= 0` 保持不变、绝不复活死亡实体；否则 `floorDiv(oldHp * newMax, oldMax)` 并钳制至 `[1, newMax]`）。
  - `CargoCapacity` 动态缩容后若既有存量已满足新上限（`amt >= newCap`），同步清空 `since` 与 `unmet` 状态，防止满仓后仍残留陈旧缺货标记。
- **`1000/tick` 千分工效进度（milli-work）**：`construction`、`production` 与 `capture` 统一以每 tick `1000` 基准工效推进进度，使非整倍速率修饰（如 `+15%`、`+33%`）能平滑且确定性地反映在建造、生产与占领耗时上，消除整 tick 步进的舍入死区。
- **`BuildCost` `base = 10000` 统一口径与 `paidCostBp` 拆解上限**：工地建造、道路铺设与客户端 `BuildMenu` 统一以 `base = 10000` 求值 `BuildCost`（`max: 1_000_000`）并按 `floorDiv(costMilli * costBp, 10000)` 缩放材料需求；`Structure.paidCostBp: 'u32'` 记录实际建造比例，拆除返还先算 `actualPaid = floorDiv(origCost * paidCostBp, 10000)`，再以 `floorDiv(actualPaid * salvageBp, 10000)` 经 `SalvageRate` 缩放并硬性钳制为 `<= actualPaid`，彻底封堵“折扣建造后高价拆解”的套利漏洞。
- **拓扑几何半径保持静态**：建筑 `footprint`、敌方禁建 `exclusion` 半径以及物流节点 `connect` / `service` 拓扑半径均维持静态内容参数、不接入动态修饰管线，保障寻路阻挡网格、禁建边界与物流拓扑缓存的局部增量假设不被破坏（[ADR 0010](0010-terrain-model-sector-flowfields.md)、[ADR 0025](0025-logistics-model.md)、[ADR 0038](0038-outposts-ruins-capture-exclusion.md)）。
- **主动暂停（Active Pause）锁步命令队列约定**：`speedIndex = 0` 为客户端/运行时局部暂停态；主动暂停期间提交的命令留在命令队列中等待恢复后的 `tick + 1` 边界执行，**严禁**在暂停态直接突变模拟状态，也不得因提交命令而强制解除暂停（对齐 [ADR 0005](0005-fixed-timestep-speed-pause.md) 与 [ADR 0065](0065-third-review-remediation-and-agent-guardrails.md)）。

## 后果

- 全游戏数值（移动、战斗、建造、生产、占领、后勤、开局配置与客户端预览）统一收口至单一确定性三段式管线，具备非线性收敛特性、抗稀释独立乘区与全端同构可解释性。
- 开放 `ContentId` 能力标签与单写者修饰/解锁域为后续科技、词条、局外携带与事件系统提供了无脚本化、低耦合的扩展平面。
- `SubjectTags` 驻留、`(faction, statId, tagSetId)` `O(1)` 桶缓存与 `modifierEpoch` 惰性上限同步把全局修饰对热路径的性能影响收窄在常量级查表开销内；同时通过 `paidCostBp`、静态拓扑半径与锁步暂停规则锁死了经济套利与非确定性风险。
- 代价：内核引入了域映射表、`tagSets` 与 `BigInt` 第三段乘区计算，存档结构随之扩展；相关不变量由 `core/`、`kernel/`、子系统场景测试与契约清单生成门禁持续守护。

## 相关

- [architecture.md §6.11、§6.12](../design/architecture.md)
- [ADR 0005](0005-fixed-timestep-speed-pause.md)、[ADR 0006](0006-determinism.md)、[ADR 0010](0010-terrain-model-sector-flowfields.md)、[ADR 0013](0013-modifier-pipeline.md)、[ADR 0014](0014-data-driven-boundaries.md)、[ADR 0020](0020-numeric-time-capacity-conventions.md)、[ADR 0022](0022-match-setup-content-ids-packs.md)、[ADR 0023](0023-grid-layers-groups-commands-rng-runtime-limits.md)、[ADR 0025](0025-logistics-model.md)、[ADR 0026](0026-kernel-implementation-conventions.md)、[ADR 0029](0029-construction-implementation.md)、[ADR 0031](0031-combat-modifiers-inspect.md)、[ADR 0038](0038-outposts-ruins-capture-exclusion.md)、[ADR 0047](0047-component-ownership-manifest.md)、[ADR 0065](0065-third-review-remediation-and-agent-guardrails.md)、[ADR 0066](0066-supply-triage-cascading-coverage-and-power-blackout.md)
