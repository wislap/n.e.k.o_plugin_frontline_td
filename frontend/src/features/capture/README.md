# capture

## 职责
对废墟做拉锯占领：带 `capture` 内容档案的结构被摧毁后由 construction 转成废墟，本模块按半径内的移动单位推进占领进度，完成后发出 `CaptureCompleted`，由 construction 在下一 tick 把废墟改建为工地。不改写任何 `Faction`
字段。

## 公开接口
- `sim/index.ts`：`createCaptureModule(db, options?)`，`options.visible` 注入 `VisibilityQuery`（占领点圆心对观察者不可见时隐藏）；`options.canCapture`
  注入占领资格钩子（`app/` 绑定地面域检查以排除空中单位，ADR 0074）；`captureRuinParts`（经 `app/` 注入 construction 的 `ruinParts`）。
- `protocol.ts`：`CaptureSpeed`（`linear` 曲线，ADR 0067）；`CapturePointsChannel`；`CaptureCompleted` 事件（可见性 `all`）。
- `content.ts`：结构的 `capture` 档案 schema（半径、占领秒数 `seconds` 与重建秒数 `rebuildSeconds`——装载时换算为 tick，可选 `rebuildStartHpBp` 默认 5000、`rebuildCostBp` 默认 0）。导出全表见
  [exports.md](../../../../docs/generated/exports.md) 与 [contracts.md](../../../../docs/generated/contracts.md)。
- `render/`：`captureSceneLayers`（CaptureLayer：占领点半径环，ADR 0062）。
- `ui/`：`captureInspectorSubjects`、`captureMinimapMarks`、`createCaptureAudioContribution`。

## 拥有的组件
- `Capture { owner, progress, done, kind, x, y, leader, contested }`（本模块 `claimWriter` 拥有并写入）。

## 不变量
- 每个 `Capture` 实体按内容半径检查半径内的移动单位（`Mover + Position + Faction + InWorld`）。
- 维持每 tick 对数边际递减拉锯（定点运算保证确定性），各阵营占领速率按废墟结构标签 `kind.tags` 经 `ctx.factionStat(faction, CaptureSpeed, ..., kind.tags)` 缩放（ADR 0067）；
  取最高与次高速率之差作为净推进速率。
- 无人时进度按总工期固定比例衰减，归零后 `owner` 清零；单方领先时同属累加、异属先削减至零再翻转 `owner`；相等时停滞并置 `contested`。
- 进度达到总需求时置 `done` 并发出 `CaptureCompleted`（按标签占领 KPI 计数由 `modes/assault/summary.ts` 消费本事件统计）；construction 在下一 tick `construction` 阶段把废墟 despawn
  并生成新工地（ADR 0069）。
- 进度系统运行于 `capture_fog`（最后一个阶段）。

## 对应设计
- [ADR 0038](../../../../docs/adr/0038-outposts-ruins-capture-exclusion.md)（据点、废墟、占领与禁建区）。
- [ADR 0039](../../../../docs/adr/0039-vision-fog-of-war.md)（观察者过滤注入 `options.visible`）。
- [ADR 0008](../../../../docs/adr/0008-module-collaboration.md)（跨模块共享用部件工厂注入，不互 import 内部）。
- [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)（场景层、检视器与小地图贡献）。
- [ADR 0067](../../../../docs/adr/0067-global-stat-curves-modifier-and-unlock-domains.md)（全局数值管线与按结构标签缩放的 `CaptureSpeed`）。
- [ADR 0069](../../../../docs/adr/0069-construction-lifecycle-pause-plan-rebuild-and-capture.md)（开局中立废墟、可配置重建起始血量与成本比例）。
- [ADR 0074](../../../../docs/adr/0074-combat-elevation-domain-grants-and-kpi-telemetry.md)（`options.canCapture` 空中单位占领排除）。
- [ADR 0085](../../../../docs/adr/0085-procedural-web-audio-pipeline-and-contributions.md) 与 [audio.md](../../../../docs/specs/audio.md)（按占地中心迷雾门控的争夺持续环与占领完成音效）。
