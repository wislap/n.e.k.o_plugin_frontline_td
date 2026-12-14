# 常驻舞台、3D 轨道舰桥与 WebGPU/TSL 渲染现行规约（Living Spec）

> 本文为 **现行规约（Living Spec）**：随代码与规则变化就地覆盖更新，不保留历史补丁堆叠。本文只规定**舞台状态机、职责归属、频域建模、硬件限值与资源生命周期不变量**；具体视觉调参量（色值、光强比例、级联距离、贴图分辨率、阈值等）见[主题参数](../../frontend/src/render/theme/visual.ts)、[场景光照](../../frontend/src/render/theme/SceneLighting.tsx)及对应材质源码。
> 吸收归档 ADR：[0050](../adr/0050-tactical-sandbox-rendering-and-gpu-lifecycle.md)、[0051](../adr/0051-scene-culling-depth-precision-and-decal-stack.md)、[0079](../adr/0079-persistent-stage-deploy-portal-and-render-watchdog.md)、[0080](../adr/0080-orbital-bridge-vrm-glb-and-war-table-hologram.md)、[0082](../adr/0082-webgpu-tsl-render-pipeline-and-tooling-guardrails.md)、[0084](../adr/0084-unified-hdr-industrial-battle-rendering-and-denoised-topdown.md)。

## 1. 三层常驻单 Canvas 舞台与生命周期

### 画布与相机

- **唯一常驻画布（`PersistentStage`）**：应用顶层仅挂载一个 `WebGPURenderer` `<Canvas>`，承载 **Level-1 Title**、**Level-2 Hub（3D 低轨指挥舰桥）** 与 **Level-3 Match（战场 `BattleSceneContent`）**。Foundry 展示台几何由 `PersistentStage` 经 `useGpuResource` 托管，`app/useHubStageData` 仅传递纯数据描述符。
- **帧序、相机归属与场景切换**：
  - `useHubStageStore` 为全局唯一屏幕与转场真源；`composer-ref.ts` 集中定义 `FRAME_PRIORITY`（`PERF_BEGIN` → `TRANSITION_DIRECTOR` → `BATTLE_CAMERA` → `HUB_CAMERA` → `CURSOR_PICK` → `DEFAULT` → `POST_RENDER` → `PERF_END`）。
  - `StageTransitionDirector` 每帧确定 `stageCameraOwnerState.owner`（`'hub' | 'battle'`）。舰桥外层组统一控制房间和角色显隐，当前场景的相机控制器同步写入相机与视角混合值。后处理和软件直出在绘制时按同一规则选择场景与色调。React 负责挂载、输入门控和资源策略，转场中点不等待 React 提交。
  - 相机和管线按渲染器隔离。法线通道在预热与绘制时复用同一渲染器基础上下文，嵌入颜色通道时恢复调用方上下文。GTAO 材质按场景通道创建，新增采样它的材质不触发重建。相机或管线更换时由场景通道绑定颜色与法线相机，每帧继续同步投影和视图参数。异步预热只读取发起任务的渲染器所持有的通道。
  - 战场 `?capture=` 直拍模式跳过舰桥 GLB/VRM/PMREM 挂载；标题屏和阻断弹窗期间关闭舰桥平面反射。舰桥地面反射独立保存，高画质预设开启，均衡和流畅预设关闭，调整其他画质项不改变反射开关。室内定向阴影按画质分档并在静态帧冻结重绘；软件光栅交互模式由独立 `SoftwareDirectRender` 按当前世界直渲，与 `PerfProbe` 纯遥测解耦。
### 部署、撤离与断连

