# frontline_td

星际开荒塔防原型：建立补给网、修筑防线、指挥机器人小队推进前线，最终攻破敌方要塞。

NEKO 插件。游戏本体是 `frontend/` 下的网页游戏，构建产物在 `static/`，由插件的 static 面板加载；Python 侧只是声明面板的薄壳。

## 状态

原型开发中（里程碑 M5 玩法底座已完成，并已落地 F1–F5 战术 HUD、R1/R2 3D 轨道镜头、P1–P5 Eikonal/孔径运动、空地双域与高地战斗、设施授予光环、双货币研发所/指挥学院与四战区合同 KPI、低轨 3D 指挥舰桥与 VRM/全息战术沙盘、三层常驻单 `<Canvas>` 舞台、WebGPU/TSL 统一 HDR 工业渲染及物理大气/地质界外区，以及零依赖程序化 Web Audio 离线预烘焙音效管线，见 `ADR 0062`–`0085` 与 `docs/specs/`）。玩法与架构还会频繁变化，公开接口未冻结。

## 操作

- **指挥中心（Hub）**：启动进入 3D 低轨指挥舰桥，可漫游或聚焦全息战术沙盘切换四张战区（`proto_01` / `canyon_02` / `citadel_03` / `archipelago_04`）与单/多星区合同、在工程研发所解锁建筑、在指挥学院装配学说、在换装台切换内置/本地 VRM 指挥官、管理多槽本地存档与自动备份、阅读审计邮件并经全息传送门部署出征；战后结算并按需三选一领取战役指令。
- **视角**：`WASD`/方向键沿当前朝向平移；`Q`/`E` 旋转；中键拖拽或 `Alt`+左键拖拽环绕观察；`Shift`+中键拖拽或 `Shift+Alt`+左键拖拽抓地移动；滚轮缩放；`N`/`Home` 或指北针回正北。
- **模式**：`F1` 指挥 / `F2` 建造 / `F3` 物流；`Tab` 切换 3D/2D 视角（进建造、物流默认自动 2D，可在右侧工具栏「视角锁定」关掉）。
- **指挥与小队**：左键点选/框选己方单位（`Shift`+左键/框选加选或反选），右键下令推进、`Ctrl`+右键驻守、`Shift`+右键追加路径点；`Ctrl`+`1–9` 编队、`1–9` 选队（双击居中镜头，仅 `F1`）；悬停或左键固定后右下检视面板显示详情。
- **建造与暂停规划**：`F2` 下在底部建造台按分类选建筑或直接按 `1–9` 快选当前分类第 1–9 项（左下同步显示属性预览），左键放置、`Shift`+左键链式排队；暂停态下的放置/调整会暂存为可悬停固定检视、原地切换休眠/即建并 `Ctrl+Z` 撤销的规划草稿；`G` 激活蓝图、`C`/`Delete` 拆除（运转建筑需二次确认，未选中时进入拆除工具）；右键或 `Esc` 退出工具。
- **物流与道路**：`F3` 下 `R` 进道路工具，点击路段延伸、`Shift`+点击切换、`Enter` 或再点确认；右上资源面板看存量、收支速率并切优先级；`L` 随时开关物流覆盖层（`F3` 与放置预览时常开）。
- **系统与辅助**：`Space` 暂停，`-`/`=` 变速；小地图（左上）左键点/拖跳转、滚轮缩放，`F1` 下右键推进 / `Ctrl`+右键驻守；`K`/`?` 开关左中快捷键栏（默认收起）；`` ` `` 开关左上调试面板；`Esc` 逐级退回并在顶层打开系统暂停菜单（支持语言/显示、画质、音频与三槽位可改键，以及重开或退回指挥中心）。

## 文档入口

- [CONTRIBUTING.md](CONTRIBUTING.md) — 参与反馈、Issue 讨论与 PR 贡献指南（外部参与请先读）
- [AGENTS.md](AGENTS.md) — 开发守则，动手前必读（`CLAUDE.md` 等只有一行指向它）
- `docs/specs/` — 现行跨模块规约（[寻路与运动](docs/specs/locomotion.md) · [客户端与 HUD](docs/specs/client-hud-input.md) · [舞台与渲染](docs/specs/stage-and-render.md) · [音频管线](docs/specs/audio.md) · [局外与存档](docs/specs/meta-and-saves.md)）
- [docs/design/architecture.md](docs/design/architecture.md) — 架构总览
- [docs/design/game_design.md](docs/design/game_design.md) — 早期玩法概念讨论归档（背景参考与选题池，不具直接约束力；现行规则以现行规约与 ADR 为准）
- [docs/adr/](docs/adr/) — 架构决策记录，索引见 [docs/generated/adr-index.md](docs/generated/adr-index.md)

## 前端开发

需要 Node 24（见 `frontend/.nvmrc`），包管理器为 npm，版本全部精确锁定。

```bash
cd frontend
npm ci            # 安装依赖
npm run dev         # 浏览器热更新开发
npm run verify:fast # 日常小步 commit 快检查（并发 typecheck / lint / test:unit）
npm run verify      # 阶段收口 / 推送前必须通过（run-parallel.ts 并行）：verify:static（类型 / lint / 格式 / 依赖规则 / knip / 索引 / 文档 / 样式 / 棘轮）、test、verify:build（构建 / 包体积，16 MiB 预警 / 32 MiB 硬限）
npm run shots -- base --preset all       # 14 个预设，默认等待 60 帧
npm run shots -- candidate --preset all  # 在改动后使用相同参数采集
npm run shots:diff -- base candidate     # 默认报告像素差异，纯搬迁可加 --strict
npm run perf:probe  # 默认临时构建，采集原生 WebGPU（Chromium/Edge，可 --backends=webgl 测 WebGL2）启动/部署里程碑、长帧与管线/Shader 归因
npm run e2e       # Playwright 浏览器端到端 7 套件：冒烟 / 指挥中心与存档 / 系统菜单与改键 / HUD·模式·小地图·防重叠 / 3D↔2D 镜头过渡 / 指令路径点 / WebGPU+WebGL2 恢复（首次需 npx playwright install chromium）
npm run build     # 构建到 ../static/
```

### 本地上下文检索

在 `frontend/` 下运行，输出路径相对插件根目录。优先用已知领域、文件或符号缩小范围。只有需求描述时可用 `task` 查候选入口。

```bash
npm run --silent context -- movement --brief
npm run --silent context -- task "画质偏好如何保存"
npm run --silent context -- file src/render/PersistentStage.tsx
npm run --silent context -- symbol computeApertureProfile --precise
npm run --silent context -- diff
```

- 领域可用功能目录名、`src/` 下一级目录名或 `render`、`hud`、`audio`、`saves`、`locomotion`、`tooling`。`file` 接受相对插件或前端目录的路径。
- 每次读取工作区前端源码、测试、工具和现行文档。`task` 按连续汉字对、英文词和文档链接排序，建议核对源码行号及测试。`symbol` 默认查文本，支持 CSS 变量。生成索引可能落后于本地改动。
- `symbol --precise` 从识别到的声明候选出发，按两个 TypeScript 工程查引用，可跟踪导出别名。同名声明合并展示，动态调用和未识别的声明仍需手查。
- `diff` 按相对 HEAD 的工作区路径和未跟踪文件推荐检查，包含删除路径，不运行测试。默认、`--brief`、`--deep` 的正文上限分别为 4800、1600、12000 个 UTF-16 代码单元，省略数量按各组去重后计。

### 浏览器测试与分片

[工作流](.github/workflows/frontend.yml)定义并行度，[Playwright 配置](frontend/playwright.config.ts)注册[分片策略](frontend/tooling/e2e-shards.ts)。调整估重时对照多轮日志，检查长尾和重试。存在非并行组时保留 Playwright 内置分组语义。

前端 CI 将 Playwright 用例按历史耗时估算分成 6 组，和构建并行运行。各分片加载同一提交中的 `static/`，构建任务独立检查产物一致性。本地复现分片时先构建，再运行 `npx playwright test --shard=1/6`。保留项目默认 reporter，命令行覆盖 reporter 会切回 Playwright 内置分片。查看 `[timing]` 日志可区分加载、进入 Hub、出击与首个模拟 tick 的用时。

改动分片后，在相同环境下比较 `npx playwright test --list` 与逐片 `npx playwright test --list --shard=1/6`（依次更换分子）。按项目、文件、完整标题核对并集等于全集，每条只出现一次。列举后仍需实际运行并检查跳过和重试。

HUD 与系统菜单的交互测试在软件渲染下减少重复绘制，调试面板打开时恢复逐帧绘制。可设置 `FTD_E2E_FULL_RENDER=1` 对照复测。相机、路径点、设备恢复、冒烟与截图保持完整绘制。

### 视觉与性能验证

- `shots` 与 `perf:probe` 默认将当前源码构建到 `node_modules/.cache/preview-dist`。仅复核已构建的正式包时加 `--use-static`。
- 日常初筛可用 `npm run shots -- preview --quick`。默认预设覆盖 open、near、far、build、tactical。按改动补选如 `--preset horizon,fow3,sea`，跨场景变更可用 `--preset all`。基准与候选须用相同预设、通道和等待方式。
- `shots:diff` 默认用于定位差异，须读图或实机确认。纯非视觉搬迁再用 `--strict` 检查像素一致，或按需设 `--max-mismatch=<pct>`。
- 渲染或加载改动记录设备、实际后端、冷启、出击和 Hub/Battle 稳态帧率。同步管线编译预算与硬件帧率分别解读。

Linux 本地可在命令前加 `FTD_GPU=webgpu` 使用 Vulkan。用 `FTD_GPU=webgl npm run perf:probe -- --backends=webgl --strict` 测试硬件 WebGL2，核对报告中的适配器名称。CI 与 `FTD_GL=software` 保持软件渲染。截图默认在 4299 端口启动独立预览，端口占用时可设 `FTD_SHOTS_PORT`。不同预设集合或 AOV 通道请用独立标签。快速模式适合初筛，正式比图沿用默认等待。空目录、未完成采集、文件清单或校验值不符会导致比图失败。相同 PNG 通过校验后跳过浏览器解码，旧截图仍走像素比对。

`perf:probe` 用页面内的同一时钟记录标题可见、加载遮罩退出、出击点击、舰桥卸载、首次战场绘制提交与 HUD 挂载。出击耗时从点击事件算起，HUD 由 DOM 挂载事件计时。各阶段报告 RAF 间隔样本数、P95、P99 和最大值，稳态另报 P50、平均间隔和 FPS。无样本时报告空值。跨阶段帧间隔按结束时刻计入一次，长帧列表同时标注起止阶段。单独列出的 `HUD mount frame` 是覆盖 HUD 挂载时刻的完整帧间隔，即使没有达到长帧列表的阈值也会显示。视角切换单独记录 Tab 距 HUD 挂载的时间、最长帧间隔、同步管线创建和 WebGL 链接次数。调试面板仅展示后端实际提供的 GPU 汇总计时。

- 默认先采样标题空闲、舰桥和战场稳态，再切换两次战术视角。用 `npm run perf:probe -- --cold-cache --quick-start` 检查首屏解锁后立即出击、HUD 出现后尽快按 Tab 的路径。快速路径跳过空闲等待和稳态采样，不用于比较稳定帧率。
- 默认视口为 1600×900 CSS 像素，设备像素比为 1。用 `--viewport=1920x1080 --dpr=2` 测试高分屏，或用 `--dpr=1.6` 在默认视口下测试 2560×1440。画质上限和软件渲染会影响实际尺寸，以报告中的绘图缓冲区为准。
- 高刷新率测试加 `--headed`，让测试窗口保持前台，记录实际绘图缓冲区尺寸和帧间隔。无头浏览器可能固定在 60 Hz。144 Hz 和 165 Hz 的单帧预算分别约为 6.94 ms 和 6.06 ms，RAF 反映浏览器回调节奏，GPU 时长需另测。

`npm run perf:probe -- --strict --check-budgets` 要求实际运行原生 WebGPU 并通过管线预算检查。只测 WebGL2 时用 `--backends=webgl --strict`。

`npm run build` 会更新 `static/`，`npm run gen:index` 会更新 `docs/generated/`——这两处是入库的生成物，不要手改；日常按轮次小步本地 commit 可仅同步 `docs/generated/`，并在阶段收口或推送前重建 `static/` 单独提交，推送远端前需通知负责人确认。

## NEKO 侧检查与发布

插件源码是独立的嵌套 git 仓库，位于 `N.E.K.O/plugin/plugins/frontline_td`。

在本目录（插件仓库根）：

```bash
uvx ruff==0.12.4 check --ignore-noqa --config ruff.toml .
```

在 N.E.K.O 仓库根目录：

```bash
uv run neko-plugin sync frontline_td --clean
uv run neko-plugin check frontline_td
uv run neko-plugin check -r frontline_td
```

发布（推送 tag、构建插件包、通知插件市场）：

```bash
uv run neko-plugin publish frontline_td
```

插件市场发布使用的 GitHub 仓库名：`n.e.k.o_plugin_frontline_td`。

## 许可证

MIT，见 [LICENSE](LICENSE)。
