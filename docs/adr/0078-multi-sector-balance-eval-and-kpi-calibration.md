# 0078. 多星区平衡对拍扩展与单位 / KPI 数值校准

- 状态：已归档（见 docs/specs/meta-and-saves.md）
- 实现：已实现
- 日期：2026-12-05
- 决策者：wislap
- 批次：Milestone E 多星区平衡对拍与数值校准
- 领域：内容
- 部分取代：0007（`eval-src-public-only` 依赖规则向 `eval/` 开放 `src/content/meta.ts` 与 `src/meta/index.ts` 公共入口）
- 部分取代：0024（离线平衡评测扩展为跨星区合同与研发所解锁矩阵）
- 部分取代：0037（将无头平衡运行器从单一 `proto_01` 原型图扩展为四扇区全量覆盖并纳入研发所科技合成机器人）
- 部分取代：0071（评估工具链直接复用局外 `composeMatchSetup` 与 `evaluateContractKpis` 进行多星区对拍）

## 背景

在 [ADR 0075](0075-air-movement-layer-visuals-and-tactical-content-pack.md)、[ADR 0076](0076-foundry-academy-dual-currency-and-contract-kpis.md) 与 [ADR 0077](0077-star-belt-planet-maps-neutral-ruins-and-contracts-board.md) 连续交付空军/防空/重甲单位、双货币工程研发所、合同 KPI 考核及 `citadel_03` / `archipelago_04` 两张新地图后，原有平衡运行器（[matches.ts](../../frontend/eval/balance/matches.ts)）仍仅跑单图 `proto_01`，且四项基础机器人不含任何研发所高阶建筑。无头摸底运行暴露出三类数值与考核失配：

1. **重甲乘法地板锁死基础火力**：`computeArmorMitigatedDamage`（[projectiles.ts](../../frontend/src/features/combat/sim/projectiles.ts)）采用固定护甲减免加 10% 保底。`beetle` 原先设定 `hp: 140, armor: 4`，导致 `robot`（基础伤害 4）每发仅造成 `0.4` 伤害、`turret`（伤害 6）每发仅 `2.0` 伤害，三个 `spire_hive` 战区（`canyon_02`、`citadel_03`、`archipelago_04`）上基础策略 0% 胜率，甚至满研发所科技也陷入 25 分钟平局。
2. **`spire_hive` 后期刷兵密度过高**：3200 HP 外加 900s 后 4s/只 的刷兵曲线使敌方在场单位在第 30 分钟滚雪球至 208 只，把有能力清掉前哨的高科技阵容也拖入拉锯。
3. **KPI 门槛与遥测口径偏离实际尺度**：物流周期 `cycleSeconds: 1` 下突袭怪短时摸线即累计 8–34 次 `interceptedCycles`，远超原先 `2–3` 上限；`powerOutEntityTicks` 按「缺电/停火实体数 × Tick」累加，单次波峰即可越过 `100–200`；`project_sector_recon` 的 `min_peak_units: 20` 低于开局自带的 24 个 `robot`，开场第 1 Tick 即白送达标。

## 决策

### 1. 多星区平衡运行器与合成兵种机器人（`eval/`、`dependency-cruiser.config.ts`）

- 调整 [dependency-cruiser.config.ts](../../frontend/dependency-cruiser.config.ts) 中 `eval-src-public-only` 规则，仅对 `eval/` 放开 `src/content/meta.ts` 与 `src/meta/index.ts` 两个公共桶入口（`src/` 各层约束与 `content-index-not-to-meta` 保持原封不动）。
- 新增 [combined-arms.ts](../../frontend/eval/bots/combined-arms.ts) 与 `canBuildStructure`（[common.ts](../../frontend/eval/bots/common.ts)），按解锁表建造 `aa_battery`、`drone_hangar`、`cryo_tower`、`heavy_bay`、`mortar_battery` 并在双矿稳态后多队协同推进；后置版本为对比供电稳态，在前期建筑链中补充第 2 座 `power_plant` 以验证「电网稳态优先 vs 早期压榨速推」策略差异。
- 升级 [matches.ts](../../frontend/eval/balance/matches.ts)：支持 `--scenarios=all|...`、`--bots=...`、`--unlocks=auto|none|foundry`、`--limit=<minutes>`，经由 `composeMatchSetup` 装配真实战区并采集 `MatchSummaryChannel` 与 `evaluateContractKpis` 指标。

### 2. 单位、巢穴与海岛开局校准（`units.ts`、`structures.ts`、`scenarios.ts`）

- **`frontline_td:beetle`**（[units.ts](../../frontend/src/content/frontline_td/units.ts)）：`hp` 从 `140` 调为 `110`，`armor` 从 `4` 调为 `2`。`robot` 单发伤害由 `0.4` 提升至 `2.0`（保留 50% 减伤重甲定位），`vanguard_mech`（50% 穿甲）单发 `13.0` 仍保有鲜明反甲优势。同步更新 [load.test.ts](../../frontend/src/content/load.test.ts) 中 `armorMilli` 断言为 `2000`。
- **`frontline_td:spire_hive`**（[structures.ts](../../frontend/src/content/frontline_td/structures.ts)）：`hp` 从 `3200` 调为 `2400`，刷兵周期曲线（`ramp`）调整为 `0s→12s`、`300s→9s`、`600s→7s`、`900s→6s`。
- **`frontline_td:sector_archipelago_04`**（[scenarios.ts](../../frontend/src/content/frontline_td/scenarios.ts)）：开局预置敌军从 `wasp 5 / beetle 3 / raider 10` 校准为 `wasp 3 / beetle 2 / raider 8`。