- **转场约束**：
  - `deploy-dive` 以暂停态启动 Worker（`speedIndex = 0`），同时中止后台未完成的舰桥隐藏子树预热；着陆时仅在页面未隐藏、无暂停锁叠加层且 `'context-lost'` 未激活时恢复 `1×`；对局终局监听覆盖 `deploy-dive` 全程且不清除 `'context-lost'`。
  - `useOverlayStore` 的不可关闭顶层 `'context-lost'` 条目为全局唯一 GPU 断连真源（`PersistentStage`、`useMatchLifecycle`、`main.tsx` 共用），断连时先触发 `onContextLost` 冻结模拟再结算进行中的转场。由 `useMatchLifecycle` 统一强制暂停并撤销自动恢复，菜单暂停桥不重复发送指令。恢复提示与系统菜单共用浮层栈和焦点管理，置于画布层叠上下文之外。设备丢失时立即冻结模拟，重建画布前等待旧渲染器的编译队列结束，以免提前释放深度纹理。等待受舞台编译超时上限约束。WebGL 上下文丢失后由框架在恢复前卸载旧画布，外层舞台保留恢复监听。自动恢复和手动重建只执行一次。
  - 发起 `exit-rise` 时立即停止 Worker，退场完成后卸载 `BattleSceneContent` 释放战场 GPU 资源；部署/重开必须先 `pauseBridge.onRestart()` 后 `resetClientState()`。直接重开时保留上一帧，直到新对局的快照到达且战场图层全部挂载，避免提交空场景。

### 冷启与后台预热

