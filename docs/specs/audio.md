# 音频管线现行规约（Living Spec）

> 本文为 **现行规约（Living Spec）**：仅描述当前生效的架构边界、生命周期门控与扩展契约，不抄录具体合成频率、包络毫秒或增益调参字面量。决策背景见 [ADR 0085](../adr/0085-procedural-web-audio-pipeline-and-contributions.md)，装配模式与渲染/UI 分离原则见 [ADR 0062](../adr/0062-client-contribution-registry.md) 与 [client-hud-input.md](client-hud-input.md)。

## 1. 五层职责与依赖边界

| 层级 | 职责 | 允许/禁止约束 |
|---|---|---|
| 叶子引擎 [`src/audio/`](../../frontend/src/audio/index.ts) | `AudioPreferences` 类型与默认常量、camera-yaw 立体声空间衰减、三总线导演 `createAudioDirector`、按领域拆分的配额表 [`cue-specs.ts`](../../frontend/src/audio/cue-specs.ts) 与双声道/单声道离线配方库（[`recipes-ui.ts`](../../frontend/src/audio/recipes-ui.ts) / [`recipes-sfx.ts`](../../frontend/src/audio/recipes-sfx.ts) / [`recipes.ts`](../../frontend/src/audio/recipes.ts)）、原生 `WebAudioBackend` 与 `NoopAudioBackend` | 出向仅可依赖 `src/audio/` 与 `src/core/index.ts` 且零 npm 运行时依赖；外部仅通过 `src/audio/index.ts` 导入，`audio-consumers` 限定仅 `src/audio/`、`src/app/`、`src/client/`、`src/ui/` 可导入该入口 |
| 协议与内容 | 武器内容档案的 `weapon.audio.fire` 开火表现提示，自包含瞬态事件 `CombatImpacted`、附坐标/域与精确建筑判定的 `CombatDied`、足迹中心 `ConstructionCompleted`、己方生产出厂 `UnitsSpawned`，以及 `LogisticsNetworkChannel` 的本阵营运转态断电计数 `powerOfflineCount` 与 `StructuresChannel` 运转态受击血量变化 | 纯表现/统计映射；不设冗余的单位/建筑/命中内容音频字段，严禁进入 `Serialize` / `sim.hash()` 确定性路径或影响模拟分支 |
| 客户端事件总线与贡献点契约 | [`audio-events.ts`](../../frontend/src/client/audio-events.ts) 提供无状态语义事件总线 `emitUiAudioCue` / `subscribeUiAudioCues`；[`audio-contributions.ts`](../../frontend/src/client/audio-contributions.ts) 定义 `AudioContributionDef`、`AudioTickContext` 与统一迷雾包装器 `createAudioTickContext` | 均位于客户端壳层，严禁导入 `features/*`；无订阅者时 `emitUiAudioCue` 零副作用；所有世界 SFX 与 `loop` 默认强制执行 `isPointVisible(x, y)` |
| 功能与模式声效 | `features/*/ui/audio.ts`（战斗、建造竣工与基地受袭警报、制造厂出兵、占领、小队、后勤断电）及 `modes/assault/ui/audio.ts`（核心歼灭警报及胜负/平局 `'match.draw'`）将事件/通道映射为 `AudioCueId` / `AudioLoopId` | 严禁直接导入 `src/audio/` 或持有全局单例；仅消费 `client/audio-contributions.ts` 并通过各自 `ui/index.ts(x)` 导出给 `app/` |
| 三域运行期装配 [`audio-runtime.ts`](../../frontend/src/app/audio-runtime.ts) 与设置 UI | 顶层协调器组合宿主委托路由 [`audio-dom-router.ts`](../../frontend/src/app/audio-dom-router.ts)、大厅与战略沙盘桥 [`audio-hub-bridge.ts`](../../frontend/src/app/audio-hub-bridge.ts)、战局战术桥 [`audio-match-bridge.ts`](../../frontend/src/app/audio-match-bridge.ts)，连接 [`AudioSection.tsx`](../../frontend/src/ui/system-menu/AudioSection.tsx) 与 [`ControlsSection.tsx`](../../frontend/src/ui/system-menu/ControlsSection.tsx) | 对齐 [client-hud-input.md](client-hud-input.md) 三状态域；专属音效与舞台音效统一推进 `dedicatedCueSeq` 以抑制同手势冒泡通用点击音 |

## 2. 三总线拓扑与懒启动静默不变量

