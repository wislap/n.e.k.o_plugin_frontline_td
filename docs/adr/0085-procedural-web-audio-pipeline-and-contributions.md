# 0085. 纯程序化 Web Audio 离线预烘焙管线与客户端音频贡献点

- 状态：已采纳
- 实现：已实现
- 日期：2026-12-14
- 决策者：wislap
- 批次：音频底座与前端表现收口
- 领域：架构
- 部分取代：0007（新增 src/audio 纯叶子合成引擎包，以及 depcruise 零外部依赖、公共入口与 audio-consumers 入向消费边界规则）
- 部分取代：0062（客户端贡献点扩展 AudioContributionDef 与统一战争迷雾空间门控）

## 背景

`frontline_td` 长期将音频管线列为暂缓事项。若引入第三方音频库或打包 `.ogg` / `.mp3` 二进制资产，会增加包体积、`static/` 预算压力与许可证/构建复杂度；而若让渲染层、模拟器或分散的 UI 回调直接操作 `AudioContext`，则会破坏 [ADR 0007](0007-feature-first-layout-dependency-rules.md) 与 [ADR 0062](0062-client-contribution-registry.md) 建立的单向边界、确定性及“零迷雾泄密”契约。此外，游戏桌面面板冷启与无头 E2E / `?capture=` 截图场景必须保持零启动阻塞与默认静音。

## 决策

1. **纯零依赖 `OfflineAudioContext` 离线预烘焙引擎（`src/audio/`）**
   - 新增叶子层 `frontend/src/audio/`：出向仅允许引用 `src/audio/` 与 `src/core/index.ts` 并严禁任何运行时 npm 依赖，入向由 `audio-public-only` 与 `audio-consumers` 限定仅 `src/audio/`、`src/app/`、`src/client/`、`src/ui/` 可经 `src/audio/index.ts` 访问（严禁 `render/`、`features/`、`modes/`、`sim/` 等直接触达）。
   - 配额元数据与离线配方按领域拆分为 [cue-specs.ts](../../frontend/src/audio/cue-specs.ts)、[recipes-ui.ts](../../frontend/src/audio/recipes-ui.ts)、[recipes-sfx.ts](../../frontend/src/audio/recipes-sfx.ts) 与汇总入口 [recipes.ts](../../frontend/src/audio/recipes.ts)：涵盖界面控件、标题/舰桥/沙盘/局外成长、战术指令/编队/蓝图/拆除、武器开火与受击爆炸、单位出厂与战毁、建筑/道路竣工、基地受袭/核心歼灭/断电/波次警报、胜负/平局（`match.draw`）与持续争夺环，均以多算子 FM / 非谐波模态谐振加塑形微瞬态离线烘焙至单/双声道 `AudioBuffer`，`static/` 与仓库内保留 0 KB 二进制音频资产。
   - **三总线拓扑（`ui` / `sfx` / `loop`）**：刻意不实现 Hub 或战局背景音乐 / 环境声床及其 `ambient` 总线与滑块；`AudioPreferences` 收纳于 [preferences.ts](../../frontend/src/client/preferences.ts)，默认 `muted: true`。处于静音、`documentHidden`、`contextLost` 时由导演层静默挂起，处于 `?capture=` 时由偏好层跳过读写并由宿主绑定 `NoopAudioBackend`；`AudioContext` 与离线烘焙仅在用户解除静音并触发有效手势后懒加载初始化（并在首轮异步预烘焙与上下文恢复期间保留最新单条 `'ui'` 或 `'stage.*'` 提示音与循环目标，杜绝挂起态节点累积）。

2. **五层正交边界、无状态语义事件总线与三域运行期装配**
   - **底层协议与精简表现字段**：战斗 `CombatDied`、建造 `ConstructionCompleted`、生产 `UnitsSpawned` 与真实命中 `CombatImpacted`（[projectiles.ts](../../frontend/src/features/combat/sim/projectiles.ts)）携带自包含表现元数据；`LogisticsNetwork` 暴露 `powerOfflineCount` 驱动断电上升沿警报，`StructuresChannel` 运转态血量下降驱动本阵营受袭警报；内容层仅在武器 schema 保留纯粹表现层 `weapon.audio.fire` 字段（不参与 `sim.hash()` 或确定性逻辑）。
   - **客户端贡献点、统一迷雾门控与无状态语义总线**：[audio-contributions.ts](../../frontend/src/client/audio-contributions.ts) 定义 `AudioContributionDef`、`AudioTickContext` 与 `createAudioTickContext`，迷雾判定由 `app` 绑定 `vision/rules` 后统一注入（仅 `ownFaction: true` 允许豁免）；[audio-events.ts](../../frontend/src/client/audio-events.ts) 提供零副作用 `emitUiAudioCue` / `subscribeUiAudioCues`，供局外成长、存档管理、键位捕获与全局路由发送语义音效而不直接耦合音频导演。
   - **功能去耦合声明与三域运行期桥接**：`combat`、`construction`、`units`、`capture`、`squads`、`logistics` 及玩法模式 `assault` 各自通过 `ui/audio.ts` 声明并导出模拟贡献点；顶层 [audio-runtime.ts](../../frontend/src/app/audio-runtime.ts) 按宿主委托域（[audio-dom-router.ts](../../frontend/src/app/audio-dom-router.ts)）、舞台与舰桥沙盘域（[audio-hub-bridge.ts](../../frontend/src/app/audio-hub-bridge.ts)）和战局战术域（[audio-match-bridge.ts](../../frontend/src/app/audio-match-bridge.ts)）拆分装配，配合 `dedicatedCueSeq` 与同拍微任务守卫保证全流程“单手势单音效”及重置/转场/刷新的零伪音；[AudioSection.tsx](../../frontend/src/ui/system-menu/AudioSection.tsx) 与 [ControlsSection.tsx](../../frontend/src/ui/system-menu/ControlsSection.tsx) 分别承载音频偏好与键位捕获反馈。

## 后果

- **正面**：零外部音频依赖、零二进制资源体积、确定性黄金哈希零扰动、对 `?capture=` / E2E / 默认静音启动零运行时开销；三域桥接与无状态事件总线让大厅、沙盘、局外成长、存档、键位与战局指挥共享严格去重的触觉反馈且单文件体量远低于棘轮红线。
- **约束**：新增 `AudioCueId` 需同步在 `src/audio/types.ts`、`src/audio/cue-specs.ts` 与 `src/audio/recipes-*.ts` 补全变体；所有功能模拟音频贡献点仅经 `client/audio-contributions.ts` 触发，壳层/界面动作经三域桥接或 `client/audio-events.ts` 路由而非散落调用 `src/audio/`。