- [StagePreloadCoordinator](../../frontend/src/render/StagePreloadCoordinator.tsx) 协调首屏与后台预热。[加载状态](../../frontend/src/client/preload-store.ts)按会话跟踪任务。首屏只预热可见的标题、舰桥与 VRM，主画布的后处理或软件直渲实际绘制后才完成首帧任务。遮罩退出会清空 `mode`，后台准入依据保留的任务结果。初始空闲、超时放行、取消及着色器编译失败均不启动后台预热。
- 原生 WebGPU 在首屏就绪后让出一帧，复查标题或舰桥仍无转场时才异步预热隐藏的 WarTable 子树。标题空闲期禁止同步编译管线。战场天空 PMREM 由 `SceneLighting` 在离屏战场挂载时按需生成，沿用渲染器缓存。[舰桥预热](../../frontend/src/render/hub/hub-prewarm.ts)、换装编译与战场共用[渲染器编译队列](../../frontend/src/render/stage-renderer-lifecycle.ts)。出击时取消未开始的后台预热，排队任务在真正开始前复查舞台状态，已经开始的编译正常排空。
- 首次出击时，[材质细节图集](../../frontend/src/render/micro-detail-atlas.ts)与当前地图并行准备。工业表面、云层和薄雾共用一次 Worker 烘焙，场景挂载前等待结果，贴图按需创建。图集随页面复用，取消出击只放弃本局图层与地图准备。原生 WebGPU 在材质预热前单独上传地标贴图和参与隐藏变体编译的标记贴图，下一帧重新确认本局仍在出击。
- [出击预热](../../frontend/src/render/deploy-prewarm.ts)仅在 `deploy-dive` 中为当前 `matchKey` 的离屏战场启动。[战场图层](../../frontend/src/render/use-battle-layers.ts)在硬件路径按注册顺序分批挂载地形和实体、覆盖层、迷雾及其后续图层，隐藏期每个订阅者最多执行两次实例初始化，随后跳过战场更新。可选编译受超时保护，使用同步链接的硬件 WebGL2 通过 Three.js 分帧编译首帧可见材质，隐藏变体仅由原生 WebGPU 预热。软件交互跳过离屏编译。r187 的 KHR 并行链接在独立帧回调中轮询，无法在同一个编译队列中安全中止，保留首次绘制时编译的路径。撤离、取消、设备丢失及旧局迟到的回调不得放行新局。
- 原生 WebGPU 在可见通道编译后，使用[战场级联阴影预热](../../frontend/src/render/battle-shadow-prewarm.ts)分帧绘制投影物。每次只借用空闲的颜色通道上下文和当前光源的离屏阴影贴图。单次绘制内恢复投影物的视锥裁剪、场景覆盖材质和渲染器状态，下一帧复查对局、管线和光源。战场首次可见时仍绘制完整的阴影。
- [转场中点](../../frontend/src/render/StageTransitionDirector.tsx)按渲染器和对局确认战场可绘制。硬件路径须完成图层挂载和两次隐藏初始化，中点放行后的镜头按剩余时间均匀追赶，并限制最大追赶速度，软件交互在图层准备完成后一次挂齐图层。编译和传送门快照可以超时降级，不能跳过战场数据与挂载。等待过久时保留舰桥并允许取消出击，模拟保持暂停。软件交互可复用上一帧，画布尺寸改变时补绘舰桥。Worker 启动出错时允许进入 HUD 显示错误。直拍沿用独立的就绪流程。
- 符合上述预热条件的硬件渲染路径从战场首次绘制后的空闲期开始预热正交相机可见颜色通道，任务跨着陆保留。任务与部署共享串行编译队列，不阻塞着陆或 Tab 输入。切换视角、结束对局、通道退役或设备丢失时放弃未开始的任务。直拍和软件交互跳过。
- 冷启和出击分别验证。覆盖首屏刚解锁就出击的路径，结合[性能探针](../../README.md#视觉与性能验证)检查后台工作是否推迟战场着陆。
- `RenderWatchdog` 监测渲染报错与帧健康；Active Pause 保持 `frameloop="always"`，仅在 `document.hidden` 或 `'context-lost'` 时停帧。

## 2. 3D 轨道舰桥、VRM 指挥官与 WarTable 全息沙盘

- **低轨舰桥与频域资源去重**：舰桥由程序化结构与仓内脚本构建的 GLB（`war-table.glb`、`holo-props.glb`）组成；星空等视角无关背景统一在初始化期 CPU 预烘焙为图集（替代逐像素三维哈希），舰壳与各控制台共享 Canvas2D 纹理避免重复显存峰值，全息地形与动态 props 分层构建防冷启双建，甲板平面反射 `ReflectorNode` 经 `guardBridgeReflectorNode` 保护（预编译期与非激活态跳过虚拟相机重绘）。
- **VRM 指挥官隔离与释放**：`@pixiv/three-vrm*`（MIT）经 `dependency-cruiser` 双规则严格隔离在 `render/hub/**` 内；冷启选定硬件渲染器后由[形象加载器](../../frontend/src/render/hub/avatar-loader.ts)提前读取和解析当前形象。挂载时按偏好和版本交接一次；未被接收的结果由舞台取消并释放，接收后由形象挂载方管理。内置默认形象为 `sensei.vrm`，缺失资产或软件光栅回退为程序化替身。聚焦全息沙盘且无转场时自动隐藏视锥外角色与补光灯并暂停骨骼/弹簧骨解算；卸载通过 `disposeTextureWithBitmap` 关闭 `ImageBitmap`，挂载与瞬移后先更新完整父链 `matrixWorld` 再 `resetVrmSpringBones`；自定义 `.vrm` 经 `host/vrm-storage.ts` FIFO 串行持久化至 IndexedDB。
- **WarTable 沙盘与单指针状态机**：`useWarTableStore.selectedPlanetId` 为唯一选中星区真源；全息材质统一经 `createWarTableHoloMaterial` 构造并原子绑定 uniform 注册表（零贡献透明片段前置 `Discard` 规避 ROP 过绘，地形与水面共用单例 `EMPTY_HOLO_SURFACE_TEX` 占位纹理，边缘射灯合并绘制）；曲面情报面板在稳定显示时遮住背后的舰桥亮面，保留边框和转场淡入淡出。指针交互收口于 `war-table-interaction.ts`，轨道物理写入非响应式 `warTableOrbitState` 并在旋转后立即 `updateMatrixWorld()` 保持 2D 空间锚点零帧滞后。

## 3. WebGPU/TSL 渲染管线、频域建模与验证约定

### 光照与管线

- [SceneLighting](../../frontend/src/render/theme/SceneLighting.tsx) 管理战场级联阴影。透视与正交相机分别设置覆盖上限，分割随视锥范围变化。重建阴影节点、切换相机或更改投影时同步级联视锥，移除节点时释放每级阴影贴图，并通过光源的释放事件使 Three.js 清除旧阴影节点引用。重新开启阴影时复用光源，重新绑定级联阴影。见[相机同步测试](../../frontend/src/render/theme/SceneLighting.test.ts)。
- **单一 `WebGPURenderer` 与原生 `RenderPipeline`**：渲染基础设施仅面向 `WebGPURenderer`（覆盖原生 `WebGPUBackend` 与 `?renderer=webgl` 触发的 `WebGLBackend` 回退），per-renderer 状态（pipeline、activeCamera、transition、loss 监听）全部按 `WeakMap` 隔离。后处理零第三方库，管线顺序固定为：
  `半分辨率不透明 normalPre（normalView MRT + ftdNormalPre: true，跳过颜色/雾/微细节贴图）→ 真法线 GTAONode + 标量门控深度双边滤波（经 builtinAOContext 仅作用于间接光/IBL，舰桥与 2D 战术早退）→ ScenePass → 阴影开关门控屏幕空间接触阴影与二阶深度拉普拉斯折痕/凸边（按探索掩码与距离短路深度读取）→ HDR Bloom → 统一标量 If/Else 世界分支色调映射（Hub AgX+CDL vs Battle Zero-Toe PBR Neutral，互不双算且零切屏重编译）→ 后置 SMAA → AMD CAS 锐化 + IGN 抖动（低画质全关档走内联抖动省去额外 convertToTexture RTT）→ DeployPortalNode（按需捕获快照，常态零额外拷贝）→ renderOutput(NoToneMapping + sRGB)`。
  `?aov=*` 与 `?lookdev=1` 诊断模式在非 `'beauty'` 通道自动剪除未引用的后处理 Pass，常态 `'beauty'` 零开销；软件光栅交互模式跳过整条后处理管线及界外光线步进烘焙、天空云层与冷霭薄雾网格。

- **[后处理配置与重建](../../frontend/src/render/theme/post-config.ts)**：画质开关与诊断模式统一解析为管线结构和逐帧光照参数。在同一渲染器和相机组内，[后处理管线](../../frontend/src/render/theme/post-pipeline.ts)仅在绘制结构变化时更换资源。阴影开关仍更新级联阴影、接触阴影和折痕。普通画面中，GTAO、泛光、SMAA 都关闭时，单独切换阴影还会在内联抖动与 CAS 锐化之间切换。舰桥、战场和视角过渡共用参数更新路径。
- **场景与输出的生命周期**：[场景通道](../../frontend/src/render/theme/scene-passes.ts)持有场景颜色、深度、法线、GTAO、预热目标和相机参数。[输出合成](../../frontend/src/render/theme/output-passes.ts)读取这些输入，持有泛光、抗锯齿、锐化、传送门及最终绘制管线。切换泛光或输出路径时只替换输出，保留场景通道及其排队中的预热。GTAO 变化时替换两部分。旧输出先于其依赖的场景资源释放，仍在使用的通道不得标记为已退役。卸载时仅注销对应渲染器当前匹配的管线，释放仍须等待在途编译结束。
- **诊断输出与预热**：未参与当前诊断输出的画质开关不触发后处理重建。预热目标和实际绘制通道分别统计。AO 诊断启用 GTAO 时仍预热场景和法线两条路径，最终输出绕过场景颜色。

### TSL 频域分层与硬件限值

- **静态场预烘焙、逐帧受控采样**：`render/noise.ts` 维护 CPU 确定性噪声与周期图集算子，`render/noise-nodes.ts` 维护同构 TSL 节点。凡视角无关的静态/周期场（5 层可平铺地形 PBR 数组纹理、超采样生物群系与冠缘/坡麓 SDF、宏观草甸色调与起伏法线梯度图、界外高度场法线/太阳自阴影/山谷 AO 图、周期冷霭薄雾高度/法线图集）一律在加载或初始化期预烘焙为紧凑纹理；逐帧片元着色器仅在一致控制流（显式导数 `textureSampleGrad` / 预提 `.toVar()`）下按激活权重采样必要图层，禁止逐像素无条件遍历全数组层或执行多倍频有限差分哈希噪声。
- **硬件槽位与变体守卫**：场内地形（`createThemedTerrainMaterial`）与周界自适应地质界外区（`createOutskirtsTerrainMaterial`）保持独立材质图（界外零 `texture_2d_array` 绑定），各自严格控制在 WebGPU 单阶段 **16 张采样纹理**上限内；全仓自定义插值器严格受 **WGSL `@location(< 16)`** 约束，`new *NodeMaterial(` 构造总数受 `ratchet.json` `customNodeMaterials` 棘轮守门。

### 材质与战争迷雾

- **共享材质工厂**：`FtdStandardNodeMaterial` / `ScatterStandardNodeMaterial` 必须显式声明 `static get type()` 与 `customProgramCacheKey()`；建筑与单位共用 4 槽位工业 PBR（`slot-pbr-material.ts` 单次三平面采样跨法线前后阶段复用）、基座 `pad-material.ts` 与碎石接地裙边 `ground-skirt-material.ts`；建造幽灵与迷雾记忆共用 `holo-material.ts`。
- 场内与界外水面共用[地形图集](../../frontend/src/features/terrain/render/terrain-pbr-atlas.ts)中的水波纹理 与单一 GGX + PMREM 光照模型实现跨边界连续水体；草叶与灌木带朝上混合法线与背光透射。
- **[静态地形数据](../../frontend/src/features/terrain/render/terrain-data.ts)**：地形准备独立于 Three.js。战场收到首份地形快照后启动[图层准备](../../frontend/src/render/scene.ts)，静态地形未命中缓存时由专用 Worker 生成并转移结果。页面共用的地形材质图集在启动时并行烘焙，仅战场图层等候结果，单局取消不打断图集生成。准备期间可加载光照，完成后按注册顺序挂载图层，直拍从挂载后开始计帧。取消或设备丢失时中止在途任务，旧结果不得发布。场内、界外与水面的派生数组按实际地形内容和烘焙参数跨局复用，缓存按字节限制保留量。每次挂载独立创建和释放渲染资源，渲染器恢复时只复用 CPU 数组。交互软件路径不创建界外区。
- **[地表散布实例](../../frontend/src/features/terrain/render/scatter-instances.ts)**：按地图与高度数据持有占地掩码和各批次的可见实例顺序。建筑类型及位置、道路、施工格和回收物位置决定占地，快照通道换引用不触发重建。矿晶按探索状态筛选，草花按实际镜头中心裁剪，草密度只影响草。战术视角隐藏的草花在首个可见帧按最新输入刷新。批次在实例顺序或数量变化、地形替换或网格重新挂载时提交，风动画与迷雾着色独立更新。
- [战争迷雾](../../frontend/src/features/vision/render/fog-of-war.tsx)采用 RGBA 双模 `DataTexture`，同核帐篷滤波后的平滑通道供 3D 半影与地物轴心沉降，二值通道对齐 2D 战术格。硬件渲染的地图外框采用零外边界调和延拓，软件渲染无外框，地图边缘按实际视野写入。当前观察者的探索范围和可见范围分别决定对应通道是否更新，内容不变时复用纹理，相机混合与时间参数逐帧更新。
- [贴地冷霭雾纱](../../frontend/src/features/vision/render/cold-mist.ts)使用预烘焙周期法线图集与 `maskNode` 前置 `discard`，动态剔除已探索区域的三角面。雾面仅在显示时同步最新探索场与当前网格。
- 记忆通道中的 `visionLandmark` 地标在占地完全未探索时显示与建筑共用的战术徽记，重叠徽记在屏幕空间错开，靠近上沿时反向调整相邻徽记，避免推出视口。已探索的建筑记忆按探索度显示低亮轮廓，周围地形仍受迷雾遮挡。
- 3D 战术 FUI（`dash-ring.ts`、`LogisticsOverlay`、`command-route-shader.ts`）采用暗色外框衬底，HUD 浮空文字使用 `--surface-hud-scrim` 磨砂衬底并隔离浅底徽章字影。

### 编译与后端验证

- **串行异步预编译**：`compileWithPassNodeAsync` 按 renderer 串行化队列执行，支持 `AbortSignal` 并在 `await` 前同步归位 RT/MRT 与显隐状态；`prewarmBattleGroupAsync` 按序预编译 `[scenePass, normalPre]` 的可见层与去重隐藏重变体（同步链接的硬件 WebGL2 仅预热可见部分，在程序链接完成处响应上下文丢失）。
- Playwright、截图与性能探针统一经 [browser-gl.ts](../../frontend/tooling/browser-gl.ts) 选择后端。原生 WebGPU 验证以实际设备和管线记录为准，截图另检查 WGSL 位置限制。操作见[视觉与性能验证](../../README.md#视觉与性能验证)。
- 仅显式选择交互模式的 HUD 和系统菜单测试可在软件渲染下减少绘制，保持输入与帧循环更新，渲染遥测开启时恢复逐帧绘制。

## 4. GPU 生命周期、上传规范与已知特例

- [PersistentStage.tsx](../../frontend/src/render/PersistentStage.tsx) 的 `StageRendererResourcesSync` 在画布挂载时激活渲染器和相机转场状态，卸载或更换渲染器时调用 [disposeBattleSkyEnvTexture](../../frontend/src/render/theme/battle-env.ts) 清理对应天空环境纹理。
- **法线预渲染**：[场景通道](../../frontend/src/render/theme/scene-passes.ts)按渲染器复用输出布局固定的法线 MRT 节点。Three.js r187 用 MRT 身份区分渲染上下文。每次替换场景通道时创建独立的 Pass 和渲染目标，沿用编译队列的延迟释放规则。设备重建后使用新渲染器的 MRT。
- **动态属性更新**：单位实例与指令标记使用[属性写入器](../../frontend/src/render/attribute-writer.ts)在写入时按存储精度比较实际值。每个写入器随缓冲区创建和更换，内容变化或有效数量增加时仅提交该属性的有效范围。绘制数量和显隐始终同步，位置插值和着色器动画不依赖属性上传。
- **缓冲区与裁剪**：脏门控缓冲在 WebGPU r187 下统一使用 `THREE.StaticDrawUsage`（全仓 ESLint 禁用 `DynamicDrawUsage` 与 `new THREE.WebGLRenderer`）；实例化图层经 `render/instanced-mesh.ts` 按实际计数 `addUpdateRange` 上传，扩容仅释放单属性缓冲而不销毁共享静态几何 VBO；血条（`hp-bars.tsx`）按快照缓存基础高度和血量，暂停时仍按相机姿态及空中悬停高度更新变换；全图动态 `<instancedMesh>` / `<lineSegments>` 必须显式 `frustumCulled={false}`（ESLint 强制）；地表贴花集中引用 `render/overlay-elevation.ts`（`OVERLAY_Y` 保持防 Z-fighting 最小层距），斜坡实体一律传 `ramps`。
- **统一释放、r187 内部边界与纯 2D 缩略图**：命令式几何、材质、纹理、`LineBuffer`、`RTTNode`、PMREM 与 `ImageBitmap` 卸载或替换时必须 `.dispose()` / `.close()`；Three.js r187 非公开字段访问集中收口于 `render/three-r187-internals.ts`；`GpuProfiler` 仅在调试面板打开时按需开启 `TimestampQuery`；建筑缩略图（`features/construction/render/thumbnails.ts`）采用纯 TypeScript 软光栅写入 2D `<canvas>`（由 `app/` 注入以保持 `ui ↛ render`），零离屏 WebGL/WebGPU 上下文竞争。
