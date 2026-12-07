# AGENTS.md — frontline_td 开发守则

适用于本仓库的所有贡献者：人和 AI agent。动手之前先读完本文件。

## 项目是什么
- NEKO 插件。插件系统只负责启动；游戏本体是 `frontend/` 下的网页游戏，构建产物在 `static/`，由 static 面板加载。
- Python（`__init__.py`）只是薄壳，不写游戏逻辑。
- 架构总览：[docs/design/architecture.md](docs/design/architecture.md)。现行规则与具体决策以 [docs/adr/](docs/adr/)（索引见 [docs/generated/adr-index.md](docs/generated/adr-index.md)）和各功能 `README.md` 为准；[docs/design/game_design.md](docs/design/game_design.md) 已降级为早期概念讨论归档（无直接约束力，[ADR 0064](docs/adr/0064-downgrade-game-design-doc-to-historical-draft.md)）。

## 动手前的阅读顺序
1. 本文件。
2. 要改的功能的 `frontend/src/features/<x>/README.md`。
3. `docs/generated/` 下的相关索引：`contracts.md`（模拟契约：系统、组件写者、事件 / 意图 / 命令、通道）、`exports.md`（各功能公共导出）先确认有没有现成的组件、事件、接口可以复用。
4. 需要理解"为什么"时，按 ADR 索引查对应的 ADR；引用决策前先看头部的「实现」行（已实现/部分/未实现，ADR 0044）。

## 协作与决策
- 项目负责人（`wislap`）决定：玩法与产品取舍（名称、品类、范围、做不做某个系统）、数值平衡、架构级改动（写 ADR）、里程碑验收。agent 在已有 ADR 和设计的范围内决定实现细节。
- 代码现状不等于产品决定：没实现不代表放弃（如 Rogue），数值没调可能是有意不调（architecture.md §13）。不要从代码推断负责人的意图，拿不准就问。
- `game_design.md` 是早期概念讨论归档，全文（含原标【已定】条目）不具直接约束力（[ADR 0064](docs/adr/0064-downgrade-game-design-doc-to-historical-draft.md)）：仅作背景脉络与选题池参考，未落地设想须经负责人重新拍板并写 ADR 后再做。
- 维护者主线会话（负责人 `wislap` 本人推进路线图里程碑、架构收口或本机多代理协作时；注意 clone 的 `origin` 远程地址含 `wislap` 不代表当前操作者身份）：需要负责人定的事给出选项、各自的代价和你的倾向，一次问完；负责人可以推迟决定，没定的事不要先做。有证据就可以反对负责人、外部评审和本仓库文档；同意也要基于核实，不附和。
- 外部贡献会话（对外起草公开 Issue / PR / 审计报告，或操作者非 `wislap` 且未获 Issue 拍板时，详见 [CONTRIBUTING.md](CONTRIBUTING.md)）：
  - **必选实证核查**：逐项核查源码、数学公式、既有协议/UI 与就地 `"Why Not"` 注释；遇到模糊许愿或维护者评审意见时，先客观讲清现状、约束、代价与未确认盲区（严格区分事实与猜测、实测复现与推测），辅助操作者本人拍板，不包办、不做传声筒。
  - **Issue 与收敛纪律**：在 `wislap` 于 Issue 拍板前只起草简短平实的讨论 Issue（保留原始痛点，不写定案规格/自封版本/审批勾选单）；评审迭代在原 Issue 跟进（不关旧重开），审计基于最新 `main` 与实机运行收敛于单帖（禁纯静态盲扫与批量拆单刷屏）。
  - **边界禁区**：除纯确定性小缺陷修复外，禁提前提纯提案文档 PR（含 `docs/adr/`、`docs/design/`）、跨文件顺手重构或换皮堆砌；禁未明因果 `--update` 刷绿哈希/基线；禁对外用内部祈使口吻；获准编写的 ADR 署名只填操作者本人 GitHub ID（禁代填 `wislap`）。