- **三总线与明确边界**：音频导演仅维护 `'ui'`、`'sfx'` 与 `'loop'`（`loop.capture_contested`）三条混音总线；刻意不设背景音乐 / 环境声床（Hub / Battle BGM）及相关开关或音量滑块。
- **默认静音、`?capture=` 旁路与零冷启税**：
  - `DEFAULT_AUDIO_PREFERENCES.muted` 固定为 `true`；在 `?capture=` 模式下，[`preferences.ts`](../../frontend/src/client/preferences.ts) 跳过存储读写并保持默认静音，[`audio-runtime.ts`](../../frontend/src/app/audio-runtime.ts) 绑定 `NoopAudioBackend` 且各桥接器跳过静默广播，绝不实例化 Web Audio 上下文或离线烘焙器。
  - 在 `muted === true`、`documentHidden`、`contextLost` 或 `masterVolume <= 0` 时，`director.isSilenced()` 为 `true`，所有触发直接返回 `false` 并立即将 `backend.setSuspended(true)`、主总线增益与活跃循环清零。
  - 默认静音期不创建 `AudioContext`，不触发 `OfflineAudioContext` 离线预烘焙；仅在用户主动解除静音并产生有效用户交互手势后惰性初始化。在首轮异步预烘焙或上下文恢复完成前，后端仅保留最新单条新鲜 `'ui'` 或 `'stage.*'` 转场提示音与循环目标，保证首次解除静音确认音或标题页进入舰桥转场音不丢失，严禁在非运行态积压战斗 `'sfx'` 节点。
- **对局暂停、终局与离局归零**：`simPaused`、`!inMatch` 或快照进入终局（`MatchSummaryChannel.ended === true`）时保持 `'ui'` 与全局转场/终局结果音可用，同时停发后续世界空间 `playWorldSfx` 并将 `'loop'` 归零；对局重置、撤回大厅或 `SimClient` 快照清空/回退时同步重置事件游标、抑制会话重置引发的伪状态音，并调用 `clearLoops()` 与所有贡献点的 `reset()`。

## 3. 三域全景音效覆盖与单手势单音效路由

- **宿主与表单委托域（[`audio-dom-router.ts`](../../frontend/src/app/audio-dom-router.ts) + [`audio-runtime.ts`](../../frontend/src/app/audio-runtime.ts) + [`ControlsSection.tsx`](../../frontend/src/ui/system-menu/ControlsSection.tsx)）**：
  - 根节点统一委托 `[role="switch"]` 双极开关（`'ui.toggle_on'` / `'ui.toggle_off'`）、`[role="tab"]` 与 `[role="radio"]` 鼠标点击及方向键/首尾键切换（`'ui.tab'`，已选中态重复触发静默）、`<input type="range">` 量化值棘轮（`'ui.tick'`）、`data-audio="confirm"`（`'ui.confirm'`）及通用按钮兜底（`'ui.click'`）。
  - 弹窗栈过滤 `'context-lost'` 与 `'end-screen'` 后跟踪暂停菜单、设置面板与大厅工坊弹窗开合（`'ui.open'` / `'ui.close'`）及设置分页切换（`'ui.tab'`）；键位绑定进入捕获发 `'ui.select'`，绑定/互换/清理/重置成功发 `'ui.confirm'`，冲突或保留键拒绝发 `'ui.reject'`。
- **标题页、轨道舰桥、战略沙盘与局外成长域（[`audio-hub-bridge.ts`](../../frontend/src/app/audio-hub-bridge.ts) + [`useHubStageData.ts`](../../frontend/src/app/useHubStageData.ts) + [`hub-save-controller.ts`](../../frontend/src/app/hub-save-controller.ts)）**：
  - 三级舞台转场分别触发 `'stage.title_enter'`、`'stage.deploy_dive'`、`'stage.exit_rise'`，大厅返回标题页触发 `'ui.close'`；漫游接近工位触发 `'hub.proximity'`，独立快速传送触发 `'hub.holo_focus'`（若同拍打开工位弹窗则自动让位给单次 `'ui.open'`）。
  - 战略沙盘聚焦/退出触发 `'ui.open'` / `'ui.close'`，星系/战术微缩模型切换与据点呼叫聚焦触发 `'hub.holo_focus'`，星球选择触发 `'ui.select'`，情报图层切换触发 `'ui.tab'`（屏蔽 `enterFocus` 与 `reset` 同步批处理）。
  - 铸造厂/学院解锁、指令卡择一与战役合同立项在实际改写档案时发 `'hub.unlock'`，放弃合同与删除存档发 `'build.demolish'`，学说装配/卸下发 `'ui.toggle_on'` / `'ui.toggle_off'`，邮件已读发 `'ui.select'`，形象切换与用户手动新建/切换/重命名/备份/恢复存档成功发 `'ui.confirm'`、失败发 `'ui.reject'`（后台自动存档静默）。
