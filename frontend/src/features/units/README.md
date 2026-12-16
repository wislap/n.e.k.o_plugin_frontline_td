# units

## 职责
单位种类定义（内容 schema）与单位 sim：开局与运行期按确定性方形螺旋在可通行格生成，逐 tick 输出密集单位快照通道，并按空间域提供地面机器人与空中悬停无人机渲染。

## 公开接口
- `content.ts`：`unitSchema`、`UnitContent`（`speed` 装载时换算为格/tick；`vision` 视野半径；`domain` 空间域与 `armor` 固定护甲，ADR 0074；可选 `tags`/`requiresUnlock`，ADR
  0067；`visual { shape, scale }` 缩放参数）。
- `sim/index.ts`：`createUnitsModule(db, terrain, starts, unitParts?, readouts?)`；`DenseUnitsChannel`；`StartUnit`/`FactionStart`/`DenseUnits`；组件
  `UnitKind`。
- `protocol.ts`：`SpawnIntent`/`UnitsSpawned`——生产等模块经意图出怪；`units.spawn` 在 `capture_fog` 阶段结算并同 tick 发出 `UnitsSpawned`，实体经 `flushStructural` 于下一
  tick 进入查询。
- `render/`：`unitsSceneLayers`（`UnitsLayer` 统一使用 4 槽位微细节 PBR 并开启 `receiveShadow`，
  按 `domain` 分流：地面绘制 `buildRobotGeometry`、空中绘制悬停 `buildDroneGeometry` 并附地面投影圈；
  与 `selection` 共享 `airHoverOffset(tacticalBlend)`；`UnitHpBars` 同步读取 `cameraTransitionState.blend`
  抬升空中血条；ADR 0062 / ADR 0075）。阵营配色在 `render/faction-colors`，插值器在 `client/interpolate`。
- `ui/`：`createUnitsAudioContribution`、`unitsInspectorSubjects`（`own_unit`/`hostile_unit`/`multi_own`）、`unitsMinimapMarks`。导出全表见
  [exports.md](../../../../docs/generated/exports.md) 与 [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- `UnitKind { kind: u16 }`（spawn 烘入、归属本模块、无字段写者，ADR 0047）；开局与运行期出怪同时烘入内核契约组件 `SubjectTags`（`u16` 原型能力标签集，ADR 0067）。`Position`/`Velocity`/`Mover`
  归 movement。本模块不拥有 `StatDef`。

## 不变量
- 地面与空中单位按实际绘制槽位分别维护变换矩阵、阵营色和亮度。位置随快照插值，选中、供能状态和观察者配色按实际输出更新。选中圈、空中投影和能量标记各自提交，扩容时在预热前为新网格绑定属性。
- 开局与运行期 `units.spawn` 按统一单档净空螺旋找可通行未占单格（空地按 `separationLayer` 隔离），同 tick 在 `capture_fog` 发出 `UnitsSpawned`，实体经 `flushStructural` 于下一 tick 查询可见。
- 密集通道按实体 id 升序输出、数组等长；接受注入的 `VisibilityQuery`（己方恒见，他阵营按所在格可见，ADR 0039）。
- `onStart` 放不下全部请求数量视为配置错误直接抛错；运行期无可通行空格则跳过该次产出，不重试。

## 对应设计
- [locomotion.md](../../../../docs/specs/locomotion.md)（统一 `1×1` 净空与寻路/分离层契约）、
  [stage-and-render.md](../../../../docs/specs/stage-and-render.md)（4 槽位工业 PBR 与悬停表现）、
  [architecture.md §4](../../../../docs/design/architecture.md#4-诉求)、
  [architecture.md §6](../../../../docs/design/architecture.md#6-架构)。
- [ADR 0022](../../../../docs/adr/0022-match-setup-content-ids-packs.md)、
  [ADR 0039](../../../../docs/adr/0039-vision-fog-of-war.md)、
  [ADR 0047](../../../../docs/adr/0047-component-ownership-manifest.md)、
  [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)、
  [ADR 0067](../../../../docs/adr/0067-global-stat-curves-modifier-and-unlock-domains.md)、
  [ADR 0074](../../../../docs/adr/0074-combat-elevation-domain-grants-and-kpi-telemetry.md)、
  [ADR 0075](../../../../docs/adr/0075-air-movement-layer-visuals-and-tactical-content-pack.md)。
