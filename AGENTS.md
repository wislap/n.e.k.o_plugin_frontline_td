# AGENTS.md — frontline_td 开发守则

适用于本仓库的所有贡献者：人和 AI agent。动手之前先读完本文件。

## 项目是什么
- NEKO 插件。插件系统只负责启动；游戏本体是 `frontend/` 下的网页游戏，构建产物在 `static/`，由 static 面板加载。
- Python（`__init__.py`）只是薄壳，不写游戏逻辑。
- 架构总览：[docs/design/architecture.md](docs/design/architecture.md)。
- 现行规约：`docs/specs/`（[寻路与运动](docs/specs/locomotion.md)、[客户端与 HUD](docs/specs/client-hud-input.md)、[舞台与渲染](docs/specs/stage-and-render.md)、
  [音频管线](docs/specs/audio.md)、[局外与存档](docs/specs/meta-and-saves.md)）和各功能 `README.md`。
- 架构决策：[docs/adr/](docs/adr/)（索引见 [adr-index.md](docs/generated/adr-index.md)）；`game_design.md` 仅作早期概念归档，无直接约束力（[ADR 0064](docs/adr/0064-downgrade-game-design-doc-to-historical-draft.md)）。

## 动手前的阅读顺序
可在 `frontend/` 用 [本地上下文检索](README.md#本地上下文检索) 合并查询，如 `npm run --silent context -- movement --brief`。候选路径和专项验证建议需结合源码核对。

1. 读完本文件，按下表选入口。首次检索将规约相关小节、源码入口和对应验证说明合并查询，独立的读取尽量一次完成。工具链从 README 查起。
2. 按符号查 [公共导出](docs/generated/exports.md)，模拟组件写者、事件与通道查 [模拟契约](docs/generated/contracts.md)。内部实现直接查源码。
3. 从规约链接和标识符定位实现，按行核对关键函数、调用方与测试。跨目录探索用 `rg -l` 选文件，避免展开全目录关键词匹配或整份索引。说明定位时先给负责目标行为的实现，再列上游入口。
4. 追溯理由才查 [ADR 索引](docs/generated/adr-index.md)，注意「状态」与「实现」。归档记录用于追溯，现行规则见 Spec 与功能 README。

除工具、CI 外，以下源码路径相对 `frontend/src/`。提出验证建议时列明相关专项检查，保留渲染与加载的实机验收要求。收口要求见[验证与 Git](#验证与-git)。

| 任务 | 规约与源码起点 | 专项验证 |
|---|---|---|
| 模拟、内容 | `features/<领域>/README.md` → `rules/`、`sim/` | 单元与场景测试 |
| 地形、寻路、集群 | 寻路与运动 §1–3 → `features/terrain/rules/`（通行与走廊）、`features/pathing/`、`features/movement/` | 通行测试、`eval:locomotion` |
| 舞台、加载、转场 | 舞台与渲染 §1 → `render/PersistentStage.tsx`、`app/useMatchLifecycle.ts` | 部署与恢复 E2E、`perf:probe` |
| 光照、材质、资源 | 舞台与渲染 §3–4 → `render/theme/`、对应功能的 `render/` | 对应视角截图、`perf:probe` |
| HUD、输入 | 客户端与 HUD §1–4 → `ui/styles/`、`ui/kit/`、`input/` | 样式检查、对应交互 E2E |
| 音频、混音 | 音频管线 §1–4 → `audio/`、`client/audio-contributions.ts`、各功能 `ui/audio.ts`、`app/audio-runtime.ts` | 音频单测、设置面板 E2E |
| 局外、存档 | 局外与存档 §1–3 → 持久化 `host/storage.ts`、调度 `app/hub-save-controller.ts`、纯规则 `meta/` | 存储、控制器与 Hub 测试 |
| 工具、CI | [前端开发](README.md#前端开发) → `frontend/tooling/`、`frontend/package.json`、工作流 | 工具单测、对应命令 |

## 协作与决策
- 项目负责人（`wislap`）决定：玩法与产品取舍、数值平衡、架构级改动。agent 在已有规约与设计的范围内决定实现细节。
- 代码现状不等于产品决定：没实现不代表放弃，数值没调可能是有意不调。不要从代码推断负责人意图，拿不准就问。
- 下一步候选见 [architecture.md §1.4](docs/design/architecture.md#14-下一步候选)，开工前确认优先级。
- 维护者主线会话：需要拍板的事给出选项、各自代价和你的倾向，一次问完。有证据可以反对负责人、外部评审和文档；同意也要基于核实，不附和。
- 外部贡献会话（详见 [CONTRIBUTING.md](CONTRIBUTING.md)）：动手或讨论前必做源码/实机核查；重大改动先开轻量 Issue 对齐，禁提前提纯提案文档 PR 或在未拍板文稿代填 `wislap`。
- 只做任务要求的改动，顺手发现的问题列出来汇报，不顺手改。新增模块、改模块边界或公共接口前，先简述方案。
- 开发节奏：**自动门禁全绿 + 随手玩一遍正常即合**，不维持形式化签字验收清单；以后玩出问题再针对性修复。
- 评审与优化核实：须基于最新 `main` 与运行验证，逐条核实为“已修 / 属实 / 不实 / 需负责人定”；问题属实不等于值得改，优先统一原语与架构整洁。
- 交付前通读一遍自己的 diff，并如实报告跑了哪些检查及真实结果。

## 分层与依赖（`dependency-cruiser` 强制，见 ADR 0007、0062、0082、0085）
- 模拟层（`core/`、`kernel/`、`features/*/sim/`、`features/*/rules/`）是无头核心，只通过命令、快照、事件与外界交互。
- `src/meta/` 仅可被 `app/`、`meta/` 自身与 `eval/` 引用；`sim-worker` 与 `content/index.ts` 禁止传递触达局外数据，局外内容经 `content/meta.ts` 导出。
- 客户端层（`features/*/render`、`features/*/ui`、`modes/*/ui`、`audio/`、`client/`、`input/`、`render/`、`ui/`、`host/`、`i18n/`、`dev/`）**禁止 import 任何 `sim/`、`kernel/`、`runtime/`**。
- 共享纯规则下沉到 `features/*/rules/`；`ui/` 与 `render/`（含 `features/*/{ui,render}`）双向互禁依赖；`@pixiv/three-vrm*` 仅限 `render/hub/**`；`src/audio/` 仅允许 `audio/`、`app/`、`client/`、`ui/` 经 `index.ts` 导入。
- 跨功能引用及 `app/ -> features/*` 只能走公共入口（`sim/index.ts`、`rules/index.ts`、`render/index.ts(x)`、`ui/index.ts(x)`、`protocol.ts`、`content.ts`），禁止循环依赖。
- 客户端壳层（`audio/`、`render/`、`ui/`、`client/`、`input/`、`dev/`、`host/`、`i18n/`）**禁止 import 任何 `features/*`**（含类型导入与测试），各功能由 `app/` 装配。
- 玩法专属代码放在 `modes/<mode>/`，只有 `app/` 可以引用它；通用模块禁止按玩法 ID 写特判（ADR 0019）。
- 违反依赖规则时修改设计，不要修改规则。

## 模拟层硬性规则（ADR 0006、0008）
纯度区（`core/`、`kernel/`、`content/`、`meta/`、`protocol/`、`features/*/sim/`、`features/*/rules/`、`modes/*/` 除 `ui/` 外）受 lint 强制约束：
- 禁止 `Math.random`、`Date`、`performance`、DOM 全局；随机数只用 `core` 的带种子 RNG 流（新增流在 `app/` 登记；`meta` 独立）。
- 禁止直接调用超越函数与 `**` 幂算子，一律用 `core` 的确定性数学。
- 固定 50ms/tick；时间用整数 tick，资源/血量/伤害用千分单位整数，只有几何量用浮点（ADR 0020）。
- 延迟效果走 kernel 调度队列，冷却用 `readyAtTick`；视图每次从 kernel 获取，不跨 tick 保存。
- 实体增删与组件变更在 tick 末统一生效；跨 tick 只存带代数的句柄，读组件前先 `ctx.has`（ADR 0040）。
- 可开关机制写成独立组件 + 系统；阵营状态按 `FactionId` 存储，AI 只能通过命令行动（ADR 0019）。
- 每个组件由所属模块 `claimWriter`（或 `ownComponent`）声明归属，跨模块修改提交意图，跨功能组合走注入工厂 `*Parts`。
- 运行态查询一律排除建造中实体（`OPERATIONAL_EXCLUDE`）；灰雾下建造/路径校验须走观察者安全检查（ADR 0069）。
- 系统与命令按规范声明 `reads`/`emits`；命令先完成全部校验再修改状态；事件只通知已发生，查状态走对方公开查询函数。
- 禁止在系统里比较内容 ID 或种类字符串写特判；数据只放参数与组合，行为写在代码里。

## 客户端与渲染规则（细则见 `docs/specs/`）
- 逐 tick 实体状态不进 React/Zustand；UI 走事件驱动 `useSnapshotValue`（暂停零轮询），深查走 `*Inspection` 契约。
- 客户端三态分离（`interactionStore`/`selectionStore`/`inspectorStore`）并在 `client/session.ts` 集中重置；详见 [client-hud-input.md](docs/specs/client-hud-input.md)。
- UI 原语收口在 `src/ui/kit/` 与 `src/ui/styles/`；用户可见文本一律走 `i18next`（`zh-CN` 与 `en` 同步）。
- 输入经单一真源 `input/keymap.ts` → 意图 → 命令；叠加层栈与改键细则见 [client-hud-input.md](docs/specs/client-hud-input.md)。
- `PersistentStage` 三层常驻单 `<Canvas>`、Active Pause、WebGPU/TSL 管线与 `.dispose()` 规则详见 [stage-and-render.md](docs/specs/stage-and-render.md)。
- 局外纯域、研发所/学院双货币与异步多槽存档契约详见 [meta-and-saves.md](docs/specs/meta-and-saves.md)。
- 单元测试运行于纯 Node（禁引 `jsdom`/`happy-dom`，严禁 `vi.mock('react')`），真实交互交由 `e2e/` 7 套件。

## 加东西之前 & 事后蒸馏
- 按上表定位后优先复用既有正交原语（组件、修正值管线、意图），禁止堆砌冗余开关或跨拍补丁。
- 第三处出现相似逻辑时先合并共享；替换旧实现直接删掉旧的，不留 `_v2`、`_old` 或并存开关。
- **禁止避线机械切片**：遇到复杂或超长模块时，先排查抽象错层与探索期残留并做**事后蒸馏**（保留现行效果重写更简实现），禁止劈成互相暴露大量符号的 `*-draw` / `*-fx` / `*-helpers` 碎片。
- 新增依赖前先说明理由，使用精确版本号且优先选发布满 7 天的版本。
- 改动范围明显超出 [architecture.md §7.4](docs/design/architecture.md#74-典型改动的预期影响范围) 时先停下说明。

## 禁止事项
- 不要留死代码、注释掉的代码、未使用导入、临时调试输出或无意义 TODO。
- 不要手改 `docs/generated/` 和 `static/`，它们由脚本生成。
- 不要为过检查放宽 `ratchet.json` 基线。800 行 `longFiles` 红线是架构复盘信号（详见 `ratchet.ts` 诊断引导）；确实天然冗长的单文件资产应在 `ratchet.ts` `LONG_FILE_EXEMPTIONS` 登记带 `Why` 理由的具名豁免，**不要靠机械切片绕过**。
- 不要在白名单外新建 `.md` 文件（临时草稿放 `.plans/`，用完即删）。
- **收紧 ADR 准入**：常规迭代、评审修复、调参、勘误不再写 ADR（直接改代码注释或就地覆盖 `docs/specs/` / 功能 `README.md`）；仅核心选型、依赖规则或 `kernel`/`protocol` 契约变动才立 ADR。已入库 ADR 不改正文，累计 `部分取代` >3 条应整篇取代或沉淀进 Spec。
- **Spec 抽象粒度**：`docs/specs/*.md` 只规定架构契约、状态归属、频域分层与生命周期不变量，禁止抄录色值、光强、贴图尺寸等视觉调参字面量。易误用的例外与跨模块责任保留在规约，调参和实现细节链接到源码，操作命令维护在 README。
- 不要修改托管模板 `.github/workflows/verify.yml` 与 `release.yml`（需升级走 `neko-plugin setup-repo --upgrade-github-actions`）。
- 不要在运行时下载或执行代码（`eval`、`new Function`、远程动态 `import()`）；仅 `host/` 可访问网络及 `localStorage` / `sessionStorage` / `indexedDB`。
- 不要用实体上限“保险丝”掩盖性能问题；性能与平衡不写成代码测试，统一放 `frontend/eval/`。

## 语言
- 文档正文用中文；代码标识符、代码注释、提交信息用英文。

## 验证与 Git
在 `frontend/` 目录下（Windows 下跑 Vitest 必须保持大写盘符 `D:\...`）：
```bash
npm ci
npm run verify   # = verify:static / test / verify:build 三路并发（阶段收口/推送前必跑）
npm run e2e      # Playwright 浏览器端到端 7 套件（不进 verify）
```
- 日常小步本地 commit 跑分段快检查（`npm run verify:fast` / `verify:static`）。
- **中间本地 commit 严禁提交 `static/`**（拒绝刷 `build(static)` 噪音提交）；`docs/generated/` 随公共导出更新，`static/` 仅在阶段收口或 `git push` / 提 PR 前运行 `npm run verify`（或 `npm run build`）统一重建提交一次。
- 视觉改动按[视觉与性能验证](README.md#视觉与性能验证)读图或实机确认外观高度相似、无 UI / 渲染 Bug、主流核显流畅。触及渲染或加载路径须跑 `npm run perf:probe` 并汇报冷启、出击、Hub/Battle 稳态帧率。
- 缓存位于 `node_modules/.cache/`，存疑时可删除后冷跑验证；黄金哈希允许随规则调整更新并写明原因。
- Python 与插件侧在插件根目录运行 `uvx ruff==0.12.4 check --ignore-noqa --config ruff.toml .` 与 `pytest`，在 N.E.K.O 根目录运行 `uv run neko-plugin check frontline_td`。
- 本目录为独立嵌套 git 仓库，**本地 commit 可按轮次推进，`git push` 及建 PR / 合入主干前必须先通知负责人确认**。