- **战局战术指挥、建造工程、检视器与快捷键域（[`audio-match-bridge.ts`](../../frontend/src/app/audio-match-bridge.ts) + [`dispatch.ts`](../../frontend/src/app/dispatch.ts)）**：
  - 实时命令与暂停规划保持声学对偶：行军与驻守指令同拍合并发 `'order.move'` / `'order.guard'`（混合选区含驻守时优先 `'order.guard'`）；编队创建/编入发 `'squad.form'`、解散发 `'ui.close'`、编制上限与后勤优先级调整发 `'ui.tab'`、双击编队数字键居中镜头发 `'hub.holo_focus'`。
  - 直接建造落子发 `'ui.draft_place'`，蓝图落子、蓝图激活与道路连线涂刷发 `'build.blueprint'`，蓝图停用发 `'ui.toggle_off'`，两段式拆除武装发 `'build.demolish_arm'`、确认拆除/取消建造发 `'build.demolish'`，道路工程提交发 `'ui.confirm'`，暂停撤销与道路连线退选发 `'ui.undo'`，模拟拒绝与客户端锁定/暂停拒绝提示发 `'ui.reject'`（建造/拆除/道路提交自动抑制工具退出的伪 `'ui.close'` 与清空选线的伪 `'ui.undo'`）。
  - 主模式切换发 `'ui.mode_switch'`，次级工具武装、己方选区与非同拍检视器钉选发 `'ui.select'`，手动取消工具/拆除确认/检视器钉选发 `'ui.close'`（快照清理阵亡句柄与点击空地清空选区保持静默）；主动战术暂停/恢复发 `'ui.pause'` / `'ui.resume'`，倍速切换、手动 3D/2D 镜头切换与镜头回正发 `'ui.tab'`，镜头锁定与后勤/键位/小地图/调试面板显隐开关发 `'ui.toggle_on'` / `'ui.toggle_off'`。

## 4. 战争迷雾门控与空间化契约

- **迷雾单点收口与坐标对齐**：功能贡献点调用 `ctx.emitWorld(cue, x, y, opts?)` 或 `ctx.setWorldLoop(loop, weight, x, y, opts?)` 时，统一经过 `createAudioTickContext` 的 `isPointVisible(x, y)` 实时可见格检查；除己方归属事件显式传入 `{ ownFaction: true }`（己方单位/建筑战毁、建造竣工、完成占领、制造厂出兵）外，迷雾格与视野外世界事件一律静默。迷雾内敌方瞬发武器命中视野内目标时，仅在可见受击点播放受击音，不暴露迷雾内射手开火音或方位。
- **屏幕相对空间声场与实时镜头同步**：[`spatial.ts`](../../frontend/src/audio/spatial.ts) 将世界坐标位移旋转至当前相机 `yawRad` 屏幕坐标，输出随 `groundSpan` 缩放的立体声声像 `pan` 与远距衰减增益；相机更新 `listenerPose` 时导演层实时重算活跃循环声像与衰减，并通过冷却窗、优先级并发配额与确定性变体抑制群战爆音。

## 5. 扩展约定

- **为新武器配置开火音色**：在 `content/` 武器条目设置表现层 `audio.fire` 字段（由 [`combat/ui/audio.ts`](../../frontend/src/features/combat/ui/audio.ts) 消费），不改动 `sim/` 或序列化状态。
- **为功能新增模拟事件声效**：确认事件携带对齐实体/足迹中心的自包含坐标且满足迷雾规则后，在该功能 `ui/audio.ts` 声明 `AudioContributionDef`（仅从 `client/audio-contributions.ts` 导入契约），通过其 `ui/index.ts(x)` 导出并在 `app/audio-contributions.ts` 注册。
- **扩展新音色配方与界面触发**：在 [`types.ts`](../../frontend/src/audio/types.ts) 注册 `AudioCueId`，在 [`cue-specs.ts`](../../frontend/src/audio/cue-specs.ts) 补全配额/冷却元数据，在 [`recipes-ui.ts`](../../frontend/src/audio/recipes-ui.ts) 或 [`recipes-sfx.ts`](../../frontend/src/audio/recipes-sfx.ts) 添加纯离线合成配方，并经对应域桥接器或 `emitUiAudioCue` 路由。