### 3. 八项合同 KPI 门槛与双语文案校准（`meta-packs.ts`、`foundry-and-contracts.ts`、locales）

| 合同与指标 ID | 指标 | 校准前 | 校准后 |
|---|---|---:|---:|
| `kpi.red_ridge.zero_blackout` | `max_power_out_ticks` | 200 | **500** |
| `kpi.red_ridge.supply_integrity` | `max_intercepted_cycles` | 3 | **12** |
| `kpi.recon.force_projection` | `min_peak_units` | 20 | **32** |
| `kpi.skywall.grid_stability` | `max_power_out_ticks` | 100 | **300** |
| `kpi.skywall.convoy_guard` | `max_intercepted_cycles` | 2 | **10** |
| `kpi.citadel.power_hold` | `max_power_out_ticks` | 150 | **400** |
| `kpi.star_belt.grid_lock` | `max_power_out_ticks` | 150 | **400** |
| `kpi.star_belt.supply_shield` | `max_intercepted_cycles` | 3 | **12** |

同步更新 [zh-CN.json](../../frontend/src/i18n/locales/zh-CN.json) 与 [en.json](../../frontend/src/i18n/locales/en.json) 对应 `hub.kpi.*.*.desc` 文案。

## 后果

- 正面：建立起从入门图到星环高脊的清晰策略梯度——基础 `economy` 机器人仍可稳定通关 `proto_01`（446s，KPI 4/4），而在 `canyon_02` 与 `citadel_03` 上仅靠基础策略无法取胜，必须依靠工程研发所解锁的高阶单位/防空体系方能正面破巢。
- 发现与限制：
  1. **单电厂速攻 vs 双电厂稳态权衡**：在 `eval/reports/balance-2026-12-05T08-52-21-761Z.json`（`combined_arms` 单电厂版）中，机器人于 `canyon_02`（952s）和 `citadel_03`（950s）取得 `2/2` 全胜，但因高阶工厂过载累积 `2980 / 4920` 实体 Tick 断电未达供电 KPI；补入第 2 座电厂后（`balance-2026-12-05T08-57-53-444Z.json`），30 分钟内两图转为无断电平局（材料先期分流延后了第 4 波反推窗口）。
  2. **`sector_archipelago_04` 作为战役第 3 扇区定位**：在无学院学说、无前序星区边界支援与无临时指令的“裸跑”评测条件下，所有 5 个机器人均在 30 分钟限制内保持不败（平局或败北），符合其跨海终局高难定位；后续玩家带齐前两关边界支援与学说进入实机对抗预期更为流畅。
  3. 性能保持稳定：四图单帧平均耗时约 `0.44–1.82 ms/tick`，`p95` 维持在 `0.68–3.47 ms/tick`，远低于 `50 ms`（20 TPS）预算。

## 证据

### 校准前后四扇区实测对照（`seeds=2`、单局上限 `30m = 36000 ticks`）

- 校准前基线（`seed=1`，30m 摸底）：
  - `sector_proto_01`：`economy` 胜（446s, KPI ok），`rush`/`turtle`/`balanced` 均败。
  - `sector_canyon_02`：4 基础机器人全败（634–1200s），`economy` `int=8/2` 超标，`rush` `pwrOut=673/100`。
  - `sector_citadel_03`：4 基础机器人全负或超限平局，`economy` `int=34`。
  - `sector_archipelago_04`：4 基础机器人均败或平局，`economy` `int=13/3`。
- 校准后实测（`balance-2026-12-05T08-52-21-761Z.json` 与 `balance-2026-12-05T08-57-53-444Z.json`）：
  - `sector_proto_01`：`economy` `2/2 胜`（446s, cap=2.0, pwrOut=0, int=22.0, peakU=51.0, KPI 4/4）；`turtle` `0/2 胜`（1230s, KPI 2/4）；`balanced` `0/2 胜`（420s, KPI 2/4）；`rush` `0/2 胜`（1551s）；`combined_arms`（双电厂）`0/2 胜`（1458s, peakU=25）。
  - `sector_canyon_02`：`rush`/`turtle`/`balanced` `0/2 胜`；`economy` `2 平`（1800s）；`combined_arms` 单电厂版 **`2/2 胜`**（952s, waves=4, cap=4.0, peakU=62.0, int=0, pwrOut=2980, KPI 2/4），双电厂版 `2 平`（1800s）。
  - `sector_citadel_03`：`rush`/`turtle` `0/2 胜`；`economy`/`balanced` `2 平`（1800s）；`combined_arms` 单电厂版 **`2/2 胜`**（950s, waves=4, cap=2.0, peakU=61.0, int=0, pwrOut=4920, KPI 2/4），双电厂版 `2 平`（1800s）。
  - `sector_archipelago_04`：`turtle`/`balanced` `0/2 胜`；`rush`/`economy`/`combined_arms` 均 `2 平`（1800s, `0.64–0.90 ms/tick`）。
- 相关验证：`npm run verify`（含 `eval/match-smoke.scenario.test.ts` 黄金哈希 `b332c75ab4a127e1`、`depcruise`、`knip`、`ratchet`、`check:docs`/`check:styles`）与 `npm run e2e` 均全部通过。
