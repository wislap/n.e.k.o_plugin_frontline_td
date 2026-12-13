## 改动说明

<!-- 简述这个 PR 做了什么、为什么（请由提交者本人用平实语言说明核心取舍）。 -->

## 关联 Issue 与前置对齐

<!-- 详见 CONTRIBUTING.md：除附带复现与回归测试的纯确定性小缺陷修复 / 文档笔误外，玩法、数值、内容、UI、重构及架构改动均须先在 Issue 与维护者对齐方向；达成共识前请勿提交代码或纯提案文档（docs/adr/、docs/design/）PR。 -->

- [ ] 本 PR 为纯确定性缺陷修复或事实性笔误修正（无需前置 Issue）
- 关联的已对齐 Issue（非上述两类必填）：

## 影响范围

- 涉及的功能 / 层：<!-- 例：features/logistics/sim、kernel、ui -->

## 架构级改动

- [ ] 本 PR **未**改动公共接口 / kernel / protocol / 依赖规则
- 若有改动（未勾选），须先在关联 Issue 获维护者拍板，再在此说明并链接对应 ADR（`决策者` 填本人真实 GitHub ID）：

## 复用

- 复用了哪些已有抽象：
- 为什么没有复用（若新增了近似实现）：

## 需要沉淀的决定

- [ ] 无
- [ ] 已写 ADR（仅限 Issue 已拍板的架构级改动）：
- [ ] 已更新现行规约（`docs/specs/`）/ 设计文档 / 功能 README：
- [ ] 落地了某篇 ADR 的未实现部分时，已更新它的「实现」行

## 依赖

- [ ] 未新增依赖
- 新增依赖及理由（精确版本、发布时间满 7 天）：

## 棘轮

- [ ] 未放宽 `frontend/ratchet.json` 基线
- 若放宽，理由：

## 检查单

- [ ] `npm run verify` 已通过
- [ ] `npm run e2e` 已通过
- [ ] 改动涉及 Python 薄壳或插件清单（`__init__.py` / `plugin.toml` / `pyproject.toml` / `tests/`）时，已运行 `uvx ruff==0.12.4 check --ignore-noqa --config ruff.toml .`、`pytest` 与 `uv run neko-plugin check frontline_td`
- [ ] 若黄金哈希或视觉/性能基线发生变动，已在上方说明具体因果（未在不明原因时直接 `--update` 刷绿）
- [ ] 改动涉及渲染 / 着色器 / 镜头 / 场景视觉时，已按 README「视觉与性能验证」选取相关预设，用相同参数采集并读图或实机核对
- [ ] 触及渲染或加载路径时，已运行 `npm run perf:probe` 并汇报设备、后端、冷启、出击与 Hub/Battle 稳态帧率
- [ ] `static/` 与 `docs/generated/` 的生成变更已一并提交
- [ ] i18n 键 zh-CN 与 en 齐全，JSX 中无字面量
- [ ] 改动涉及性能热点（模拟系统、物流、寻路）时，已运行 `npm run eval:perf` 并对比 `eval/baselines/`（集群运动 / 小队改动另跑 `npm run eval:locomotion`；渲染耗时用 `DebugPanel` 实时遥测）