- 只做任务要求的改动，顺手发现的问题列出来汇报，不顺手改。新增模块、改模块边界或公共接口前，先简述方案。
- 每个里程碑做完停下评审，通过后再开始下一个。下一步候选见 [architecture.md §1.4](docs/design/architecture.md#14-下一步候选)，开工前确认优先级。
- 发起或处理代码评审与优化清单：须基于最新 `main` 与运行验证，禁止纯静态盲扫或脱离功能 `README.md` 与就地 `"Why Not"` 注释拿通用八股报错，也禁止未经源码或运行实证直接采信外部诊断；逐条核实并分成"已修 / 属实 / 不实 / 需负责人定"；"问题属实"不等于"值得改"，须评估复杂度与实质收益，统一原语与架构整洁优先于局部修补；属实修复配回归测试，黄金哈希变化说明原因，主线拍板结论沉淀为 ADR（如 0043、0045、0065）。
- 交付时如实报告跑了哪些检查、结果如何。Playwright `e2e/` 覆盖 7 个套件（冒烟、指挥中心/存档、系统菜单、HUD/模式/小地图/防重叠、3D↔2D 镜头过渡、指令路径点与 WebGPU/WebGL2 恢复）；仍待实机体验的人工验证项（Human Gate）统一见 [architecture.md §1.4](docs/design/architecture.md#14-下一步候选)，不写成"已验证"。交付前通读一遍自己的 diff。

## 分层与依赖（工具强制，见 ADR 0007、0063、0071、0078、0082）
- 模拟层（`core/`、`kernel/`、`features/*/sim/`、`features/*/rules/`）是无头游戏核心，只通过命令、快照、事件与外界交互（ADR 0004）；局外纯域 `src/meta/` 仅可被 `app/`、`meta/` 自身与 `eval/`（ADR 0078）引用（`not-to-meta`、`sim-worker-not-to-meta`、`content-index-not-to-meta` 强制隔离 `sim-worker` 与 `content/index.ts` 不接触局外数据，局外内容经 `content/meta.ts` 导出）。
- `features/*/render/`、`features/*/ui/`、`modes/*/ui/`、`client/`、`input/`、`render/`、`ui/`、`host/`、`i18n/`、`dev/` 等客户端层 **禁止 import 任何 `sim/`、`kernel/`、`runtime/`**；`ui/`、`features/*/ui/`、`modes/` 禁止依赖 `render/` 与 `features/*/render/`（`ui-not-to-render`）；`@pixiv/three-vrm*` 仅限 `render/hub/**` 直接引用（`vrm-only-in-render-hub`）。需要共享的纯规则放在 `features/*/rules/`。
- 跨功能引用及 `app/ -> features/*`（`app-features-public-only`）只能走公共入口（`sim/index.ts`、`rules/index.ts`、`render/index.ts(x)` [跨功能 `render/` 间仍互禁]、`ui/index.ts(x)`、`protocol.ts`、`content.ts`），禁止深入内部文件与循环依赖。只有 `app/` 可装配全部模块；`eval/`（`eval-src-public-only`）仅可引用 `core`/`kernel`/`content`/`protocol`/`meta` 的 `index.ts`、`content/meta.ts`、各功能 `sim/index.ts` / `rules/index.ts` / `protocol.ts` / `content.ts`、`modes/*/index.ts` 与 `app/resolve-setup.ts`（禁 `render/`、`ui/`）。
- 客户端壳层（`render/`、`ui/`、`client/`、`input/`、`dev/`、`host/`、`i18n/`）**禁止 import 任何 `features/*`**（含类型导入与测试）：场景层、HUD 面板、检视器主题、小地图贡献、画布意图处理器都由功能声明、`app/` 装配（ADR 0062、0063）。
- 玩法专属代码放在 `modes/<mode>/`，只有 `app/` 可以引用它。通用模块不感知玩法，禁止按玩法 ID 写特判（ADR 0019）。
- 违反依赖规则时修改设计，不要修改规则。规则本身的改动属于架构级改动，须经负责人拍板并写 ADR。

## 模拟层硬性规则（ADR 0006、0008）
以下前两条由 lint 强制，作用于纯度区：`core/`、`kernel/`、`content/`、`meta/`、`protocol/`、`features/*/sim/`、`features/*/rules/`、`features/*/content.ts`、`features/*/protocol.ts`、`modes/*/`（`ui/` 除外）。
- 禁止 `Math.random`、`Date`、`performance`、DOM 全局对象。随机数只用 `core` 提供的带种子 RNG 流。
- 禁止直接调用超越函数与幂算子（`Math.sin`、`cos`、`tan`、`atan2`、`exp`、`log`、`pow`、`hypot`、`cbrt` 及 `**` 运算符等），一律用 `core` 的确定性数学。
- 不依赖帧时间。每个 tick 推进固定的 50ms 模拟时间。
- 时间用整数 tick；资源、血量、伤害等数量用千分单位整数，舍入只用 `core` 的整数运算；只有几何量用浮点（ADR 0020）。
- 延迟效果走 kernel 调度队列，冷却用 `readyAtTick` 字段，不自写计时器（ADR 0021）。
- 组件视图在每次系统运行时从 kernel 获取，不跨 tick 保存（存储会扩容，ADR 0020）。
- 创建、删除实体和增删组件在 tick 末统一生效，新实体从下一个 tick 起才出现在查询里（ADR 0026）。
- 可开关的机制写成独立的组件 + 系统，由玩法决定注册，不在系统里按玩法写分支；通用规则对各阵营对称（ADR 0019）。
- 模拟层新增 RNG 流要在 `app/` 中登记用途（ADR 0023）；局外纯域（`src/meta/`）的确定性流（如 `meta.directives`）独立于模拟内核注册。
- 内容 ID 和所有注册表键用 `包ID:名字`；已发布的 ID 不改名。存档不写数字索引是目标而非现状（ADR 0022，实现：部分）：当前组件字段保存 u16 内容索引，存档与内容版本绑定。
- 跨 tick 只保存实体句柄（ID + 代数），使用前先校验有效性。
- 按 id 读组件数组前先 `ctx.has` 该组件（或用保证含有的查询）：id 会被回收，"id 有效"不等于"该 id 有此组件"（ADR 0040）。
- 属于某一方的状态（资源、解锁、迷雾、物流网）一律按阵营 ID 存储，不写全局"玩家状态"。AI 只能通过命令行动（ADR 0019）。
- 实现 `save`/`load` 的控制者不得把可变状态留在它们之外（ADR 0036）。AI 与系统代码请求单位移动时提交移动意图，不写 `MoveTarget`（ADR 0034）。
- 每个组件只有所属模块能写：模块安装时用 `claimWriter` 认领，写入时出示认领凭证。其他模块要改，就提交意图，由所属模块在结算阶段统一处理（ADR 0026）。组件随实体 spawn 挂上去但本模块不写字段时，用 `ownComponent` 声明归属（ADR 0047）。
- 跨功能的组件组合（如工地加战斗血量）经注入的部件工厂（`*Parts`）装配：工厂在 `app/` 接线，功能模块不直接生成对方的组件。
- 运行中的系统查询一律排除建造中的实体（`OPERATIONAL_EXCLUDE`）：工地、道路段不参与正常运作，需要工地的模块显式单独查询。
- 灰雾下的建造/路径校验（[ADR 0069](docs/adr/0069-construction-lifecycle-pause-plan-rebuild-and-capture.md)）：启用视野层时禁读未过滤全局 `TERRAIN_BLOCKED`，占位与排斥须经 `vision.memory` / 可见实体的观察者安全检查。
- 系统声明读取（`reads`）和发出（`emits`）的事件与意图；调度效果和命令处理函数声明 `emits`（`builder.effect`/`builder.command` 不接受 `reads`）。
- 命令处理函数先完成全部校验，再修改状态；被拒绝的命令不能只执行了一半（ADR 0027）。
- 事件只用来通知"已经发生"。需要拿到结果时，调用对方的公开查询函数。
- 系统按组件查询，禁止通过比较内容 ID 或"种类"字符串来写特判。
- 数据只放参数和组合，行为写在代码里。

## 客户端规则
- 逐 tick 的实体状态不进 React state，也不进 zustand。渲染在 `useFrame` 里直接读快照缓冲。
- 三态分离：`interactionStore`（一级模式 + 互斥二级工具）、`selectionStore`（仅己方可控句柄）、`inspectorStore`（`hovered`/`pinned`，地形格不可 Pin），跨局重置集中于 `client/session.ts`（[ADR 0048](docs/adr/0048-interaction-modes-and-inspector-contract.md)）。
- UI 快照订阅走 `useSnapshotValue`（基于 `SimClient.subscribe` 的事件驱动合并，selector 返回引用稳定切片，禁止面板自建 `setInterval`）；模拟暂停且无交互时 HUD 与小地图必须零轮询、零空转重绘；检查器读强类型 `*Inspection` 契约。
- UI 原语与离线 Token 统一收口在 `src/ui/kit/` 与 `src/ui/styles/`（[ADR 0049](docs/adr/0049-hud-design-system-and-layout.md)、[ADR 0063](docs/adr/0063-field-visual-pipeline-hud-and-camera-evolution.md)）；`render/` 与 `features/*/render/` 的命令式 Three.js 资源必须在卸载或替换时 `.dispose()`（[ADR 0050](docs/adr/0050-tactical-sandbox-rendering-and-gpu-lifecycle.md)、[ADR 0063](docs/adr/0063-field-visual-pipeline-hud-and-camera-evolution.md)）。
- 全图范围的地表信息层（迷雾、物流覆盖及同类态势层）一律走 `DataTexture` + 着色器 Uniform 内联合成，禁止为叠加层克隆第二份全图地形网格。
- 离屏辅助 WebGL（如建造栏 3D 缩略图）禁止在首屏启动时创建额外离屏 `WebGLRenderer`，须在首次进入对应模式时懒渲染为静态位图并立即 `.dispose()` + `forceContextLoss()`，经 `app/` 注入以维持 `ui ↛ render`（[ADR 0082](docs/adr/0082-webgpu-tsl-render-pipeline-and-tooling-guardrails.md) 登记特例）。
- 3D↔2D（`Tab`）过渡与镜头手感（[ADR 0063](docs/adr/0063-field-visual-pipeline-hud-and-camera-evolution.md)）：3D 平移在中远视距锁定基准高度水平滑翔，仅近距特写贴合平滑高程（缩放锚点须数学同构）；向 2D 过渡须压向深暗底（禁远景泛白与距离雾闪白），纯 3D 装饰层须随过渡进度提前压入地面、衰减动画后隐藏，禁止末帧硬切 `visible`；细碎散射物不开阴影，2D 视角关闭平行光阴影 Pass。
- 用户可见文本一律通过 i18next 的键获取，禁止写字面量。新增键时同时更新 `zh-CN` 和 `en`。
- 输入的流程是"按键或鼠标 → 意图 → 命令"，不要在组件里直接监听某个具体按键。
- 事件用各自的游标从 `sim-client` 的事件日志读取（`eventsSince`）；一份快照可能带多个 tick 的事件（ADR 0045）。
- 跨帧保存对模拟数据的引用时用稳定键（句柄、句柄对），不存会重排的下标（ADR 0045）。
- Active Pause 与 WebGPU/WebGL2 设备恢复（[ADR 0065](docs/adr/0065-third-review-remediation-and-agent-guardrails.md)、[ADR 0069](docs/adr/0069-construction-lifecycle-pause-plan-rebuild-and-capture.md)、[ADR 0079](docs/adr/0079-persistent-stage-deploy-portal-and-render-watchdog.md)、[ADR 0082](docs/adr/0082-webgpu-tsl-render-pipeline-and-tooling-guardrails.md)）：模拟暂停时 `PersistentStage` `frameloop` 保持 `"always"` 以维持镜头阻尼、Dolly-Zoom 与放置幽灵实时响应（禁切 `"demand"`）；暂停草案留在 `usePausePlanStore`，恢复前按 `Cancel -> Place -> Activate -> Deactivate` 确定性冲刷；仅在 `document.hidden` 或设备/上下文丢失时切为 `"never"`，经不可关闭顶层 `'context-lost'` 叠加层暂停并保留底层 `end-screen`/`hub-directive-offer`，恢复时清状态并从 live worker 重挂 `<Canvas>`。
- 纯 Node UI 测试纪律（[ADR 0065](docs/adr/0065-third-review-remediation-and-agent-guardrails.md)）：单元与场景测试运行于纯 Node（不引入 `jsdom`/`happy-dom`）；状态订阅/控制器抽离为纯 `.ts` 辅助直接单测，静态渲染用 `renderToStaticMarkup`，真实 DOM/WebGPU/WebGL2 交由 `e2e/`，严禁 `vi.mock('react')` 手写 Hook 替身（`ratchet` `viMockReact: 0` 守门）。
- 系统菜单与叠加层栈（[ADR 0070](docs/adr/0070-system-pause-menu-overlay-stack-and-preferences.md)、[ADR 0080](docs/adr/0080-orbital-bridge-vrm-glb-and-war-table-hologram.md)）：模态弹窗（系统菜单、`EndScreen`、`context-lost`、Hub 存档/邮件/强制指令/衣柜）统一由 `useOverlayStore` + `installOverlayPauseBridge` 托管 `Esc` 分层回退、`hasInputBlocker()` 战场屏蔽与暂停归属恢复；改键走单一真源 `input/keymap.ts` + `useKeybindingStore`。
- 三层常驻舞台、指挥中心与存档（[ADR 0071](docs/adr/0071-meta-foundation-hub-lifecycle-and-local-saves.md)、[ADR 0079](docs/adr/0079-persistent-stage-deploy-portal-and-render-watchdog.md)、[ADR 0080](docs/adr/0080-orbital-bridge-vrm-glb-and-war-table-hologram.md)）：顶层常驻单 `<Canvas>`（`PersistentStage`）承载 `title ↔ hub ↔ match`；`useHubStageStore` 为唯一屏幕/转场真源、`useWarTableStore.selectedPlanetId` 为唯一选中星区真源（60Hz 轨道物理走非响应式 `warTableOrbitState`）；`deploy-dive` 暂停启动 Worker 并在着陆受控恢复，退回 Hub 在 `exit-rise` 后停 Worker 并卸载 `BattleSceneContent`（部署/重开须**先 `pauseBridge.onRestart()` 后 `resetClientState()`**）；存档走异步 `SaveStorage`（`host/storage.ts`），本地 VRM 走 `host/vrm-storage.ts`（GLB 校验，默认内置 `'sister'`）。

## 加东西之前
- 先查索引，找已有实现。有就复用或扩展，不要复制一份再改。
- 坚持单一事实来源与正交原语：优先组合既有组件、修正值与意图管线（如以货槽组件有无表达能力边界），禁止为局部症状在内容 schema、协议或存档中堆砌冗余布尔开关、跨拍时间戳或多重拼凑阈值。
- 第三处出现相似逻辑时，先合并成共享实现，再继续改动。
- 替换旧实现时直接删掉旧的，不要留下 `_v2`、`_old` 这类并存副本，也不要用开关长期保留多套实现。
- 新增依赖前先说明理由。版本用精确版本号，并且优先选发布满 7 天的版本。
- 改动范围对照 [architecture.md §7.4](docs/design/architecture.md#74-典型改动的预期影响范围) 的"典型改动的预期影响范围"。明显超出预期范围时，先停下来说明原因。

## 禁止事项
- 不要留死代码、被注释掉的代码、未使用的导入、临时调试输出、没有意义的 TODO。
- 不要手改 `docs/generated/` 和 `static/`，它们由脚本生成。
- 不要为了让检查通过去放宽棘轮基线（`frontend/ratchet.json`）。确实需要放宽时，在 PR 里写明理由。超长文件：>800 行计入棘轮、(600, 800] 仅警告（覆盖 `.ts/.tsx` 与 `*.module.css`，[ADR 0082](docs/adr/0082-webgpu-tsl-render-pipeline-and-tooling-guardrails.md)）；`*.test.ts(x)`、`test-world.ts`、`src/kernel/testing/` 豁免。
- 不要在白名单以外的位置新建 `.md` 文件。施工计划、调研记录写在 `.plans/`（已被 gitignore），做完即删。删除前把有长期价值的结论提炼到 ADR 或设计文档。
- 文档抽象层级（ADR 0061）：ADR 记决策不记调参，调整已有参数不新写 ADR（原因写进提交信息）；功能 README 只写职责与可核对的不变量（≤80 行、单行 ≤200 字符），`architecture.md` 只写总览；调参常数在代码里集中命名，不写裸数字。人工验收项写进 architecture.md §1.4。
- 不要修改已有 ADR 的正文。决策被推翻时，新写一篇 ADR 来取代它。头部元数据（状态、部分取代、实现）可以更新；落地了某篇 ADR 的未实现部分时，更新它的「实现」行（ADR 0044）。
- 不要修改 `.github/workflows/verify.yml` 和 `release.yml`。它们是插件市场托管的模板。
- 不要在运行时下载或执行代码（`eval`、`new Function`、远程 URL 的动态 `import()`）。只有 `host/` 可以访问网络及 `localStorage` / `sessionStorage`（ADR 0023、0071，lint 强制）。
- 不要用实体数量上限之类的"保险丝"掩盖性能问题，从根源优化。不要把性能阈值或平衡关系写成代码测试，它们属于 `frontend/eval/`（ADR 0024）。

## 语言
- 文档正文用中文。代码标识符、代码注释、提交信息用英文。

## 验证（阶段收口 / 推送与合并前必须通过）
在 `frontend/` 目录下：
```bash
npm ci
npm run verify   # = verify:static / test / verify:build 三路并发执行（阶段收口/推送前跑全量；包体积预警线 6 MiB）
npm run e2e      # 浏览器端到端 7 套件（冒烟 / Hub 存档 / 系统菜单 / HUD 模式小地图 / 镜头过渡 / 指令路径点 / WebGPU+WebGL2 恢复，首次需 npx playwright install chromium）；不进 verify
```
- **日常按轮次小步本地 commit**：先跑分段快检查 `npm run verify:fast`（`typecheck + lint + test:unit` 并发）或 `npx vitest --changed` 与改动文件 format 校验；`static/` 构建产物不必每轮重复重建提交，可在阶段收口或推送前统一跑完整 `npm run gen:index` + `npm run verify` + `npm run e2e`，再单独落一笔 `chore(build): rebuild static`。
- **启动/转场性能归因**：跑 `npm run perf:probe`（基于已构建 `static/`，在 Windows 默认同时采样 Chromium 回退与 Edge 原生 WebGPU 里程碑耗时、长帧及 `linkProgram` 计数），先拿到实测归因表再定位热点。
- 视觉对比（本地 gitignore 基线 `frontend/.shots/base`，首次在干净 `main` 跑 `npm run shots -- base` 建立）：纯重构/优化须经 `npm run shots -- <label>` + `npm run shots:diff -- <label> base` 证明 `0%` 像素差异；修复视觉缺陷或收敛统一原语允许改变画面，须先对齐方案或实机确认，落地后同步重录 `base`（统一原语优先于为凑 `0%` 保留多套实现）。基线在同 GPU 同后端下对比，跨 GPU、跨 WebGPU/`?renderer=webgl` 或 SwiftShader（`FTD_GL=software`）的 diff 无意义。
- 测试分两层：全对局/耗时 >~3 s 的测试命名 `*.scenario.test.ts`（`npm run test:scenario`），其余为 unit。
- 本地 lint/format/typecheck 有缓存（`node_modules/.cache/`）；缓存不追踪跨文件类型变化，`rm -rf node_modules/.cache` 可复位，存疑以冷跑/CI 为准。
- Windows 下运行 Vitest 必须保持大写盘符工作目录（如 PowerShell `Set-Location "D:\..."`）；`cmd /c cd /d d:\...` 的小写盘符会导致 Vitest 模块与 runner 路径匹配失败。
- Playwright 本地默认 4 并发共享真 GPU（`playwright.config.ts`），高负载偶发抢占帧率时可传 `npx playwright test --workers=1` 或 `--workers=2`；CI 无 GPU 走 SwiftShader 软件光栅（慢 4–6 倍），含读像素/截图的单个 `e2e` 用例须控制采样帧数并压在 `<35 s` 内。更新 `eval/baselines/` 必须在空载 CPU 下单进程串行运行。
- 黄金哈希（kernel determinism、`eval/match-smoke.scenario.test.ts`）允许随规则变化更新：常量在同一次提交里改，提交信息写明原因。
- `npm run build` 会更新 `static/`，`npm run gen:index` 会更新 `docs/generated/`；`docs/generated/` 随文档/导出改动同步更新，`static/` 于阶段收口或推送前重建并随 `chore(build)` 提交。

Python 薄壳与 Blender 脚本在 N.E.K.O 仓库根目录下检查（对齐托管 `verify.yml`）：
```bash
uv run ruff check --ignore-noqa --isolated --no-respect-gitignore --target-version py311 --line-length 120 --select E4,E7,E9,F,I --exclude vendor --exclude node_modules "plugin/plugins/frontline_td"
uv run neko-plugin check frontline_td
```

## Git
- 本目录是一个独立的嵌套 git 仓库，提交和推送都在 `plugin/plugins/frontline_td/` 下进行，不要提交到外层的 N.E.K.O 仓库。
- **建议每完成一轮改动即做一次本地 commit**：每个独立逻辑闭环（如一类缺陷修复、一轮性能/视觉调优、一次工具链或文档改动）结束后及时提交，避免多轮不同性质的改动混堆在脏工作区导致审阅困难与丧失 `git bisect` 能力。
- **本地 commit 可按轮次自主推进，`git push`（及建 PR / 合入主干）前必须先通知并获得负责人确认**，严禁未经通知推送远端。
